package nl.gijsbitter.wiimhub;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Doorgifte: de telefoon haalt de radiostream op en geeft hem door aan de WiiM (Gijs, 20 nov 2026).
 *
 * De WiiM meldt niet welk stuk van de stream hij laat horen, dus een titel bij de WiiM was altijd een
 * schatting. Via de doorgifte weten we precies hoeveel bytes de WiiM heeft gekregen en op welke byte
 * elke titel in de stream staat. Zodra de buffer van de WiiM vol is, leest hij alleen nog zo snel als hij
 * afspeelt; 'gekregen min buffer' is dan precies de plek die nu klinkt. Hapert de WiiM, dan leest hij ook
 * niet en schuift de titel vanzelf mee. Alleen voor gewone streams (ICY), niet voor HLS.
 *
 * Geen Android-code hier, zodat dit los te testen is (zie scratch-test).
 */
final class Relay {
    private Relay() {}

    static final int PORT = 47811;
    /** Tijd tussen eerste byte en eerste geluid bij de WiiM (schatting, ~1 s fout hooguit bij de start). */
    static long startupMs = 700;
    /** Na zoveel ms de buffer van de WiiM vastleggen (die is dan vol). */
    static long calibrateMs = 20_000;

    /** IPv4-adres van de telefoon op het wifi; null = geen doorgifte mogelijk. */
    static volatile String ip = null;
    /** Doorgifte tijdelijk uit (telefoon gaat weg of stream faalde via ons) tot dit moment. */
    static volatile long offUntil = 0;
    /** Wordt aangeroepen als de titel die bij de WiiM klinkt verandert. */
    static volatile Runnable onTitle = null;
    /** Achterstand (ms) die de WiiM opliep volgens curpos; alleen gebruikt als de WiiM niet terugduwt. */
    static volatile java.util.function.LongSupplier driftMs = () -> 0;

    private static ServerSocket server = null;
    private static final Map<String, String> urls = new ConcurrentHashMap<>();
    private static volatile Session cur = null;

    static synchronized void start() {
        if (server != null) return;
        try {
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(true);
            s.bind(new InetSocketAddress(PORT));
            server = s;
            Thread t = new Thread(() -> {
                while (!s.isClosed()) {
                    try {
                        Socket c = s.accept();
                        new Thread(() -> handle(c), "relay-client").start();
                    } catch (Exception e) {
                        if (s.isClosed()) return;
                    }
                }
            }, "relay-accept");
            t.setDaemon(true);
            t.start();
        } catch (Exception e) {
            server = null;
        }
    }

    static boolean ready() {
        return server != null && ip != null && System.currentTimeMillis() >= offUntil;
    }

    private static boolean relayable(String url) {
        String l = url.toLowerCase();
        return l.startsWith("http") && !l.contains(".m3u8") && !l.matches(".*\\.(m3u|pls)(\\?.*)?$");
    }

    /** Adres voor de WiiM, of null als de stream direct moet. */
    static String wrap(String url) {
        if (url == null || !ready() || !relayable(url)) return null;
        String id = Integer.toHexString(url.hashCode());
        urls.put(id, url);
        Matcher ext = Pattern.compile("\\.(mp3|aac|ogg|opus)(\\?|$)", Pattern.CASE_INSENSITIVE).matcher(url);
        return "http://" + ip + ":" + PORT + "/s/" + id + (ext.find() ? "." + ext.group(1).toLowerCase() : "");
    }

    /** Bekende stream onder een doorgifte-adres (na herstart van de app). */
    static void remember(String id, String url) {
        urls.put(id, url);
    }

    static Map<String, String> known() {
        return urls;
    }

    private static final Pattern OURS = Pattern.compile("^http://[0-9.]+:" + PORT + "/s/([0-9a-f-]+)");

    /** Doorgifte-adres terug naar de echte stream (anders ongewijzigd). */
    static String original(String u) {
        if (u == null) return null;
        Matcher m = OURS.matcher(u);
        if (!m.find()) return u;
        String o = urls.get(m.group(1));
        return o != null ? o : u;
    }

    static boolean isOurs(String u) {
        return u != null && OURS.matcher(u).find();
    }

    /** Speelt de WiiM nu via ons? */
    static boolean active() {
        Session s = cur;
        return s != null && s.alive;
    }

    /** Titel die nu bij de WiiM klinkt (ICY-tekst), null als onbekend. */
    static String heardTitle() {
        Session s = cur;
        return s != null && s.alive ? s.heard() : null;
    }

    static String activeUrl() {
        Session s = cur;
        return s != null && s.alive ? s.url : null;
    }

