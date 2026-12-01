package nl.gijsbitter.wiimhub;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;

/**
 * Jaarlogboek voor BitterFM Wrapped: elk radionummer dat klinkt (thuis of op de telefoon),
 * ook als de app dicht is. Eén regel JSON per gebeurtenis in files/wrapped/radio-JAAR.jsonl;
 * de app leest dat bestand via Capacitor Filesystem (Directory.Data).
 * Regels: {"at","s","t","a","w"} nummer, {"at","s","w"} zender zonder nummer, {"at","stop":1} gestopt.
 */
final class Jaarlog {
    private Jaarlog() {}

    private static volatile File dir;
    private static String lastKey = "";

    static void init(android.content.Context ctx) {
        if (dir == null && ctx != null) dir = new File(ctx.getApplicationContext().getFilesDir(), "wrapped");
    }

    /** Wat er nu klinkt; dubbele meldingen (zelfde nummer, zelfde zender) tellen één keer. */
    static synchronized void heard(String title, String artist, String station) {
        boolean phone = PlaybackService.playingUri != null;
        if (!phone && !WiimRemoteService.radioPlaying) return; // geen radio (bijv. Spotify): niet loggen
        if (station == null || station.isEmpty()) return;
        boolean song = !title.isEmpty() && !artist.isEmpty();
        String key = station + "\n" + (song ? artist + "\n" + title : "");
        if (key.equals(lastKey)) return;
        lastKey = key;
        try {
            JSONObject o = new JSONObject().put("at", System.currentTimeMillis()).put("s", station).put("w", phone ? "tel" : "wiim");
            if (song) o.put("t", title).put("a", artist);
            write(o);
        } catch (Exception ignored) {
        }
    }

    /** Er speelt geen radio meer. */
    static synchronized void stopped() {
        if (lastKey.equals("stop")) return;
        boolean first = lastKey.isEmpty();
        lastKey = "stop";
        if (first) return; // net opgestart: niets om af te sluiten
        try {
            write(new JSONObject().put("at", System.currentTimeMillis()).put("stop", 1));
        } catch (Exception ignored) {
        }
    }

    private static void write(JSONObject o) {
        File d = dir;
        if (d == null) return;
        try {
            if (!d.exists()) d.mkdirs();
            File f = new File(d, "radio-" + Calendar.getInstance().get(Calendar.YEAR) + ".jsonl");
            try (FileOutputStream out = new FileOutputStream(f, true)) {
                out.write((o.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
            // schijf vol of geen toegang: dan dit nummer niet
        }
    }
}
