package nl.gijsbitter.wiimhub;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.PowerManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.DeviceInfo;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.SimpleBasePlayer;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.CommandButton;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaNotification;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Afstandsbediening voor de WiiM in de Android-melding en op het vergrendelscherm.
 *
 * Een 'remote' speler: hij speelt zelf niets af, maar leest elke paar seconden de
 * status van de WiiM uit en stuurt play/pauze, vorige/volgende en volume door.
 * De volumeknoppen regelen zo ook met het scherm uit het volume van de WiiM.
 * Blijft altijd draaien (ook als de app is weggeveegd of de WiiM stil staat), zodat de
 * speler er meteen is als thuis iets gaat spelen, ook zonder de app eerst te openen.
 * Speelt er niets (of speelt de telefoon zelf), dan geen speler maar alleen een stille,
 * ingeklapte melding 'BitterFM op de achtergrond' (Android eist een melding om te blijven draaien).
 */
@OptIn(markerClass = UnstableApi.class)
public class WiimRemoteService extends MediaSessionService {

    /** Krijgt een seintje als het volume via melding of knoppen verandert. */
    interface VolumeListener {
        void onVolume(int volume);
    }

    static volatile String host;
    static volatile VolumeListener volumeListener;
    private static WiimRemoteService running;

    /** Start de dienst (of werkt hem bij) vanuit de app. Aanroepen op de hoofdthread. */
    static void start(Context ctx, String newHost, int volume) {
        if (newHost != null && !newHost.equals(host)) {
            ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("host", newHost).apply();
        }
        host = newHost;
        if (running != null) {
            running.player.knownVolume(volume);
            running.player.pollSoon(0);
            return;
        }
        ctx.startService(new Intent(ctx, WiimRemoteService.class));
    }

    private static final String PREFS = "wiim";
    /** Eigen meldingnummer: de telefoonspeler gebruikt het standaardnummer van Media3. */
    private static final int NOTIFICATION_ID = 2002;

    /** WiiM-adres van de vorige keer, ook na een herstart. */
    @Nullable
    private static String savedHost(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("host", null);
    }

