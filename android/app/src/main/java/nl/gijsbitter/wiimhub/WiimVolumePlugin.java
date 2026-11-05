package nl.gijsbitter.wiimhub;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Speelt er iets thuis op de WiiM? Dan start de app WiimRemoteService: bediening in de
 * melding en op het vergrendelscherm, en de volumeknoppen regelen het volume van de WiiM
 * (zoals bij Spotify Connect). Volumewijzigingen gaan als 'volume'-event terug naar de app.
 */
@CapacitorPlugin(name = "WiimVolume")
public class WiimVolumePlugin extends Plugin {

    @Override
    public void load() {
        WiimRemoteService.volumeListener = v -> {
            JSObject o = new JSObject();
            o.put("value", v);
            notifyListeners("volume", o);
        };
    }

    @PluginMethod
    public void activate(PluginCall call) {
        String host = call.getString("host");
        int volume = call.getInt("volume", 30);
        if (host == null) {
            call.reject("host ontbreekt");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                WiimRemoteService.start(getContext(), host, volume);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void deactivate(PluginCall call) {
        // Niet meer stoppen als thuis niets speelt of de WiiM even weg is: de dienst blijft,
        // zodat de melding er meteen is als er weer iets speelt (ook met de app dicht).
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        // De dienst blijft draaien zolang de WiiM speelt; alleen de koppeling met de app los.
        WiimRemoteService.volumeListener = null;
    }
}
