package nl.gijsbitter.wiimhub;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Wekker van de BitterFM-mix (WiiM-stand): even wakker worden om te kijken hoe lang het nummer nog duurt. */
public class MixAlarm extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        MixEngine.alarm(context);
    }
}
