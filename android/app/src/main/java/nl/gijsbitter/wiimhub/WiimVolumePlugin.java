package nl.gijsbitter.wiimhub;

import android.media.MediaMetadata;
import android.media.VolumeProvider;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Laat de volumeknoppen van de telefoon het volume van de WiiM regelen,
 * zoals bij Spotify Connect: een 'remote' mediasessie met eigen volume.
 * Werkt in de app altijd (via MainActivity) en, als Android dat toestaat,
 * ook op het vergrendelscherm.
 */
@CapacitorPlugin(name = "WiimVolume")
public class WiimVolumePlugin extends Plugin {

    static WiimVolumePlugin current;

    private MediaSession session;
    private VolumeProvider provider;
    private String host;
    private int volume = 30;
    private int sent = -1;
    private boolean active = false;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    boolean isActive() {
        return active && host != null;
    }

    /** Volumeknop: 2 stappen per druk. Aangeroepen op de hoofdthread. */
    void adjust(int dir) {
        setVol(volume + dir * 2);
    }

    private void setVol(int v) {
        volume = Math.max(0, Math.min(100, v));
        if (provider != null) provider.setCurrentVolume(volume);
        // Alleen het laatste volume versturen als er snel achter elkaar wordt gedrukt.
        io.submit(() -> {
            int target = volume;
            if (target == sent || host == null) return;
            try {
                WiimHttpPlugin.lanGet("https://" + host + "/httpapi.asp?command=setPlayerCmd:vol:" + target, 3000);
                sent = target;
            } catch (Exception ignored) {
                // volgende druk probeert het opnieuw
            }
        });
        JSObject o = new JSObject();
        o.put("value", volume);
        notifyListeners("volume", o);
    }

    @PluginMethod
    public void activate(PluginCall call) {
        host = call.getString("host");
        volume = call.getInt("volume", volume);
        sent = volume;
        String title = call.getString("title", "BitterFM");
        String artist = call.getString("artist", "");
        boolean playing = call.getBoolean("playing", true);
        getActivity().runOnUiThread(() -> {
            if (session == null) {
                session = new MediaSession(getContext(), "BitterFM WiiM");
                provider = new VolumeProvider(VolumeProvider.VOLUME_CONTROL_ABSOLUTE, 100, volume) {
                    @Override
                    public void onSetVolumeTo(int v) {
                        setVol(v);
                    }

                    @Override
                    public void onAdjustVolume(int direction) {
                        if (direction != 0) adjust(direction);
                    }
                };
                session.setPlaybackToRemote(provider);
                session.setCallback(new MediaSession.Callback() {});
            }
            provider.setCurrentVolume(volume);
            session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .build());
            session.setPlaybackState(new PlaybackState.Builder()
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                    PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE)
                .build());
            session.setActive(true);
            active = true;
            current = this;
            call.resolve();
        });
    }

    @PluginMethod
    public void deactivate(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            active = false;
            if (session != null) {
                session.setActive(false);
                session.release();
                session = null;
                provider = null;
            }
            if (current == this) current = null;
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (session != null) {
            session.release();
            session = null;
        }
        active = false;
        current = null;
        io.shutdownNow();
    }
}