    /** App komt op de voorgrond: dienst (weer) starten met het bekende adres, ook als de WiiM stil staat. */
    static void ensure(Context ctx) {
        if (running != null) {
            running.player.pollSoon(0);
            return;
        }
        if (host == null) host = savedHost(ctx);
        if (host == null) return;
        try {
            ctx.startService(new Intent(ctx, WiimRemoteService.class));
        } catch (Exception ignored) {
            // niet toegestaan vanaf de achtergrond: volgende keer
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, WiimRemoteService.class));
    }

    /** Speelt de WiiM nu radio? Dan haalt NowPlaying zelf het nummer op. */
    static volatile boolean radioPlaying = false;
    /** Sinds wanneer de WiiM radio speelt (ms), zie NowPlaying. */
    static volatile long radioSince = 0;
    /** Stream-adres dat de WiiM zelf meldt (bij een stream via BitterFM staat dat in de titel), anders null. */
    static volatile String playingUrl = null;
    /**
     * Hoeveel de WiiM achterloopt op 'live' (ms), gemeten: klok sinds de start min de
     * afgespeelde tijd (curpos). Loopt op bij haperingen of hervatten na pauze. 0 als de WiiM
     * voor radio geen oplopende positie meldt.
     */
    static volatile long driftMs = 0;
    private static long driftWall = 0, driftPos = -1;
    private static long lastWall = 0, lastPos = -1;
    private static volatile boolean driftResetRequested = false;
    private static long lastResync = 0;
    /** Laatst gemelde positie (curpos) van de WiiM, ms. */
    static volatile long posNowMs = 0;
    private static volatile long lastLive = 0;

    /** Is de WiiM net zelf (opnieuw) begonnen met deze stream? Dan loopt ShadowIcy vanzelf gelijk. */
    static boolean justStarted() {
        return System.currentTimeMillis() - radioSince < 15_000 && posNowMs < 15_000;
    }

    /**
     * WiiM opnieuw op 'live' zetten en ShadowIcy tegelijk opnieuw laten verbinden, zodat beide vanaf
     * hetzelfde punt lopen. Nodig als ShadowIcy (opnieuw) begint terwijl de WiiM al een tijd speelde,
     * bv. na thuiskomen: hoe ver de WiiM toen achter of voor liep, kan de telefoon niet weten.
     */
    static void playLiveWithShadow(String u) {
        new Handler(Looper.getMainLooper()).post(() -> {
            if (running != null) running.player.playLive(u);
        });
    }

    /** ShadowIcy begint opnieuw: achterstand vanaf nu meten (vanaf hier lopen beide gelijk). */
    static void resetDrift() {
        driftResetRequested = true;
        driftMs = 0;
    }
    /** Telt curpos van deze stream gewoon in milliseconden mee? Anders niet gebruiken. */
    private static boolean curposOk = true;
    private static int oddSteps = 0;

    /** NowPlaying heeft een nieuw nummer: meteen in de melding zetten. */
    static void refreshSoon() {
        new Handler(Looper.getMainLooper()).post(() -> {
            if (running != null) running.player.pollSoon(0);
        });
    }

    /** Speelt er thuis iets (en niet op de telefoon)? Alleen dan regelen de volumeknoppen de WiiM. */
    static boolean isRunning() {
        WiimRemoteService r = running;
        return r != null && host != null && r.player.active();
    }

    /** Volumeknop in de app: 2 stappen per druk. */
    static boolean adjust(int dir) {
        if (running == null) return false;
        running.player.changeVolume(running.player.volume + dir * 2, true);
        return true;
    }

    private MediaSession session;
    private WiimPlayer player;

    @Override
    public void onCreate() {
        super.onCreate();
        if (host == null) host = savedHost(this);
        NowPlaying.restore(this);
        setMediaNotificationProvider(new KeepProvider(
            new DefaultMediaNotificationProvider.Builder(this).setNotificationId(NOTIFICATION_ID).build()));
        setShowNotificationForIdlePlayer(SHOW_NOTIFICATION_FOR_IDLE_PLAYER_NEVER);
        player = new WiimPlayer(Looper.getMainLooper());
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        sessionActivity = pi;
        running = this;
        quiet(); // sessie (en speler in de melding) pas als er thuis iets speelt, zie syncSession
        player.pollSoon(0);
        // Scherm aan of (weer) op wifi: meteen kijken, want met het scherm uit of buiten de deur meten we rustiger.
        registerReceiver(screenOn, new IntentFilter(Intent.ACTION_SCREEN_ON));
        try {
            getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(netWatch);
        } catch (Exception ignored) {
            // zonder melding van netwerkwissels gewoon het vaste ritme
        }
    }

    private final BroadcastReceiver screenOn = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            if (player != null) player.pollSoon(0);
        }
    };

    private final ConnectivityManager.NetworkCallback netWatch = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
            boolean lan = lan(caps);
            if (lan && !wasLan && player != null) player.pollSoon(0);
            wasLan = lan;
        }
    };
    private volatile boolean wasLan = true;

    private static boolean lan(@Nullable NetworkCapabilities caps) {
        return caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
    }

    /** Op wifi (of kabel/VPN)? Alleen dan kan de WiiM bereikbaar zijn; anders hoeft de telefoon niet te zoeken. */
    static boolean onLan() {
        WiimRemoteService s = running;
        if (s == null) return true;
        try {
            ConnectivityManager cm = s.getSystemService(ConnectivityManager.class);
            return lan(cm.getNetworkCapabilities(cm.getActiveNetwork()));
        } catch (Exception e) {
            return true;
        }
    }

    static boolean screenIsOn() {
        WiimRemoteService s = running;
        if (s == null) return true;
        try {
            return s.getSystemService(PowerManager.class).isInteractive();
        } catch (Exception e) {
            return true;
        }
    }

    private PendingIntent sessionActivity;

    /**
     * Sessie alleen zolang er thuis iets speelt. Bluetooth (de auto) volgt maar één sessie per app;
     * een lege WiiM-sessie ernaast zorgde dat de auto geen titel/artiest van de telefoonspeler kreeg.
     */
    void syncSession() {
        boolean want = player.active();
        if (want && session == null) {
            session = new MediaSession.Builder(this, player).setId("wiim").setSessionActivity(sessionActivity).build();
            // Zonder verbonden controller meldt Media3 de sessie niet vanzelf aan: dan geen melding.
            addSession(session);
        } else if (!want && session != null) {
            MediaSession s = session;
            session = null;
            quiet();
            removeSession(s);
            s.release();
        }
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    /**
     * Altijd op de voorgrond houden zolang de melding er is, ook bij pauze of als de WiiM stil staat.
     * Media3 zou de dienst anders na een pauze naar de achtergrond zetten; Android stopt hem dan
     * en de melding verdwijnt tot de app weer opent.
     */
    @Override
    public void onUpdateNotification(MediaSession session, boolean startInForegroundRequired) {
        if (player != null && !player.active()) {
            quiet();
            return;
        }
        super.onUpdateNotification(session, true);
        // Stille melding weg zodra de speler hem als voorgrondmelding heeft vervangen.
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (player != null && player.active()) {
                android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
                if (nm != null) nm.cancel(QUIET_ID);
            }
        }, 1500);
    }

    private static final int QUIET_ID = 2003;
    private static final String QUIET_CHANNEL = "achtergrond";

    /** Op de voorgrond blijven met een stille, ingeklapte melding in plaats van de speler. */
    private void quiet() {
        android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
        if (nm == null) return;
        if (android.os.Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(QUIET_CHANNEL) == null) {
            android.app.NotificationChannel ch = new android.app.NotificationChannel(
                QUIET_CHANNEL, "Op de achtergrond", android.app.NotificationManager.IMPORTANCE_MIN);
            ch.setDescription("Houdt BitterFM klaar om de WiiM-speler te tonen. Mag je uitzetten.");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        android.app.Notification n = new androidx.core.app.NotificationCompat.Builder(this, QUIET_CHANNEL)
            .setSmallIcon(androidx.media3.session.R.drawable.media3_notification_small_icon)
            .setContentTitle("BitterFM")
            .setContentText("Klaar voor de WiiM")
            .setPriority(androidx.core.app.NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(PendingIntent.getActivity(
                this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .build();
        try {
            androidx.core.app.ServiceCompat.startForeground(this, QUIET_ID, n,
                android.os.Build.VERSION.SDK_INT >= 29 ? android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0);
            nm.cancel(NOTIFICATION_ID); // de speler zelf weg
        } catch (Exception ignored) {
            // vanaf de achtergrond niet toegestaan: de dienst draait door tot Android hem stopt
        }
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // App weggeveegd: blijven draaien, dan is de melding er als thuis iets gaat spelen.
    }

    /**
     * Standaardmelding, maar een later geladen hoes gaat via onUpdateNotification (en blijft dus op
     * de voorgrond) in plaats van via Media3's eigen pad, dat bij pauze de voorgrond loslaat.
     */
    private final class KeepProvider implements MediaNotification.Provider {
        private final MediaNotification.Provider inner;

        KeepProvider(MediaNotification.Provider inner) {
            this.inner = inner;
        }

        @Override
        public MediaNotification createNotification(MediaSession s, ImmutableList<CommandButton> buttons,
                MediaNotification.ActionFactory factory, Callback callback) {
            return inner.createNotification(s, buttons, factory,
                n -> new Handler(Looper.getMainLooper()).post(() -> {
                    if (running == WiimRemoteService.this) triggerNotificationUpdate();
                }));
        }

        @Override
        public boolean handleCustomCommand(MediaSession s, String action, Bundle extras) {
            return inner.handleCustomCommand(s, action, extras);
        }

        @Override
        public NotificationChannelInfo getNotificationChannelInfo() {
            return inner.getNotificationChannelInfo();
        }
    }

    @Override
    public void onDestroy() {
        try { unregisterReceiver(screenOn); } catch (Exception ignored) { }
        try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(netWatch); } catch (Exception ignored) { }
        if (running == this) running = null;
        radioPlaying = false;
        if (session != null) {
            removeSession(session);
            session.release();
            session = null;
        }
        if (player != null) player.release();
        super.onDestroy();
    }

    /** De WiiM als Media3-speler. Alle statusvelden worden op de hoofdthread gelezen en geschreven. */
    static final class WiimPlayer extends SimpleBasePlayer {

        private final Handler main = new Handler(Looper.getMainLooper());
        private final ExecutorService io = Executors.newSingleThreadExecutor();
        private final ExecutorService volIo = Executors.newSingleThreadExecutor();
        private final Runnable pollTask = this::poll;
        private boolean released = false;

        boolean online = false;
        boolean playing = false;
        boolean loading = false;
        String mode = "0";
        int volume = 30;
        boolean muted = false;
        String title = "", artist = "", album = "", art = "";
        long posMs = 0, durMs = 0;

        private volatile int volTarget = -1;
        private int volSent = -1;
        private long volTouched = 0;

        WiimPlayer(Looper looper) {
            super(looper);
        }

        /* ---------- Status ---------- */

        @Override
        protected State getState() {
            // Alleen 'op afstand' als de WiiM echt iets doet. Android verbergt de speler van een app
            // met een sessie op afstand en een lokale sessie de lokale (zoals bij casten): dan zou
            // de telefoonspeler onzichtbaar worden zolang deze dienst draait.
            DeviceInfo device = active()
                ? new DeviceInfo.Builder(DeviceInfo.PLAYBACK_TYPE_REMOTE).setMinVolume(0).setMaxVolume(100).build()
                : DeviceInfo.UNKNOWN;
            State.Builder b = new State.Builder()
                .setDeviceInfo(device)
                .setDeviceVolume(volume)
                .setIsDeviceMuted(muted);
            if (!active()) {
                // Thuis staat niets aan of de WiiM is niet bereikbaar: geen speler tonen.
                return b.setAvailableCommands(new Commands.Builder().build())
                    .setPlaybackState(Player.STATE_IDLE)
                    .build();
            }
            Commands.Builder cmds = new Commands.Builder().addAll(
                COMMAND_PLAY_PAUSE, COMMAND_STOP, COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_PREVIOUS,
                COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_TIMELINE, COMMAND_GET_METADATA,
                COMMAND_GET_DEVICE_VOLUME, COMMAND_SET_DEVICE_VOLUME, COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS,
                COMMAND_ADJUST_DEVICE_VOLUME, COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS);
            boolean track = durMs > 0;
            if (track) cmds.add(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM);

            MediaMetadata.Builder md = new MediaMetadata.Builder()
                .setTitle(title.isEmpty() ? sourceLabel() : title)
                .setArtist(artist.isEmpty() ? "WiiM" : artist)
                .setIsPlayable(true);
            if (!album.isEmpty()) md.setAlbumTitle(album);
            if (!art.isEmpty()) md.setArtworkUri(Uri.parse(art));
            MediaItem item = new MediaItem.Builder().setMediaId("wiim").setMediaMetadata(md.build()).build();

            // Drie items (vorige, huidig, volgende), zodat Android de knoppen vorige/volgende
            // altijd doorgeeft; we sturen ze als commando naar de WiiM en blijven op het middelste.
            ImmutableList.Builder<MediaItemData> list = ImmutableList.builder();
            for (int i = 0; i < 3; i++) {
                MediaItemData.Builder d = new MediaItemData.Builder("wiim-" + i).setMediaItem(item);
                if (track) {
                    d.setDurationUs(durMs * 1000).setIsSeekable(true);
                } else {
                    d.setDurationUs(C.TIME_UNSET).setIsSeekable(false).setIsDynamic(true)
                        .setLiveConfiguration(MediaItem.LiveConfiguration.UNSET);
                }
                list.add(d.build());
            }
            return b.setAvailableCommands(cmds.build())
                .setPlaylist(list.build())
                .setCurrentMediaItemIndex(1)
                .setPlayWhenReady(playing || loading, PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
                .setPlaybackState(loading ? Player.STATE_BUFFERING : Player.STATE_READY)
                .setContentPositionMs(track
                    ? PositionSupplier.getExtrapolating(posMs, playing ? 1f : 0f)
                    : PositionSupplier.getConstant(0))
                .build();
        }

        /** Speelt (of pauzeert) er thuis iets, en niet op de telefoon? Alleen dan een speler tonen. */
        boolean active() {
            return online && !"0".equals(mode) && !mode.isEmpty() && PlaybackService.playingUri == null;
        }

        private String sourceLabel() {
            switch (mode) {
                case "31": return "Spotify";
                case "32": return "Tidal";
                case "1": case "2": return "AirPlay";
                case "10": case "11": case "20": case "36": return "Radio";
                case "40": return "Lijn-in";
                case "41": return "Bluetooth";
                case "43": return "Optisch";
                default: return "WiiM";
            }
        }

        /* ---------- Uitlezen ---------- */

        void pollSoon(long delayMs) {
            main.removeCallbacks(pollTask);
            if (!released) main.postDelayed(pollTask, delayMs);
        }

        private void poll() {
            final String h = host;
            if (h == null || released) return;
            // Niet op wifi (onderweg): de WiiM is dan sowieso onbereikbaar, dus geen verzoek die de radio wekt.
            if (!onLan()) {
                apply(null, null);
                return;
            }
            io.execute(() -> {
                JSONObject p = null;
                JSONObject meta = null;
                try {
                    p = new JSONObject(WiimHttpPlugin.lanFetch(url(h, "getPlayerStatus"), 3000));
                    try {
                        meta = new JSONObject(WiimHttpPlugin.lanFetch(url(h, "getMetaInfo"), 3000))
                            .optJSONObject("metaData");
                    } catch (Exception ignored) {
                        // oudere firmware: geen getMetaInfo
                    }
                } catch (Exception ignored) {
                    // offline of buiten het thuisnetwerk
                }
                final JSONObject fp = p, fm = meta;
                main.post(() -> apply(fp, fm));
            });
        }

        private void apply(@Nullable JSONObject p, @Nullable JSONObject meta) {
            if (released) return;
            online = p != null;
            if (p != null) {
                String status = p.optString("status");
                playing = "play".equals(status);
                loading = "load".equals(status);
                mode = p.optString("mode", "0");
                // Tijdens het draaien aan het volume niet terugspringen naar een oude waarde.
                if (System.currentTimeMillis() - volTouched > 4000) volume = p.optInt("vol", volume);
                muted = "1".equals(p.optString("mute"));
                String rawTitle = hex(p.optString("Title")).trim();
                String rawUri = hex(p.optString("uri")).trim();
                playingUrl = rawUri.startsWith("http") ? rawUri : rawTitle.startsWith("http") ? rawTitle : null;
                title = clean(rawTitle);
                artist = clean(hex(p.optString("Artist")));
                album = clean(hex(p.optString("Album")));
                posMs = p.optLong("curpos", 0);
                posNowMs = posMs;
                durMs = p.optLong("totlen", 0);
                art = "";
                if (meta != null) {
                    title = firstNonEmpty(clean(meta.optString("title")), title);
                    artist = firstNonEmpty(clean(meta.optString("artist")), artist);
                    album = firstNonEmpty(clean(meta.optString("album")), album);
                    String a = meta.optString("albumArtURI", "").trim();
                    if (a.startsWith("http")) art = a;
                }
                // Radio: de WiiM kent vaak alleen de zendernaam; de app weet het nummer.
                boolean radio = "10".equals(mode) || "11".equals(mode) || "20".equals(mode) || "36".equals(mode);
                // Meldt de WiiM zelf al een nummer, dan klopt dat met wat er klinkt: dat laten staan.
                boolean wiimKnows = NowPlaying.song(title, artist, NowPlaying.station, null) != null;
                if (radio && !wiimKnows && NowPlaying.fresh()) {
                    title = NowPlaying.title;
                    artist = NowPlaying.subline(null);
                    if (!NowPlaying.station.isEmpty()) album = NowPlaying.station;
                }
            }
            boolean radioNow = online && playing && ("10".equals(mode) || "11".equals(mode) || "20".equals(mode) || "36".equals(mode));
            if (radioNow && driftResetRequested) {
                driftResetRequested = false;
                driftPos = -1;
            }
            if (radioNow) {
                long nowMs = System.currentTimeMillis();
                // Nieuwe stream (positie terug of net begonnen): opnieuw meten vanaf hier.
                if (driftPos < 0 || posMs < driftPos || (!radioPlaying && posMs < 10_000)) {
                    driftWall = nowMs;
                    driftPos = posMs;
                    driftMs = 0;
                    radioSince = nowMs;
                    curposOk = true;
                    oddSteps = 0;
                } else {
                    // Controle: loopt curpos (als hij loopt) ongeveer gelijk op met de klok? Sommige
                    // firmware telt bij radio in seconden of met horten; dan klopt de meting niet.
                    long dWall = nowMs - lastWall, dPos = posMs - lastPos;
                    if (radioPlaying && lastPos >= 0 && dWall >= 2000 && dPos > 0) {
                        boolean odd = dPos < dWall * 0.6 || dPos > dWall * 1.5;
                        oddSteps = odd ? oddSteps + 1 : 0;
                        if (oddSteps >= 3) curposOk = false; // eenmalig haperen mag, structureel niet
                    }
                    driftMs = curposOk && posMs > driftPos
                        ? Math.max(0, Math.min(60_000, (nowMs - driftWall) - (posMs - driftPos)))
                        : 0;
                }
                lastWall = nowMs;
                lastPos = posMs;
                // Meer dan 10 s achter geraakt (wifi-haperingen): de WiiM weer op 'live' zetten, net als
                // opnieuw op de zender tikken. Kort gaatje in het geluid; daarna loopt alles weer gelijk.
                if (curposOk && driftMs > 10_000 && nowMs - lastResync > 120_000) {
                    // Wat de WiiM zelf zegt te spelen gaat voor (dan nooit per ongeluk een andere zender).
                    String u = playingUrl != null ? playingUrl : NowPlaying.sourceUrl();
                    lastResync = nowMs;
                    playLive(u);
                }
            } else if (online && "0".equals(mode)) {
                // Echt gestopt. Eén gemiste meting (wifi even druk) wist de meting niet.
                driftPos = -1;
                driftMs = 0;
            }
            radioPlaying = radioNow;
            invalidateState();
            if (running != null) running.syncSession();
            // Snel bij als er iets speelt (rustiger met het scherm uit: niemand kijkt); rustig als de WiiM uit of onbereikbaar is.
            pollSoon(!online ? 30000 : playing ? (screenIsOn() ? 3000 : 10000) : 5000);
        }

        /* ---------- Bediening ---------- */

        @Override
        protected ListenableFuture<?> handleSetPlayWhenReady(boolean play) {
            playing = play;
            send(play ? "setPlayerCmd:resume" : "setPlayerCmd:pause");
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleStop() {
            playing = false;
            send("setPlayerCmd:stop");
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
            if (seekCommand == COMMAND_SEEK_TO_NEXT || seekCommand == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) {
                send("setPlayerCmd:next");
            } else if (seekCommand == COMMAND_SEEK_TO_PREVIOUS || seekCommand == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) {
                send("setPlayerCmd:prev");
            } else if (positionMs != C.TIME_UNSET) {
                posMs = Math.max(0, positionMs);
                send("setPlayerCmd:seek:" + (posMs / 1000));
            }
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSetDeviceVolume(int deviceVolume, int flags) {
            changeVolume(deviceVolume, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleIncreaseDeviceVolume(int flags) {
            changeVolume(volume + 2, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleDecreaseDeviceVolume(int flags) {
            changeVolume(volume - 2, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSetDeviceMuted(boolean mute, int flags) {
            muted = mute;
            send("setPlayerCmd:mute:" + (mute ? 1 : 0));
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleRelease() {
            released = true;
            main.removeCallbacks(pollTask);
            io.shutdownNow();
            volIo.shutdownNow();
            return Futures.immediateVoidFuture();
        }

        /** Volume dat de app net heeft ingesteld: alleen tonen, niet opnieuw versturen. */
        void knownVolume(int v) {
            volume = Math.max(0, Math.min(100, v));
            volSent = volume;
            invalidateState();
        }

        void changeVolume(int v, boolean tellApp) {
            volume = Math.max(0, Math.min(100, v));
            volTouched = System.currentTimeMillis();
            volTarget = volume;
            invalidateState();
            // Snel achter elkaar drukken: alleen het laatste volume versturen.
            volIo.execute(() -> {
                int target = volTarget;
                String h = host;
                if (target == volSent || h == null) return;
                try {
                    WiimHttpPlugin.lanGet(url(h, "setPlayerCmd:vol:" + target), 3000);
                    volSent = target;
                } catch (Exception ignored) {
                    // volgende druk probeert het opnieuw
                }
            });
            VolumeListener l = volumeListener;
            if (tellApp && l != null) l.onVolume(volume);
        }

        /** Zie playLiveWithShadow. Hoogstens eens per 5 min (kort gaatje in het geluid). */
        void playLive(String u) {
            if (u == null || u.isEmpty() || u.toLowerCase().contains(".m3u8")) return;
            long now = System.currentTimeMillis();
            if (now - lastLive < 300_000) return; // hoogstens eens per 5 min
            lastLive = now;
            String safe = u.replace("&", "%26").replace("#", "%23").replace(" ", "%20");
            boolean list = u.toLowerCase().matches(".*\\.(m3u|pls)(\\?.*)?$");
            send(list ? "setPlayerCmd:m3u:play:" + safe : "setPlayerCmd:play:" + safe);
            ShadowIcy.restartWith(u);
        }

        private void send(String command) {
            final String h = host;
            if (h == null || released) return;
            invalidateState();
            io.execute(() -> {
                try {
                    WiimHttpPlugin.lanGet(url(h, command), 3000);
                } catch (Exception ignored) {
                    // de volgende uitlezing laat de echte toestand zien
                }
            });
            pollSoon(700);
        }

        private static String url(String h, String command) {
            return "https://" + h + "/httpapi.asp?command=" + command;
        }

        /** LinkPlay levert titels als hex-gecodeerde UTF-8. */
        private static String hex(String v) {
            if (v == null || v.isEmpty() || v.length() % 2 != 0 || !v.matches("^[0-9a-fA-F]+$")) return v == null ? "" : v;
            byte[] out = new byte[v.length() / 2];
            for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(v.substring(i * 2, i * 2 + 2), 16);
            return new String(out, StandardCharsets.UTF_8);
        }

        private static String clean(String v) {
            if (v == null) return "";
            String t = v.trim();
            if (t.matches("(?i)^(un_?known?|null|none|-)$") || t.matches("(?i)^https?://.*")) return "";
            return t;
        }

        private static String firstNonEmpty(String a, String b) {
            return a.isEmpty() ? b : a;
        }
    }
}
