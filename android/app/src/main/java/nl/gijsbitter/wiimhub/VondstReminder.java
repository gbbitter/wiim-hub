package nl.gijsbitter.wiimhub;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import androidx.core.app.NotificationCompat;
import java.util.Calendar;

/**
 * Herinnering voor de Pinguin Scouts-pitches (Gijs, 22 nov 2026): werkdagen om 7:30.
 * Pinguin-login kan niet vanuit de app (reCAPTCHA), dus dit is een vaste herinnering zonder te kijken of er iets nieuws is.
 * Tikken opent nl.gijsbitter.wiimhub://vondsten; de app toont dan de vriendenpagina.
 */
public class VondstReminder extends BroadcastReceiver {
    private static final String ACTION = "nl.gijsbitter.wiimhub.VONDSTEN";
    private static final String CHANNEL = "vondsten";
    private static final int ID = 2010;

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("vondsten", Context.MODE_PRIVATE);
    }

    public static void set(Context c, boolean on) {
        prefs(c).edit().putBoolean("on", on).apply();
        if (on) schedule(c);
        else cancel(c);
    }

    /** Bij elke start van de app opnieuw plannen (veilig: vervangt het bestaande alarm). */
    public static void ensure(Context c) {
        if (prefs(c).getBoolean("on", false)) schedule(c);
    }

    private static PendingIntent alarmIntent(Context c) {
        Intent i = new Intent(c, VondstReminder.class).setAction(ACTION);
        return PendingIntent.getBroadcast(c, ID, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static void cancel(Context c) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        if (am != null) am.cancel(alarmIntent(c));
    }

    /** Volgende werkdag 7:30 (lokale tijd) na nu. */
    static long next(long now) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        cal.set(Calendar.HOUR_OF_DAY, 7);
        cal.set(Calendar.MINUTE, 30);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_YEAR, 1);
        while (cal.get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY || cal.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY) {
            cal.add(Calendar.DAY_OF_YEAR, 1);
        }
        return cal.getTimeInMillis();
    }

    private static void schedule(Context c) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        if (am == null) return;
        // Venster van 5 minuten: geen exact-alarm-toestemming nodig.
        am.setWindow(AlarmManager.RTC_WAKEUP, next(System.currentTimeMillis()), 5 * 60_000L, alarmIntent(c));
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        if (!prefs(c).getBoolean("on", false)) return;
        if (ACTION.equals(intent.getAction())) show(c);
        schedule(c);
    }

    private static void show(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Pinguin-vondsten", NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse("nl.gijsbitter.wiimhub://vondsten")).setPackage(c.getPackageName());
        PendingIntent pi = PendingIntent.getActivity(c, ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        nm.notify(ID, new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(androidx.media3.session.R.drawable.media3_notification_small_icon)
            .setContentTitle("Pinguin-vondsten")
            .setContentText("Je 4 pitches van vandaag staan klaar.")
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build());
    }
}
