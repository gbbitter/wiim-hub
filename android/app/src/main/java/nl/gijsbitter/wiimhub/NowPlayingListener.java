package nl.gijsbitter.wiimhub;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/**
 * Leest de meldingen van Pixel 'Nu speelt' (Now Playing) mee, zodat BitterFM
 * kan laten zien welk nummer er in de kamer klinkt. Alleen meldingen van de
 * Pixel-dienst zelf worden bekeken; alle andere meldingen worden genegeerd.
 */
public class NowPlayingListener extends NotificationListenerService {

    private static final String[] SOURCES = {
        "com.google.android.as",            // Android System Intelligence (nieuwere Pixels)
        "com.google.intelligence.sense",    // oudere Pixels
    };

    static volatile String lastTitle;
    static volatile String lastText;
    static volatile long lastAt;
    static volatile boolean connected;

    private static boolean fromNowPlaying(String pkg) {
        for (String s : SOURCES) if (s.equals(pkg)) return true;
        return false;
    }

    @Override
    public void onListenerConnected() {
        connected = true;
        // Een melding die er al staat meteen oppikken.
        try {
            for (StatusBarNotification sbn : getActiveNotifications()) handle(sbn);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onListenerDisconnected() {
        connected = false;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        handle(sbn);
    }

    private void handle(StatusBarNotification sbn) {
        if (sbn == null || !fromNowPlaying(sbn.getPackageName())) return;
        Notification n = sbn.getNotification();
        if (n == null) return;
        Bundle x = n.extras;
        CharSequence title = x.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence text = x.getCharSequence(Notification.EXTRA_TEXT);
        if (title == null || title.length() == 0) return;
        String t = title.toString();
        String tx = text != null ? text.toString() : "";
        if (t.equals(lastTitle) && tx.equals(lastText)) return;
        lastTitle = t;
        lastText = tx;
        lastAt = System.currentTimeMillis();
        NowPlayingPlugin p = NowPlayingPlugin.current;
        if (p != null) p.emit(t, tx, lastAt);
    }
}
