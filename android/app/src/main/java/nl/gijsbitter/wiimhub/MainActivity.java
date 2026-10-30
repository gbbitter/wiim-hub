package nl.gijsbitter.wiimhub;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WiimHttpPlugin.class);
        registerPlugin(PhonePlayerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
