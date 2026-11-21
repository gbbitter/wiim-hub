package nl.gijsbitter.wiimhub;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import java.util.List;

/**
 * Speelt radio af op de telefoon zelf, ook met het scherm uit.
 *
 * Via de MediaSession ziet de auto (bluetooth) de zender en het nummer,
 * en werken de knoppen op het stuur: volgende/vorige = volgende/vorige zender.
 */
public class PlaybackService extends MediaSessionService {

    private MediaSession session;
    private static volatile PlaybackService running;

    /* ---------- Zelf herstellen na een netwerkdip (tunnel, wifi -> 4G, slechte dekking) ---------- */

    /** Na zoveel mislukte pogingen (ca. 45 s met netwerk) geeft de speler het op en meldt hij de fout aan de app. */
    private static final long[] RETRY_MS = { 1000, 2000, 4000, 8000, 15000, 15000 };
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int retries = 0;
    private boolean retryPending = false;
    private final Runnable retryTask = this::retryNow;
    private long pausedAt = 0;
    private ConnectivityManager.NetworkCallback netCallback;
    /** True als de speler het na herhaald proberen heeft opgegeven; dan mag de app een andere stream zoeken. */
    static volatile boolean gaveUp = false;

    /** Fouten die meestal tijdelijk zijn: opnieuw verbinden met dezelfde stream. */
    static boolean isTransient(int code) {
        switch (code) {
            case PlaybackException.ERROR_CODE_IO_UNSPECIFIED:
            case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED:
            case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT:
            case PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE:
            case PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW:
            case PlaybackException.ERROR_CODE_TIMEOUT:
            case PlaybackException.ERROR_CODE_REMOTE_ERROR:
            case PlaybackException.ERROR_CODE_UNSPECIFIED:
                return true;
            default:
                return false;
        }
    }

