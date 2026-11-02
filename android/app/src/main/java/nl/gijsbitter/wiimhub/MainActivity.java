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
        super.onCreate(savedInstanceState);
    }

    /** Belmodus van de microfoon niet laten hangen (zie AudioRoute). */
    @Override
    public void onResume() {
        super.onResume();
        AudioRoute.reset(this);
    }

    @Override
    public void onPause() {
        AudioRoute.reset(this);
        super.onPause();
    }

    /** Speelt er iets thuis op de WiiM? Dan regelen de volumeknoppen de WiiM. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        WiimVolumePlugin vol = WiimVolumePlugin.current;
        int key = event.getKeyCode();
        if (vol != null && vol.isActive() && (key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) vol.adjust(key == KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
}
