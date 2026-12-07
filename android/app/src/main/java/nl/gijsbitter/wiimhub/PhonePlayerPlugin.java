package nl.gijsbitter.wiimhub;

import android.content.ComponentName;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Bediening van de telefoonspeler (PlaybackService) vanuit de app.
 * Alle Player-aanroepen gebeuren op de hoofdthread, zoals Media3 vereist.
 */
@CapacitorPlugin(name = "PhonePlayer")
public class PhonePlayerPlugin extends Plugin {

    private final Handler main = new Handler(Looper.getMainLooper());
    private ListenableFuture<MediaController> future;
    private MediaController controller;
    private String lastError = null;

    private interface WithController {
        void run(MediaController c) throws Exception;
    }

    /** Verbindt zo nodig met de dienst en voert dan de actie uit op de hoofdthread. */
    private void withController(PluginCall call, WithController action) {
        main.post(() -> {
            if (controller != null && controller.isConnected()) {
                runSafe(call, action, controller);
                return;
            }
            SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), PlaybackService.class));
            future = new MediaController.Builder(getContext(), token).buildAsync();
            future.addListener(() -> {
                try {
                    controller = future.get();
                    controller.addListener(listener);
                    runSafe(call, action, controller);
                } catch (Exception e) {
                    call.reject("Telefoonspeler niet beschikbaar: " + e.getMessage());
                }
            }, main::post);
        });
    }

    private void runSafe(PluginCall call, WithController action, MediaController c) {
        try {
            action.run(c);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    private final Player.Listener listener = new Player.Listener() {
        @Override
        public void onEvents(@NonNull Player player, @NonNull Player.Events events) {
            // Speelt weer (bijv. na zelf herstellen): oude fout niet meer melden.
            if (player.getPlaybackState() == Player.STATE_READY) lastError = null;
            notifyListeners("state", snapshot(player));
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
            // Tijdelijke netwerkfouten herstelt de speler zelf; pas als dat niet lukt, mag de app
            // een andere stream van de zender zoeken (anders vervangt een tunnel je favoriete stream).
            if (!PlaybackService.isTransient(error.errorCode) || PlaybackService.gaveUp) {
                lastError = error.getErrorCodeName();
            }
        }
    };

    private JSObject snapshot(Player p) {
        JSObject o = new JSObject();
        o.put("playing", p.isPlaying());
        o.put("playWhenReady", p.getPlayWhenReady());
        // Ook tijdens zelf opnieuw verbinden (IDLE maar wil spelen) als "laden" tonen.
        o.put("buffering", p.getPlaybackState() == Player.STATE_BUFFERING
            || (p.getPlaybackState() == Player.STATE_IDLE && p.getPlayWhenReady() && p.getMediaItemCount() > 0 && !PlaybackService.gaveUp));
        o.put("index", p.getCurrentMediaItemIndex());
        // Hoeveel audio er al binnen is maar nog niet klinkt: zoveel loopt een nieuwe titel voor.
        o.put("aheadMs", Math.max(0, p.getBufferedPosition() - p.getCurrentPosition()));
        o.put("count", p.getMediaItemCount());
        o.put("volume", p.getVolume());
        MediaItem item = p.getCurrentMediaItem();
        o.put("id", item != null ? item.mediaId : null);
        // Bij radio vult de stream (ICY) de titel, vaak als "Artiest - Titel".
        MediaMetadata md = p.getMediaMetadata();
        o.put("title", md.title != null ? md.title.toString() : null);
        o.put("artist", md.artist != null ? md.artist.toString() : null);
        o.put("station", md.station != null ? md.station.toString() : null);
        o.put("error", lastError);
        o.put("streamTitle", PinguinSite.clean(PlaybackService.playingUri, PlaybackService.streamTitle));
        return o;
    }

    static final String PREFS = "phonePlayer";

    static List<MediaItem> buildItems(org.json.JSONArray items) throws Exception {
        List<MediaItem> list = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.getJSONObject(i);
            String name = it.optString("title", "Radio");
            MediaMetadata.Builder md = new MediaMetadata.Builder()
                .setTitle(name)
                .setArtist(name)
                .setStation(name)
                .setIsPlayable(true);
            // Omroep-API per zender: zo weet de melding/auto ook het nummer na wisselen via het stuur.
            NowPlaying.registerApi(it.getString("url"), it.optString("apiType", ""), it.optString("apiUrl", ""));
            String art = it.optString("artwork", "");
            if (!art.isEmpty()) md.setArtworkUri(Uri.parse(art));
            list.add(new MediaItem.Builder()
                .setMediaId(it.getString("id"))
                .setUri(it.getString("url"))
                .setMediaMetadata(md.build())
                .build());
        }
        return list;
    }

    /** De laatst gespeelde zenderlijst (voor hervatten zonder app); leeg als er niets is. */
    static List<MediaItem> savedItems(android.content.Context ctx) {
        try {
            String raw = ctx.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE).getString("items", null);
            return raw == null ? new ArrayList<>() : buildItems(new org.json.JSONArray(raw));
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        JSArray items = call.getArray("items");
        int index = call.getInt("index", 0);
        if (items == null || items.length() == 0) {
            call.reject("Geen zenders opgegeven");
            return;
        }
        List<MediaItem> list;
        try {
            list = buildItems(items);
        } catch (Exception e) {
            call.reject("Ongeldige zenderlijst: " + e.getMessage());
            return;
        }
        // Onthouden, zodat 'play' van de auto de laatste zender weer aanzet als de app dicht is.
        getContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE).edit()
            .putString("items", items.toString())
            .putInt("index", Math.max(0, Math.min(index, list.size() - 1)))
            .apply();
        AudioRoute.reset(getContext());
        withController(call, c -> {
            lastError = null;
            c.setMediaItems(list, Math.max(0, Math.min(index, list.size() - 1)), 0);
            c.prepare();
            c.play();
            call.resolve(snapshot(c));
        });
    }

    /** Na 'Wat speelt er?': belmodus uit, zodat de auto weer gewone media-audio krijgt. */
    @PluginMethod
    public void resetAudio(PluginCall call) {
        main.post(() -> {
            AudioRoute.reset(getContext());
            call.resolve();
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        AudioRoute.reset(getContext());
        withController(call, c -> {
            // Radio is live: na een pauze opnieuw aansluiten in plaats van achter te lopen.
            if (c.isCurrentMediaItemLive() || c.getPlaybackState() == Player.STATE_IDLE) {
                c.seekToDefaultPosition();
                c.prepare();
            }
            c.play();
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        withController(call, c -> {
            c.pause();
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        withController(call, c -> {
            c.stop();
            c.clearMediaItems();
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void next(PluginCall call) {
        withController(call, c -> {
            c.seekToNextMediaItem();
            c.play();
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void prev(PluginCall call) {
        withController(call, c -> {
            c.seekToPreviousMediaItem();
            c.play();
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        double v = call.getDouble("value", 1.0);
        withController(call, c -> {
            c.setVolume((float) Math.max(0, Math.min(1, v)));
            call.resolve(snapshot(c));
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        withController(call, c -> call.resolve(snapshot(c)));
    }

    @Override
    protected void handleOnDestroy() {
        main.post(() -> {
            if (controller != null) {
                controller.removeListener(listener);
                controller.release();
                controller = null;
            } else if (future != null) {
                MediaController.releaseFuture(future);
            }
        });
    }
}
