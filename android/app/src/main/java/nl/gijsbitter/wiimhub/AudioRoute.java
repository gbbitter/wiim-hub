package nl.gijsbitter.wiimhub;

import android.content.Context;
import android.media.AudioManager;
import android.os.Build;

/**
 * De microfoon in de WebView ('Wat speelt er?') zet Android in belmodus (MODE_IN_COMMUNICATION).
 * Met een carkit (Ford Sync) gaat dan alle audio via het belprofiel (HFP): slecht geluid, alsof je belt.
 * Soms blijft die modus hangen; dit zet hem terug naar normaal (A2DP).
 */
final class AudioRoute {
    private AudioRoute() {}

    static void reset(Context ctx) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null || am.getMode() != AudioManager.MODE_IN_COMMUNICATION) return;
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
            else am.stopBluetoothSco();
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (Exception ignored) {
            // niets aan te doen
        }
    }
}
