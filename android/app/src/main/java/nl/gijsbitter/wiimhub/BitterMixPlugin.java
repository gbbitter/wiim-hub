package nl.gijsbitter.wiimhub;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** BitterFM-mix op de telefoon (zie MixEngine) en de gedeelde Spotify-sleutels (zie SpotifyNative). */
@CapacitorPlugin(name = "BitterMix")
public class BitterMixPlugin extends Plugin {

    @PluginMethod
    public void setTokens(PluginCall call) {
        SpotifyNative.setTokens(getContext(), call.getString("json"));
        call.resolve();
    }

    @PluginMethod
    public void getTokens(PluginCall call) {
        JSObject r = new JSObject();
        r.put("json", SpotifyNative.getTokens(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        try {
            List<String> uris = new ArrayList<>();
            JSArray u = call.getArray("uris");
            for (int i = 0; i < u.length(); i++) uris.add(u.getString(i));
            List<String[]> jingles = new ArrayList<>();
            JSArray j = call.getArray("jingles", new JSArray());
            for (int i = 0; i < j.length(); i++) {
                JSONObject o = j.getJSONObject(i);
                jingles.add(new String[] { o.getString("url"), String.valueOf(o.getLong("ms")) });
            }
            MixEngine.start(getContext(), uris, jingles, Boolean.TRUE.equals(call.getBoolean("news", false)),
                call.getString("deviceId", ""), call.getString("wiimHost", ""));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        MixEngine.stop();
        call.resolve();
    }

    /** Mag de mix precies op tijd wekken (zuiniger)? */
    @PluginMethod
    public void exactAlarm(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", MixEngine.canExact(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void openExactAlarm(PluginCall call) {
        try {
            android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                android.net.Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void running(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", MixEngine.running());
        call.resolve(r);
    }

    /** Draait de telefoon-mix, en welke nummers speelde hij sinds de vorige keer vragen. */
    @PluginMethod
    public void state(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", MixEngine.running());
        try {
            r.put("played", new JSONArray(MixEngine.takePlayed(getContext())));
        } catch (Exception e) {
            r.put("played", new JSONArray());
        }
        call.resolve(r);
    }
}
