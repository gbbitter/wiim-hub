package nl.gijsbitter.wiimhub;

import android.content.ComponentName;
import android.content.Intent;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Brug tussen 'Nu speelt' op de Pixel en de app. */
@CapacitorPlugin(name = "NowPlaying")
public class NowPlayingPlugin extends Plugin {

    static NowPlayingPlugin current;

    @Override
    public void load() {
        current = this;
    }

    void emit(String title, String text, long at) {
        JSObject o = new JSObject();
        o.put("title", title);
        o.put("text", text);
        o.put("at", at);
        notifyListeners("song", o, true);
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean granted = NotificationManagerCompat.getEnabledListenerPackages(getContext()).contains(getContext().getPackageName());
        JSObject o = new JSObject();
        o.put("granted", granted);
        if (NowPlayingListener.lastTitle != null) {
            o.put("title", NowPlayingListener.lastTitle);
            o.put("text", NowPlayingListener.lastText);
            o.put("at", NowPlayingListener.lastAt);
        }
        call.resolve(o);
    }

    /** Opent het scherm waar je BitterFM toegang tot meldingen geeft. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i;
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
            i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                new ComponentName(getContext(), NowPlayingListener.class).flattenToString());
        } else {
            i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent all = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            all.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(all);
        }
        call.resolve();
    }
}
