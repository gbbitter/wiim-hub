package nl.gijsbitter.wiimhub;

import android.app.PendingIntent;
import android.content.Intent;

import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

/**
 * Speelt radio af op de telefoon zelf, ook met het scherm uit.
 *
 * Via de MediaSession ziet de auto (bluetooth) de zender en het nummer,
 * en werken de knoppen op het stuur: volgende/vorige = volgende/vorige zender.
 */
public class PlaybackService extends MediaSessionService {

    private MediaSession session;
    private static volatile PlaybackService running;
    /** Stream en zender die nu op de telefoon spelen (null als er niets speelt), voor NowPlaying. */
    static volatile String playingUri;
    static volatile String playingStation = "";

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
        boolean fresh = NowPlaying.fresh();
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
            public void onEvents(Player p, Player.Events events) {
                MediaItem cur = p.getCurrentMediaItem();
                boolean on = p.getPlayWhenReady() && cur != null && cur.localConfiguration != null;
                playingUri = on ? cur.localConfiguration.uri.toString() : null;
                CharSequence st = cur == null ? null
                    : cur.mediaMetadata.station != null ? cur.mediaMetadata.station : cur.mediaMetadata.title;
                playingStation = st == null ? "" : st.toString();
            }
        });

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        session = new MediaSession.Builder(this, player).setSessionActivity(pi).build();
        running = this;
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
        playingUri = null;
        if (session != null) {
            session.getPlayer().release();
            session.release();
            session = null;
        }
        super.onDestroy();
    }
}
