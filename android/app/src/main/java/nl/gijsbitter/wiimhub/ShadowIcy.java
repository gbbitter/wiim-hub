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
 * dus X na het begin, plus de achterstand die de WiiM sindsdien opliep (haperingen, zie
 * WiimRemoteService.driftMs). Zo loopt de titel gelijk met de muziek, voor elke zender met ICY-titels.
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
    /** Titels die nog moeten klinken: {klokmoment bij live-WiiM (start + audiopositie), titel}, in volgorde. */
    private static final java.util.concurrent.ConcurrentLinkedQueue<Object[]> queue = new java.util.concurrent.ConcurrentLinkedQueue<>();
    /** Moment (klok) waarop audiopositie 0 van de huidige verbinding bij de WiiM klinkt. */
    private static volatile long start = 0;
    private static volatile String queueUrl = null;

    /** Klok die titels op tijd laat klinken; loopt alleen zolang we meeluisteren (zuinig, Gijs 1 dec). */
    private static java.util.concurrent.ScheduledFuture<?> clock = null;

    private static void startClock() {
        if (clock != null) return;
        // Elke 300 ms: is de WiiM (rekening houdend met zijn achterstand) bij de volgende titel?
        clock = timer.scheduleWithFixedDelay(() -> {
            try {
                boolean changed = false;
                Object[] next;
                while ((next = queue.peek()) != null) {
                    long due = (Long) next[0] + WiimRemoteService.driftMs;
                    if (System.currentTimeMillis() < due) break;
                    queue.poll();
                    String u = url;
                    if (u != null && u.equals(queueUrl)) {
                        current = (String) next[1];
                        changed = true;
                    }
                }
                if (changed) NowPlaying.onShadowTitle();
            } catch (Throwable ignored) {
                // volgende ronde
            }
        }, 300, 300, TimeUnit.MILLISECONDS);
    }

    private static void stopClock() {
        if (clock != null) clock.cancel(false);
        clock = null;
    }

    /** Opnieuw verbinden (de WiiM is net opnieuw op 'live' gezet): zelfde beginpunt als de WiiM. */
    static synchronized void restart() {
        String u = url;
        stop();
        if (u != null) follow(u);
    }

    /** Opnieuw verbinden met deze stream, tegelijk met een play-commando naar de WiiM. */
    static synchronized void restartWith(String u) {
        stop();
        follow(u);
    }

    /** Luistert al mee met deze stream (verbinding loopt of wordt opgezet)? */
    static synchronized boolean following(String u) {
        return u != null && u.equals(url) && thread != null && thread.isAlive();
    }

    /** Kan deze stream meegeluisterd worden (voor zover bekend)? */
    static boolean usable(String u) {
        return u != null && !u.isEmpty() && !u.toLowerCase().contains(".m3u8") && !UNSUPPORTED.contains(u);
    }

    /** Titel die nu klinkt (ruwe StreamTitle), null als nog onbekend. */
    static volatile String current = null;
    /** Titel die de stream op dit moment uitzendt (nog zonder vertraging), voor PinguinSite. */
    static volatile String live = null;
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
        // De WiiM-achterstand NIET op nul zetten: die is de totale achterstand van de WiiM op live sinds
        // zijn eigen start, en geldt net zo goed voor deze nieuwe verbinding (beide krijgen dezelfde burst).
        Thread t = new Thread(() -> run(u), "ShadowIcy");
        t.setDaemon(true);
        thread = t;
        t.start();
        startClock();
    }

    static synchronized void stop() {
        url = null;
        current = null;
        live = null;
        queue.clear();
        if (thread != null) thread.interrupt();
        thread = null;
        stopClock();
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
                // Zelfde stream opnieuw verbonden: titels die nog moeten klinken bewaren. De WiiM kan minuten
                // achter live lopen; wissen liet dan een heel nummer de vorige titel staan.
                if (!u.equals(queueUrl)) queue.clear();
                queueUrl = u;
                start = System.currentTimeMillis() + STARTUP_MS;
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
                    live = t;
                    // Deze titel hoort bij audio vanaf positie audioBytes (ms = bytes * 8 / kbit/s).
                    queue.add(new Object[] { start + audioBytes * 8 / kbps, t });
                }
            } catch (Exception e) {
                if (!u.equals(url)) return;
                // Verbinding weg (gebeurt bij sommige servers geregeld): stil opnieuw verbinden. De WiiM
                // daarvoor op live zetten gaf te vaak een gaatje in het geluid (Gijs, 8 nov).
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