    private boolean online() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        return cm == null || cm.getActiveNetwork() != null;
    }

    /** Laatste keer dat internet echt werkte (los van de stream), zie checkInternet. */
    private static volatile long internetOkAt = 0;

    /** Werkt internet echt? In een tunnel of bij slechte dekking is er wel 'een netwerk', maar komt er niets door. */
    private static void checkInternet() {
        new Thread(() -> {
            java.net.HttpURLConnection c = null;
            try {
                c = (java.net.HttpURLConnection) new java.net.URL("https://connectivitycheck.gstatic.com/generate_204").openConnection();
                c.setConnectTimeout(4000);
                c.setReadTimeout(4000);
                if (c.getResponseCode() == 204) internetOkAt = System.currentTimeMillis();
            } catch (Exception ignored) {
                // geen internet
            } finally {
                if (c != null) c.disconnect();
            }
        }, "internetCheck").start();
    }

    private void scheduleRetry() {
        if (retryPending) return;
        checkInternet();
        // Zonder netwerk telt een poging niet: wachten tot er weer verbinding is (zie netCallback).
        // Alleen opgeven (dan zoekt de app een andere stream) als internet aantoonbaar werkt en alleen
        // deze stream faalt. Tunnel/slechte dekking: gewoon blijven proberen met dezelfde stream.
        if (online() && retries >= RETRY_MS.length) {
            if (System.currentTimeMillis() - internetOkAt < 30_000) {
                gaveUp = true;
                return;
            }
            retries = RETRY_MS.length - 1;
        }
        long delay = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
        if (online()) retries++;
        retryPending = true;
        handler.postDelayed(retryTask, delay);
    }

    private void retryNow() {
        retryPending = false;
        handler.removeCallbacks(retryTask);
        if (session == null) return;
        Player p = session.getPlayer();
        if (!p.getPlayWhenReady() || p.getMediaItemCount() == 0 || p.getPlaybackState() != Player.STATE_IDLE) return;
        // Live: opnieuw aansluiten op 'nu', niet op de plek waar het misging.
        p.seekToDefaultPosition();
        p.prepare();
        liveAgain(p);
    }
    /** Stream en zender die nu op de telefoon spelen (null als er niets speelt), voor NowPlaying. */
    static volatile String playingUri;
    static volatile String playingStation = "";
    /** Sinds wanneer de huidige stream speelt (ms); vlak na de start loopt een opgehaalde titel niet voor. */
    static volatile long playSince = 0;
    private static volatile long playSincePos = 0;
    private static String driftUri = null;

    /** Opnieuw verbonden met de stream: weer (vrijwel) live, dus de achterstand opnieuw meten. */
    private static void liveAgain(Player p) {
        playSince = System.currentTimeMillis();
        playSincePos = p.getCurrentPosition();
        driftMs = 0;
    }
    /** Hoeveel de telefoon achterloopt op 'live' door haperingen sinds de start (ms), gemeten. */
    static volatile long driftMs = 0;
    /** Achterstand op de live-rand bij HLS (ms), van de speler zelf; -1 als onbekend (gewone stream). */
    static volatile long liveOffsetMs = -1;
    /** Uitzendtijd (ms, klok van de omroep) van de audio die nu klinkt; -1 als de stream geen tijdstempels heeft. */
    private static volatile long heardAt = -1;
    private static volatile long heardMeasured = 0;
    /** Hoe lang geleden de audio die nu klinkt is uitgezonden (ms); -1 als onbekend. */
    static volatile long broadcastLagMs = -1;

    /** Uitzendtijd van wat je nu hoort, doorgerekend sinds de laatste meting; -1 als onbekend. */
    static long heardNow() {
        long at = heardAt;
        if (at <= 0 || playingUri == null) return -1;
        long since = android.os.SystemClock.elapsedRealtime() - heardMeasured;
        return since > 10_000 ? -1 : at + since; // meting te oud (hapert?): niet gokken
    }
    /**
     * Laatste 'StreamTitle' uit de stream zelf, op het moment dat dat stuk klinkt (Media3 levert
     * ICY-metadata op het afspeelmoment). Loopt dus gelijk met de muziek. Null als de stream niets meldt.
     */
    static volatile String streamTitle = null;
    /** Gebufferde audio die nog moet klinken (ms); een titel van de stream/API loopt zoveel voor. */
    static volatile long aheadMs = 0;
    private final Runnable measureAhead = new Runnable() {
        @Override
        public void run() {
            if (session == null) return;
            Player p = session.getPlayer();
            aheadMs = Math.max(0, p.getBufferedPosition() - p.getCurrentPosition());
            // HLS (BBC, Double J): de speler weet precies hoe ver hij achter de live-rand zit
            // (einde van de playlist min de afspeelpositie). Daar telt de positie binnen een
            // meeschuivend venster, dus 'klok min afgespeeld' (driftMs) zegt dan niets.
            long live = -1;
            androidx.media3.common.Timeline tl = p.getCurrentTimeline();
            if (!tl.isEmpty() && p.getCurrentMediaItemIndex() < tl.getWindowCount()) {
                androidx.media3.common.Timeline.Window w = tl.getWindow(p.getCurrentMediaItemIndex(), new androidx.media3.common.Timeline.Window());
                if (w.isLive() && w.durationUs != C.TIME_UNSET) live = Math.max(0, w.getDurationMs() - p.getCurrentPosition());
            }
            liveOffsetMs = live;
            // Met tijdstempels in de stream (HLS EXT-X-PROGRAM-DATE-TIME) weten we de uitzendtijd van wat nu
            // klinkt. Gemeten bij Double J: klopt tot op ~0,3 s met de starttijd die de omroep-API meldt.
            long heard = -1, lag = -1;
            if (!tl.isEmpty() && p.getCurrentMediaItemIndex() < tl.getWindowCount() && playingUri != null) {
                androidx.media3.common.Timeline.Window w = tl.getWindow(p.getCurrentMediaItemIndex(), new androidx.media3.common.Timeline.Window());
                if (w.windowStartTimeMs != C.TIME_UNSET) heard = w.windowStartTimeMs + p.getCurrentPosition();
                long lo = p.getCurrentLiveOffset();
                if (lo != C.TIME_UNSET) lag = Math.max(0, lo);
            }
            heardAt = heard;
            heardMeasured = android.os.SystemClock.elapsedRealtime();
            broadcastLagMs = lag;
            // Klok sinds de start min wat er werkelijk is afgespeeld = opgelopen achterstand (haperingen).
            if (live >= 0) {
                driftMs = 0;
            } else if (playingUri != null && playSince > 0) {
                long played = p.getCurrentPosition() - playSincePos;
                if (played < 0) {
                    playSince = System.currentTimeMillis();
                    playSincePos = p.getCurrentPosition();
                } else if (played > 0) {
                    driftMs = Math.max(0, Math.min(60_000, System.currentTimeMillis() - playSince - played));
                }
            }
            handler.postDelayed(this, 2000);
        }
    };

    /** De app weet een nieuwe titel: in de melding en voor de auto zetten (hoofdthread). */
    static void onNowPlaying() {
        PlaybackService svc = running;
        if (svc == null) return;
        new android.os.Handler(android.os.Looper.getMainLooper()).post(svc::applyNowPlaying);
    }

    private void applyNowPlaying() {
        if (session == null) return;
        Player p = session.getPlayer();
        MediaItem cur = p.getCurrentMediaItem();
        if (cur == null) return;
        MediaMetadata md = cur.mediaMetadata;
        CharSequence station = md.station != null ? md.station : md.title;
        // Alleen een titel die bij déze zender hoort (na wisselen via het stuur kan er nog een van de vorige staan).
        boolean fresh = NowPlaying.fresh() && NowPlaying.station.equals(String.valueOf(station));
        CharSequence t = fresh ? NowPlaying.title : station;
        CharSequence a = fresh ? NowPlaying.subline(station) : station;
        if (String.valueOf(t).equals(String.valueOf(md.title)) && String.valueOf(a).equals(String.valueOf(md.artist))) return;
        // Zender ook als album, zodat de auto (bluetooth) hem apart kan tonen.
        MediaMetadata next = md.buildUpon().setTitle(t).setArtist(a).setAlbumTitle(station).build();
        // Zelfde stream, alleen andere gegevens: Media3 speelt gewoon door.
        p.replaceMediaItem(p.getCurrentMediaItemIndex(), cur.buildUpon().setMediaMetadata(next).build());
    }

    @Override
    public void onCreate() {
        super.onCreate();
        // Veel zenders sturen door van http naar https, of weigeren onbekende spelers.
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
            .setUserAgent("Mozilla/5.0 (Linux; Android) BitterFM/1.0")
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(10000)
            .setReadTimeoutMs(20000);
        ExoPlayer player = new ExoPlayer.Builder(this)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, http)))
            .setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                /* handleAudioFocus= */ true)
            .setHandleAudioBecomingNoisy(true) // koptelefoon/bluetooth weg = pauze
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build();
        player.setRepeatMode(Player.REPEAT_MODE_ALL); // na de laatste zender weer de eerste
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(PlaybackException error) {
                if (isTransient(error.errorCode)) scheduleRetry();
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) {
                    retries = 0;
                    gaveUp = false;
                }
            }

            @Override
            public void onMediaItemTransition(@Nullable MediaItem item, int reason) {
                streamTitle = null;
                heardAt = -1;
                broadcastLagMs = -1;
                // Andere zender: titel van de vorige meteen weg, ook als de nieuwe zelf niets meldt.
                CharSequence st = item == null ? null : item.mediaMetadata.station;
                NowPlaying.clearFor(st == null ? "" : st.toString());
                retries = 0;
                gaveUp = false;
                // Zender (ook via het stuur gewisseld) onthouden voor hervatten.
                if (item != null) {
                    getSharedPreferences(PhonePlayerPlugin.PREFS, MODE_PRIVATE).edit()
                        .putInt("index", player.getCurrentMediaItemIndex()).apply();
                }
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                if (!playWhenReady) {
                    pausedAt = System.currentTimeMillis();
                    return;
                }
                // Weer aan na een pauze (ook via de auto of koptelefoon): radio is live, dus
                // opnieuw aansluiten in plaats van oude buffer of een dichtgevallen verbinding.
                boolean stale = pausedAt > 0 && System.currentTimeMillis() - pausedAt > 15000;
                pausedAt = 0;
                retries = 0;
                gaveUp = false;
                if (player.getMediaItemCount() == 0) return;
                if (stale) {
                    player.seekToDefaultPosition();
                    liveAgain(player);
                }
                if (stale || player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
            }

            @Override
            public void onMetadata(androidx.media3.common.Metadata metadata) {
                for (int i = 0; i < metadata.length(); i++) {
                    androidx.media3.common.Metadata.Entry e = metadata.get(i);
                    if (e instanceof androidx.media3.extractor.metadata.icy.IcyInfo) {
                        String t = ((androidx.media3.extractor.metadata.icy.IcyInfo) e).title;
                        streamTitle = t == null ? null : t.trim();
                        NowPlaying.onStreamTitle();
                    }
                }
            }

            @Override
            public void onEvents(Player p, Player.Events events) {
                MediaItem cur = p.getCurrentMediaItem();
                boolean on = p.getPlayWhenReady() && cur != null && cur.localConfiguration != null;
                String was = playingUri;
                playingUri = on ? cur.localConfiguration.uri.toString() : null;
                // Telefoon start of stopt: WiiM-melding verbergen of terugzetten.
                if ((was == null) != (playingUri == null)) WiimRemoteService.refreshSoon();
                // Alleen bij een andere zender opnieuw meten. Na een korte pauze speelt de buffer verder
                // (achterstand telt door); na opnieuw verbinden springt de positie terug (zie measureAhead).
                if (playingUri != null && !playingUri.equals(driftUri)) {
                    driftUri = playingUri;
                    playSince = System.currentTimeMillis();
                    playSincePos = p.getCurrentPosition();
                    driftMs = 0;
                }
                CharSequence st = cur == null ? null
                    : cur.mediaMetadata.station != null ? cur.mediaMetadata.station : cur.mediaMetadata.title;
                playingStation = st == null ? "" : st.toString();
            }
        });

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        handler.post(measureAhead);
        session = new MediaSession.Builder(this, player)
            .setSessionActivity(pi)
            .setCallback(new MediaSession.Callback() {
                // 'Play' van de auto of koptelefoon (of de hervat-kaart van Android) terwijl er
                // niets klaarstaat: de laatste zenderlijst en zender weer laden.
                @Override
                public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(
                        MediaSession mediaSession, MediaSession.ControllerInfo controller) {
                    List<MediaItem> items = PhonePlayerPlugin.savedItems(PlaybackService.this);
                    if (items.isEmpty()) {
                        return Futures.immediateFailedFuture(new UnsupportedOperationException("Nog geen zender gespeeld"));
                    }
                    int idx = getSharedPreferences(PhonePlayerPlugin.PREFS, MODE_PRIVATE).getInt("index", 0);
                    idx = Math.max(0, Math.min(idx, items.size() - 1));
                    return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(items, idx, C.TIME_UNSET));
                }
            })
            .build();
        running = this;
        // Nummer ook bijwerken als de radio via auto/koptelefoon start zonder dat de app open was.
        NowPlaying.restore(this);

        // Netwerk terug (uit de tunnel, wifi -> 4G): meteen opnieuw proberen in plaats van te wachten.
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null) {
            netCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    handler.post(() -> {
                        if (retryPending) retryNow();
                    });
                }
            };
            try {
                cm.registerDefaultNetworkCallback(netCallback);
            } catch (Exception e) {
                netCallback = null;
            }
        }
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // App weggeveegd terwijl er niets speelt: dienst netjes stoppen.
        Player p = session != null ? session.getPlayer() : null;
        if (p == null || !p.getPlayWhenReady() || p.getMediaItemCount() == 0) {
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        running = null;
        handler.removeCallbacksAndMessages(null);
        if (netCallback != null) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            try {
                if (cm != null) cm.unregisterNetworkCallback(netCallback);
            } catch (Exception ignored) {
            }
            netCallback = null;
        }
        playingUri = null;
        WiimRemoteService.refreshSoon();
        if (session != null) {
            session.getPlayer().release();
            session.release();
            session = null;
        }
        super.onDestroy();
    }
}