    static String debug() {
        Session s = cur;
        return s == null ? "geen" : s.debug();
    }

    private static void handle(Socket c) {
        try {
            c.setTcpNoDelay(true);
            // Kleine zendbuffer: anders verdwijnen honderden KB in de telefoon zelf en zien we niet dat de
            // WiiM stopt met lezen (gemeten in de test: 700 KB = 17 s titel te vroeg na een hapering).
            c.setSendBufferSize(16 * 1024);
            c.setSoTimeout(15_000);
            InputStream in = c.getInputStream();
            String line = readLine(in);
            if (line == null) { c.close(); return; }
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) { /* headers negeren */ }
            String[] parts = line.split(" ");
            String method = parts[0];
            String path = parts.length > 1 ? parts[1] : "";
            Matcher m = Pattern.compile("^/s/([0-9a-f-]+)").matcher(path);
            String url = m.find() ? urls.get(m.group(1)) : null;
            OutputStream out = c.getOutputStream();
            if (url == null) {
                out.write("HTTP/1.0 404 Not Found\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                c.close();
                return;
            }
            if (!"GET".equals(method)) {
                out.write("HTTP/1.0 200 OK\r\nContent-Type: audio/mpeg\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                c.close();
                return;
            }
            Session s = new Session(url, c);
            Session old = cur;
            cur = s;
            if (old != null) old.close();
            s.run();
        } catch (Exception e) {
            try { c.close(); } catch (Exception ignored) { }
        }
    }

    private static String readLine(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int ch;
        while ((ch = in.read()) != -1) {
            if (ch == '\n') break;
            if (ch != '\r') b.write(ch);
            if (b.size() > 8192) break;
        }
        if (ch == -1 && b.size() == 0) return null;
        return b.toString("ISO-8859-1");
    }

    static final class Session {
        final String url;
        final Socket client;
        volatile boolean alive = true;
        private volatile boolean closedByUs = false;
        private HttpURLConnection up;

        /** Bytes audio die de WiiM heeft gekregen. */
        volatile long received = 0;
        volatile long tFirst = 0;
        /** Bytes per seconde (uit icy-br, anders gemeten). */
        volatile double rate = 0;
        /** Buffer van de WiiM in bytes (vastgelegd na calibrateMs); -1 = nog niet. */
        volatile long buffer = -1;
        private long r20 = -1, t20 = 0;
        /** Tijd in write() (WiiM duwt terug) en totaal, om te zien of de WiiM terugduwt. */
        private long writeNs = 0, sinceNs = 0;
        volatile boolean pushesBack = true;
        private final List<long[]> offsets = new ArrayList<>();
        private final List<String> titles = new ArrayList<>();
        private String lastHeard = null;

        Session(String url, Socket client) {
            this.url = url;
            this.client = client;
        }

        void close() {
            closedByUs = true;
            alive = false;
            try { client.close(); } catch (Exception ignored) { }
            try { if (up != null) up.disconnect(); } catch (Exception ignored) { }
        }

        String debug() {
            return "alive=" + alive + " rx=" + received + " rate=" + Math.round(rate) + " buf=" + buffer
                + " terugduwen=" + pushesBack + " titel=" + heard();
        }

        synchronized String heard() {
            if (titles.isEmpty()) return null;
            long pos = playedBytes();
            String t = titles.get(0);
            for (int i = 0; i < titles.size(); i++) {
                if (offsets.get(i)[0] <= pos) t = titles.get(i);
                else break;
            }
            return t;
        }

        /** Byte die nu bij de WiiM klinkt. */
        long playedBytes() {
            if (tFirst == 0) return 0;
            long el = System.currentTimeMillis() - tFirst;
            if (buffer >= 0) {
                long drift = pushesBack ? 0 : Math.round(driftMs.getAsLong() * rate / 1000.0);
                return Math.max(0, received - buffer - drift);
            }
            if (rate <= 0) return 0;
            return Math.max(0, Math.round((el - startupMs) * rate / 1000.0));
        }

        private void calibrate() {
            long now = System.currentTimeMillis();
            long el = now - tFirst;
            if (buffer >= 0 || el < calibrateMs) return;
            if (rate <= 0) {
                // Geen icy-br: tempo meten zodra de buffer vol is (20-40 s).
                if (r20 < 0) { r20 = received; t20 = now; return; }
                if (now - t20 < 20_000) return;
                rate = (received - r20) * 1000.0 / (now - t20);
                if (rate <= 0) return;
            }
            buffer = Math.max(0, received - Math.round((el - startupMs) * rate / 1000.0));
        }

        void run() {
            OutputStream out = null;
            boolean upstreamFailed = false;
            try {
                URL u = new URL(url);
                for (int hop = 0; hop < 5; hop++) {
                    up = (HttpURLConnection) u.openConnection();
                    up.setInstanceFollowRedirects(false);
                    up.setRequestProperty("Icy-MetaData", "1");
                    up.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) BitterFM/1.0");
                    up.setConnectTimeout(8000);
                    up.setReadTimeout(15000);
                    int code = up.getResponseCode();
                    if (code < 300 || code >= 400) break;
                    String loc = up.getHeaderField("Location");
                    up.disconnect();
                    if (loc == null) break;
                    u = new URL(u, loc);
                }
                if (up.getResponseCode() >= 300) { upstreamFailed = true; throw new java.io.IOException("upstream " + up.getResponseCode()); }
                String mi = up.getHeaderField("icy-metaint");
                int metaint = mi == null ? 0 : Integer.parseInt(mi.trim());
                String br = up.getHeaderField("icy-br");
                if (br != null) {
                    try {
                        int kbps = Integer.parseInt(br.split(",")[0].trim());
                        if (kbps >= 16 && kbps <= 1000) rate = kbps * 125.0;
                    } catch (NumberFormatException ignored) { }
                }
                String type = up.getContentType();
                if (type == null || type.isEmpty()) type = "audio/mpeg";
                InputStream in = new BufferedInputStream(up.getInputStream(), 32 * 1024);
                out = client.getOutputStream();
                out.write(("HTTP/1.0 200 OK\r\nContent-Type: " + type + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n")
                    .getBytes(StandardCharsets.US_ASCII));
                byte[] buf = new byte[8192];
                int inBlock = 0;
                long winStart = System.nanoTime();
                while (alive) {
                    int want = metaint > 0 ? Math.min(buf.length, metaint - inBlock) : buf.length;
                    int n;
                    try {
                        n = in.read(buf, 0, want);
                    } catch (java.io.IOException e) {
                        upstreamFailed = true;
                        throw e;
                    }
                    if (n < 0) { upstreamFailed = true; break; }
                    long w0 = System.nanoTime();
                    out.write(buf, 0, n);
                    long w1 = System.nanoTime();
                    if (tFirst == 0) tFirst = System.currentTimeMillis();
                    received += n;
                    writeNs += w1 - w0;
                    if (w1 - winStart > 30_000_000_000L) {
                        // Duwt de WiiM terug (wij wachten op hem), dan klopt 'gekregen min buffer' altijd.
                        pushesBack = writeNs > (w1 - winStart) / 5;
                        writeNs = 0;
                        winStart = w1;
                    }
                    inBlock += n;
                    if (metaint > 0 && inBlock >= metaint) {
                        inBlock = 0;
                        int len;
                        try {
                            len = in.read() * 16;
                            byte[] meta = new byte[Math.max(0, len)];
                            int got = 0;
                            while (got < len) {
                                int r = in.read(meta, got, len - got);
                                if (r < 0) throw new java.io.EOFException();
                                got += r;
                            }
                            if (len > 0) addTitle(new String(meta, StandardCharsets.UTF_8));
                        } catch (java.io.IOException e) {
                            upstreamFailed = true;
                            throw e;
                        }
                    }
                    calibrate();
                    String h = heard();
                    if (h != null && !h.equals(lastHeard)) {
                        lastHeard = h;
                        Runnable cb = onTitle;
                        if (cb != null) cb.run();
                    }
                }
            } catch (Exception e) {
                // WiiM weg (gestopt/andere zender) of stream kapot
            } finally {
                alive = false;
                // Stream faalde via ons: 10 min direct laten spelen (herstel in WiimRemoteService start dan direct).
                if (upstreamFailed && !closedByUs) offUntil = System.currentTimeMillis() + 600_000;
                try { client.close(); } catch (Exception ignored) { }
                try { if (up != null) up.disconnect(); } catch (Exception ignored) { }
                Runnable cb = onTitle;
                if (cb != null) cb.run();
            }
        }

        private synchronized void addTitle(String meta) {
            Matcher m = Pattern.compile("StreamTitle='(.*?)';", Pattern.DOTALL).matcher(meta);
            if (!m.find()) return;
            String t = m.group(1).trim();
            if (!titles.isEmpty() && titles.get(titles.size() - 1).equals(t)) return;
            // Eerste titel geldt vanaf byte 0 (de server stuurt dan de titel van 'nu').
            offsets.add(new long[] { titles.isEmpty() ? 0 : received });
            titles.add(t);
            if (titles.size() > 50) { titles.remove(0); offsets.remove(0); }
        }
    }
}
