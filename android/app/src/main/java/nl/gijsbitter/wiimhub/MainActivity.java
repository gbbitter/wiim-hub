package nl.gijsbitter.wiimhub;

import android.os.Bundle;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WiimHttpPlugin.class);
        registerPlugin(PhonePlayerPlugin.class);
        registerPlugin(WiimVolumePlugin.class);
        registerPlugin(BitterMixPlugin.class);
        super.onCreate(savedInstanceState);
        // Pinguin-vriendenpagina draait in een iframe (andere site): login en reCAPTCHA hebben cookies nodig.
        android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(getBridge().getWebView(), true);
    }

    /** Belmodus van de microfoon niet laten hangen (zie AudioRoute). */
    @Override
    public void onResume() {
        super.onResume();
        AudioRoute.reset(this);
        // Melding voor de WiiM klaarzetten, ook als thuis nog niets speelt.
        WiimRemoteService.ensure(this);
        VondstReminder.ensure(this);
        MixEngine.restore(this);
    }

    /**
     * App uit beeld: de web-kant (timers elke paar seconden voor status, titels, voortgangsbalk) helemaal stilzetten.
     * Alles wat op de achtergrond moet doorlopen (melding, titels, mix, telefoonspeler) zit in de Android-diensten.
     * Batterij, Gijs 1-2 dec: BitterFM bovenaan met uren 'achtergrond'.
     */
    @Override
    public void onStop() {
        super.onStop();
        try { getBridge().getWebView().pauseTimers(); } catch (Exception ignored) {}
    }

    @Override
    public void onStart() {
        super.onStart();
        try { getBridge().getWebView().resumeTimers(); } catch (Exception ignored) {}
    }

    @Override
    public void onPause() {
        AudioRoute.reset(this);
        super.onPause();
    }

    /** Speelt er iets thuis op de WiiM? Dan regelen de volumeknoppen de WiiM. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (WiimRemoteService.isRunning() && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) WiimRemoteService.adjust(key == KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
}
