package nl.gijsbitter.wiimhub;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Luistert 'mee' met de stream die de WiiM speelt, om de titel op het juiste moment te tonen.
 *
 * De WiiM geeft bij een stream via BitterFM zelf geen titel door. Een losse uitlezing van de stream
 * of de omroep-API loopt voor of achter, afhankelijk van de server (gemeten nov 2026: Pinguin ~22 s
 * achter, KINK ~13 s voor). Daarom houden we zelf één verbinding open met dezelfde stream en lezen
 * de titels die ín de stream zitten. De WiiM speelt vanaf hetzelfde punt (begin van de 'burst' die
 * de server bij het verbinden stuurt) in normaal tempo; een titel die op audiopositie X staat, klinkt
 * dus X na het begin. Zo loopt de titel gelijk met de muziek, voor elke zender met ICY-titels.
 * Kost data zolang de WiiM radio speelt (alleen thuis, via wifi).
 */
final class ShadowIcy {
    private ShadowIcy() {}

    /** Tijd tussen verbinden en eerste geluid bij de WiiM (schatting). */
    private static final long STARTUP_MS = 1500;

    private static volatile String url = null;
    /** Streams zonder ICY-titels of bitrate: niet steeds opnieuw proberen. */
    private static final java.util.Set<String> UNSUPPORTED = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static Thread thread = null;
    private static final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();

    /** Titel die nu klinkt (ruwe StreamTitle), null als nog onbekend. */
    static volatile String current = null;
    /** Laatste keer dat er data binnenkwam. */
    private static volatile long lastData = 0;

    /** Meeluisteren met deze stream (doet niets als dat al gebeurt). */
    static synchronized void follow(String u) {
        if (u == null || u.isEmpty() || u.toLowerCase().contains(".m3u8")) {
            stop();
            return;
        }
        if (u.equals(url) && thread != null && thread.isAlive()) return;
        if (UNSUPPORTED.contains(u)) {
            stop();
            return;
        }
        stop();
        url = u;
        Thread t = new Thread(() -> run(u), "ShadowIcy");
        t.setDaemon(true);
        thread = t;
        t.start();
    }

    static synchronized void stop() {
        url = null;
        current = null;
        if (thread != null) thread.interrupt();
        thread = null;
    }

    /** Weet de meeluisteraar wat er nu klinkt op deze stream? */
    static boolean knows(String u) {
        return u != null && u.equals(url) && current != null && System.currentTimeMillis() - lastData < 20_000;
    }

    private static void run(String u) {
        int failures = 0;
        while (u.equals(url)) {
            HttpURLConnection conn = null;
            try {
                conn = WiimHttpPlugin.openIcy(u, 15000);
                if (conn == null) { // geen ICY-titels in deze stream: niets te doen
                    UNSUPPORTED.add(u);
                    return;
                }
                int metaint = Integer.parseInt(conn.getHeaderField("icy-metaint").trim());
                int kbps = 0;
                String br = conn.getHeaderField("icy-br");
                if (br != null) kbps = Integer.parseInt(br.split(",")[0].trim());
                if (kbps <= 0) { // zonder bitrate geen audiotijd
                    UNSUPPORTED.add(u);
                    return;
                }
                InputStream in = conn.getInputStream();
                final long start = System.currentTimeMillis() + STARTUP_MS;
                long audioBytes = 0;
                byte[] buf = new byte[16384];
                String lastSeen = null;
                failures = 0;
                while (u.equals(url)) {
                    int left = metaint;
                    while (left > 0) {
                        int n = in.read(buf, 0, Math.min(buf.length, left));
                        if (n < 0) throw new Exception("einde stream");
                        left -= n;
                    }
                    audioBytes += metaint;
                    lastData = System.currentTimeMillis();
                    int len = in.read() * 16;
                    if (len < 0) throw new Exception("einde stream");
                    if (len == 0) continue;
                    byte[] meta = new byte[len];
                    int off = 0;
                    while (off < len) {
                        int n = in.read(meta, off, len - off);
                        if (n < 0) throw new Exception("einde stream");
                        off += n;
                    }
                    Matcher m = Pattern.compile("StreamTitle='(.*?)';", Pattern.DOTALL)
                        .matcher(new String(meta, StandardCharsets.UTF_8));
                    if (!m.find()) continue;
                    final String t = m.group(1).trim();
                    if (t.equals(lastSeen)) continue;
                    lastSeen = t;
                    // Deze titel hoort bij audio vanaf positie audioBytes: klinkt op start + die tijd.
                    long playAt = start + audioBytes * 8 / kbps;
                    long delay = Math.max(0, playAt - System.currentTimeMillis());
                    timer.schedule(() -> {
                        if (u.equals(url)) {
                            current = t;
                            NowPlaying.onShadowTitle();
                        }
                    }, delay, TimeUnit.MILLISECONDS);
                }
            } catch (Exception e) {
                // Verbinding weg: na een pauze opnieuw (de WiiM verbindt dan meestal ook opnieuw).
                if (!u.equals(url)) return;
                failures++;
                try {
                    Thread.sleep(Math.min(30_000, 2000L * failures));
                } catch (InterruptedException ie) {
                    return;
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    }
}
