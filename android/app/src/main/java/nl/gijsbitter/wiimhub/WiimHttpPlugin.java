package nl.gijsbitter.wiimhub;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.nio.charset.StandardCharsets;
import java.security.cert.X509Certificate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Doet GET-verzoeken naar de WiiM in het thuisnetwerk.
 *
 * De WiiM gebruikt een zelfondertekend certificaat. Dat accepteren we alleen
 * voor privé-adressen (192.168.x.x, 10.x.x.x, 172.16-31.x.x), zodat verkeer
 * naar internet gewoon de normale certificaatcontrole houdt.
 */
@CapacitorPlugin(name = "WiimHttp")
public class WiimHttpPlugin extends Plugin {

    /**
     * Ophogen bij elke wijziging in de native code. De update-knop gebruikt dit
     * om te zien of een nieuwe webversie een nieuwe APK nodig heeft.
     */
    public static final int NATIVE_API = 67;

    /** Wat er nu speelt (artiest/titel) voor de melding, het vergrendelscherm en de auto. */
    @PluginMethod
    public void setNowPlaying(PluginCall call) {
        // Loopt de melding al gelijk met de stream zelf, dan niet overschrijven met wat de app (later/vroeger) weet.
        if (!NowPlaying.synced() || !call.getString("station", "").equals(NowPlaying.station)) {
            NowPlaying.set(call.getString("title", ""), call.getString("artist", ""), call.getString("station", ""));
        }
        // Bron om ook zonder app bij te werken: de stream en eventueel de omroep-API.
        if (call.hasOption("url")) {
            NowPlaying.setSource(getContext(), call.getString("url", ""), call.getString("apiType", ""), call.getString("apiUrl", ""));
        }
        call.resolve();
    }

    /** Volgorde artiest/titel per nummer en zender (JSON uit order.ts in de app). */
    @PluginMethod
    public void setTitleOrder(PluginCall call) {
        NowPlaying.setOrder(getContext(), call.getString("order", ""));
        call.resolve();
    }

    /** Wat de melding nu toont (al met de juiste vertraging bijgehouden, ook als de app dicht was). */
    @PluginMethod
    public void getNowPlaying(PluginCall call) {
        JSObject ret = new JSObject();
        boolean fresh = NowPlaying.fresh();
        ret.put("title", fresh ? NowPlaying.title : "");
        ret.put("artist", fresh ? NowPlaying.artist : "");
        ret.put("station", NowPlaying.station);
        ret.put("synced", NowPlaying.synced());
        call.resolve(ret);
    }

    /** Hoe lang een opgehaalde titel moet wachten tot het nummer echt klinkt (zelfde regels als de melding). */
    @PluginMethod
    public void titleLag(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("ms", NowPlaying.lagMs(call.getString("url", ""), Boolean.TRUE.equals(call.getBoolean("viaApi", false))));
        call.resolve(ret);
    }

    /** Pinguin-vondsten: herinnering werkdagen 7:30 aan/uit (zie VondstReminder). */
    @PluginMethod
    public void setVondstReminder(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (on && android.os.Build.VERSION.SDK_INT >= 33 && getActivity() != null
            && androidx.core.content.ContextCompat.checkSelfPermission(getContext(), android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            androidx.core.app.ActivityCompat.requestPermissions(getActivity(), new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 2010);
        }
        VondstReminder.set(getContext(), on);
        call.resolve();
    }

    /**
     * Radio op de WiiM via UPnP/DLNA (SetAVTransportURI + Play), zoals muziekapps een stream sturen.
     * Gijs 23 nov: via 'setPlayerCmd:play' (WiiM: CustomPushUrl) haperde dezelfde stream wel, via WiiM Home niet.
     * Geen TuneIn. Lukt UPnP niet, dan valt de app terug op het oude commando.
     */
    @PluginMethod
    public void upnpPlay(PluginCall call) {
        String host = call.getString("host", "");
        String url = call.getString("url", "");
        String title = call.getString("title", "Radio");
        if (!isPrivateHost(host) || !url.matches("^https?://.+")) {
            call.reject("Ongeldig adres");
            return;
        }
        io.execute(() -> {
            try {
                upnpPlay(host, url, title);
                call.resolve();
            } catch (Exception e) {
                WiimLog.add("UPnP mislukt: " + e.getMessage());
                call.reject("UPnP mislukt: " + e.getMessage());
            }
        });
    }

    /** True zolang de app de radio via UPnP liet spelen (WiiM meldt dan mode 2, net als bij AirPlay/DLNA). */
    static volatile boolean upnpRadio = false;
    /** Ook na een herstart van de app onthouden (Gijs weg en terug: anders 'AirPlay' zonder titel). */
    static volatile android.content.Context appContext;

    @Override
    public void load() {
        initUpnp(getContext());
    }

    static void initUpnp(android.content.Context c) {
        if (appContext != null || c == null) return;
        appContext = c.getApplicationContext();
        upnpRadio = appContext.getSharedPreferences("wiim", android.content.Context.MODE_PRIVATE).getBoolean("upnpRadio", false);
    }

    static void setUpnpRadio(boolean on) {
        if (upnpRadio == on) return;
        upnpRadio = on;
        android.content.Context c = appContext;
        if (c != null) c.getSharedPreferences("wiim", android.content.Context.MODE_PRIVATE).edit().putBoolean("upnpRadio", on).apply();
    }
    private static volatile String upnpControl = null;
    private static volatile String upnpControlHost = null;

    static void upnpPlay(String host, String url, String title) throws Exception {
        WiimLog.add("app → WiiM (UPnP): " + url);
        WiimRemoteService.lastCommandAt = System.currentTimeMillis();
        WiimRemoteService.rememberRelay(url);
        String control = controlUrl(host);
        String mime = url.toLowerCase().matches(".*(\\.aac|aac[^/]*$|\\.m4a).*") ? "audio/aac" : "audio/mpeg";
        // Gijs 24 nov: zelfde gegevens als WiiM Radio meestuurt (uitgelezen met GetMediaInfo): live radio, type radio,
        // geen volgende/vorige/zoeken. Hopelijk speelt de WiiM het dan met zijn radiospeler (die niet terugsprong).
        String pi = "audio/mpeg".equals(mime) ? "http-get:*:audio/mpeg:DLNA.ORG_PN=MP3;DLNA.ORG_OP=01;" : "http-get:*:" + mime + ":*";
        String gui = "{\"loop\": {\"enabled\": false},\"next\": {\"enabled\": false},\"prev\": {\"enabled\": false},"
            + "\"queue\": {\"enabled\": false},\"seek\": {\"enabled\": false}}";
        String didl = "<?xml version=\"1.0\"?><DIDL-Lite xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\""
            + " xmlns:song=\"www.wiimu.com/song/\" xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\">"
            + "<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
            + "<item id=\"bitterfm\" type=\"radio\" name=\"" + xml(title) + "\">"
            + "<song:id>bitterfm</song:id><song:description>live</song:description><song:isLive>1</song:isLive>"
            + "<res protocolInfo=\"" + pi + "\" duration=\"0\">" + xml(url) + "</res>"
            + "<dc:title>" + xml(title) + "</dc:title><upnp:artist></upnp:artist><upnp:album></upnp:album>"
            + "<song:guibehavior>" + xml(gui) + "</song:guibehavior>"
            + "</item></DIDL-Lite>";
        soap(control, "SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>" + xml(url) + "</CurrentURI><CurrentURIMetaData>" + xml(didl) + "</CurrentURIMetaData>");
        soap(control, "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
        setUpnpRadio(true);
        // Gijs 23 nov: via UPnP stopte de WiiM na een tijd vanzelf (de stream 'eindigde', bijv. na een netwerkdip).
        // Daarom dezelfde stream als 'volgende nummer' klaarzetten: eindigt hij, dan gaat de WiiM zelf meteen verder,
        // ook als de telefoon niet thuis is. Lukt dat niet, dan herstart de app hem na 15 s stilte (alleen thuis).
        try {
            soap(control, "SetNextAVTransportURI", "<InstanceID>0</InstanceID><NextURI>" + xml(url) + "</NextURI><NextURIMetaData>" + xml(didl) + "</NextURIMetaData>");
        } catch (Exception e) {
            WiimLog.add("UPnP: volgende klaarzetten lukte niet (" + e.getMessage() + ")");
        }
    }

    private static String controlUrl(String host) {
        String control = host.equals(upnpControlHost) ? upnpControl : null;
        if (control == null) {
            control = "http://" + host + ":49152/upnp/control/rendertransport1";
            try {
                String desc = plainHttp("http://" + host + ":49152/description.xml", "GET", null, null);
                Matcher m = Pattern.compile("<serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>.*?<controlURL>([^<]+)</controlURL>", Pattern.DOTALL).matcher(desc);
                if (m.find()) {
                    String c = m.group(1).trim();
                    control = c.startsWith("http") ? c : "http://" + host + ":49152" + (c.startsWith("/") ? "" : "/") + c;
                }
            } catch (Exception ignored) {
                // standaardadres van LinkPlay proberen
            }
            upnpControl = control;
            upnpControlHost = host;
        }
        return control;
    }

    /**
     * Hoe speelt de WiiM nu (UPnP GetMediaInfo: adres + extra gegevens)? Gijs 24 nov: via WiiM Radio springt de WiiM
     * niet terug, via een los adres wel. Dit laat zien hoe WiiM Home een WiiM Radio-zender start, zodat BitterFM
     * dat kan nadoen.
     */
    static void logMediaInfo(String host, String vendor) {
        try {
            String r = soap(controlUrl(host), "GetMediaInfo", "<InstanceID>0</InstanceID>");
            String uri = tag(r, "CurrentURI");
            String meta = tag(r, "CurrentURIMetaData");
            if (meta.length() > 2500) meta = meta.substring(0, 2500) + "...";
            WiimLog.add("WiiM speelt (" + vendor + ") via UPnP-adres: " + (uri.isEmpty() ? "?" : uri));
            if (!meta.isEmpty() && !"NOT_IMPLEMENTED".equals(meta)) WiimLog.add("gegevens: " + meta);
        } catch (Exception e) {
            WiimLog.add("WiiM-gegevens niet leesbaar: " + e.getMessage());
        }
    }

    private static String tag(String xmlText, String name) {
        Matcher m = Pattern.compile("<" + name + "[^>]*>(.*?)</" + name + ">", Pattern.DOTALL).matcher(xmlText);
        if (!m.find()) return "";
        return m.group(1).replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&").trim();
    }

    private static String soap(String control, String action, String args) throws Exception {
        String body = "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\""
            + " s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:" + action
            + " xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">" + args + "</u:" + action + "></s:Body></s:Envelope>";
        return plainHttp(control, "POST", body, "\"urn:schemas-upnp-org:service:AVTransport:1#" + action + "\"");
    }

    /** Eenvoudig http-verzoek naar de WiiM (UPnP draait zonder https); fout bij status >= 300. */
    private static String plainHttp(String urlStr, String method, String body, String soapAction) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(5000);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Connection", "close");
            if (body != null) {
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
                conn.setRequestProperty("SOAPACTION", soapAction);
                conn.setFixedLengthStreamingMode(b.length);
                conn.getOutputStream().write(b);
                conn.getOutputStream().close();
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = "";
            if (in != null) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
                in.close();
                text = buf.toString(StandardCharsets.UTF_8.name());
            }
            if (status >= 300) throw new Exception("HTTP " + status);
            return text;
        } finally {
            conn.disconnect();
        }
    }

    private static String xml(String v) {
        return v.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    @PluginMethod
    public void wiimLog(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("text", WiimLog.text());
        call.resolve(ret);
    }

    @PluginMethod
    public void nativeInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("nativeApi", NATIVE_API);
        call.resolve(ret);
    }

    /**
     * Nieuwste APK downloaden en installeren (Gijs, 21 nov 2026: niet meer zelf de APK downloaden).
     * Eerste keer vraagt Android om 'Installeren van onbekende apps' toe te staan voor BitterFM.
     */
    @PluginMethod
    public void installApk(PluginCall call) {
        String urlStr = call.getString("url");
        android.content.Context ctx = getContext();
        if (urlStr == null || !urlStr.startsWith("https://")) { call.reject("Geen geldig adres"); return; }
        if (android.os.Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                android.net.Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            call.reject("Zet 'Toestaan uit deze bron' aan voor BitterFM, ga terug en tik nog een keer op Update installeren.");
            return;
        }
        io.execute(() -> {
            java.io.File apk = new java.io.File(ctx.getCacheDir(), "update.apk");
            try {
                // Downloaden (radio.gijsbitter.nl stuurt door naar GitHub).
                URL u = new URL(urlStr);
                HttpURLConnection conn = null;
                for (int hop = 0; hop < 5; hop++) {
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "BitterFM");
                    int code = conn.getResponseCode();
                    if (code < 300 || code >= 400) break;
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    u = new URL(u, loc);
                    if (!"https".equals(u.getProtocol())) throw new Exception("onveilige doorverwijzing");
                }
                if (conn.getResponseCode() != 200) throw new Exception("download HTTP " + conn.getResponseCode());
                try (InputStream in = conn.getInputStream(); java.io.OutputStream out = new java.io.FileOutputStream(apk)) {
                    byte[] b = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(b)) != -1) out.write(b, 0, n);
                } finally {
                    conn.disconnect();
                }
                // Alleen echt een nieuwere BitterFM installeren.
                android.content.pm.PackageManager pm = ctx.getPackageManager();
                android.content.pm.PackageInfo info = pm.getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || !ctx.getPackageName().equals(info.packageName)) throw new Exception("download is geen BitterFM-app");
                long mine = androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(pm.getPackageInfo(ctx.getPackageName(), 0));
                long theirs = androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(info);
                if (theirs <= mine) {
                    apk.delete();
                    JSObject ret = new JSObject();
                    ret.put("state", "current");
                    call.resolve(ret);
                    return;
                }
                android.content.pm.PackageInstaller inst = pm.getPackageInstaller();
                android.content.pm.PackageInstaller.SessionParams params =
                    new android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(ctx.getPackageName());
                int id = inst.createSession(params);
                try (android.content.pm.PackageInstaller.Session session = inst.openSession(id)) {
                    try (java.io.InputStream in = new java.io.FileInputStream(apk);
                         java.io.OutputStream out = session.openWrite("BitterFM.apk", 0, apk.length())) {
                        byte[] b = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(b)) != -1) out.write(b, 0, n);
                        session.fsync(out);
                    }
                    android.content.Intent done = new android.content.Intent(ctx, InstallReceiver.class);
                    int flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT
                        | (android.os.Build.VERSION.SDK_INT >= 31 ? android.app.PendingIntent.FLAG_MUTABLE : 0);
                    android.app.PendingIntent pi = android.app.PendingIntent.getBroadcast(ctx, id, done, flags);
                    session.commit(pi.getIntentSender());
                }
                apk.delete();
                JSObject ret = new JSObject();
                ret.put("state", "installing");
                ret.put("version", theirs);
                call.resolve(ret);
            } catch (Exception e) {
                apk.delete();
                call.reject("Update mislukt: " + e.getMessage());
            }
        });
    }

    private static SSLContext lanSslContext;

    private static synchronized SSLContext lanContext() throws Exception {
        if (lanSslContext == null) {
            TrustManager[] trustAll = new TrustManager[] {
                new X509TrustManager() {
                    public void checkClientTrusted(X509Certificate[] chain, String authType) {}
                    public void checkServerTrusted(X509Certificate[] chain, String authType) {}
                    public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
                }
            };
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, trustAll, new java.security.SecureRandom());
            lanSslContext = ctx;
        }
        return lanSslContext;
    }

    /**
     * Steeds dezelfde fabriek en controle: dan hergebruikt Android de versleutelde verbinding met de WiiM
     * (keep-alive) in plaats van elke paar seconden een nieuwe TLS-handdruk, die de WiiM rekenkracht kost.
     */
    private static javax.net.ssl.SSLSocketFactory lanFactory;
    private static final javax.net.ssl.HostnameVerifier LAN_HOSTS = (h, sess) -> true;

    private static synchronized javax.net.ssl.SSLSocketFactory lanSockets() throws Exception {
        if (lanFactory == null) lanFactory = lanContext().getSocketFactory();
        return lanFactory;
    }

    private static boolean isPrivateHost(String host) {
        // Alleen letterlijke IPv4-adressen; geen DNS-namen die ergens anders heen kunnen wijzen.
        if (!host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) return false;
        try {
            InetAddress a = InetAddress.getByName(host);
            return a.isSiteLocalAddress() || a.isLinkLocalAddress();
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Netwerkverzoeken op eigen threads: anders wachten alle plugin-aanroepen (ook de
     * telefoonspeler) op één trage of onbereikbare WiiM of radiostream.
     */
    private static final ExecutorService io = Executors.newCachedThreadPool();

    @PluginMethod
    public void get(PluginCall call) {
        io.execute(() -> doGet(call));
    }

    private void doGet(PluginCall call) {
        String urlStr = call.getString("url");
        int timeout = call.getInt("timeoutMs", 4000);
        if (urlStr == null) {
            call.reject("url ontbreekt");
            return;
        }
        try {
            URL url = new URL(urlStr);
            if (!isPrivateHost(url.getHost())) {
                call.reject("Alleen adressen in het thuisnetwerk zijn toegestaan");
                return;
            }
            String[] res = lanRequest(urlStr, timeout);
            JSObject ret = new JSObject();
            ret.put("status", Integer.parseInt(res[0]));
            ret.put("body", res[1]);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    /**
     * GET naar de WiiM: {status, body}. Een verbinding uit de keep-alive-pool kan dood zijn (telefoon sliep,
     * wifi even weg, WiiM sloot hem stil): dan wacht het verzoek tot de time-out en lijkt de WiiM 'niet bereikbaar'
     * terwijl hij gewoon speelt. Daarom bij een fout op een uitleesverzoek (get...) meteen één keer opnieuw,
     * met een verse verbinding. Opdrachten (volgende nummer, volume) niet herhalen.
     */
    private static String[] lanRequest(String urlStr, int timeout) throws Exception {
        urlStr = prepareCommand(urlStr);
        try {
            return lanOnce(urlStr, timeout, false);
        } catch (Exception e) {
            if (!urlStr.contains("command=get")) throw e;
            return lanOnce(urlStr, timeout, true);
        }
    }

    private static String[] lanOnce(String urlStr, int timeout, boolean fresh) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            if (conn instanceof HttpsURLConnection) {
                HttpsURLConnection https = (HttpsURLConnection) conn;
                https.setSSLSocketFactory(lanSockets());
                https.setHostnameVerifier(LAN_HOSTS);
            }
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setRequestMethod("GET");
            // Elke vraag een eigen, meteen gesloten verbinding (Gijs 22 nov): open gehouden verbindingen
            // sloot de WiiM na een paar seconden stil, waarna de volgende vraag eerst 3 s op een dode
            // verbinding wachtte. Dat gaf trage antwoorden en mogelijk last voor de WiiM zelf.
            conn.setRequestProperty("Connection", "close");
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = "";
            if (in != null) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
                in.close();
                body = buf.toString(StandardCharsets.UTF_8.name());
            }
            return new String[] { String.valueOf(status), body };
        } finally {
            conn.disconnect();
        }
    }

    /** IPv4-adres van de telefoon op het (wifi-)thuisnetwerk, of null. */
    private static Inet4Address localAddress() {
        Inet4Address fallback = null;
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InetAddress a : Collections.list(nif.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                    if (nif.getName().startsWith("wlan")) return (Inet4Address) a;
                    if (fallback == null) fallback = (Inet4Address) a;
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    /**
     * Zoekt WiiM's (LinkPlay) in het thuisnetwerk: alle adressen in hetzelfde /24-net
     * die op https antwoorden met een LinkPlay-status. Duurt een paar seconden.
     * Handig als de router de WiiM een ander adres heeft gegeven, of voor een nieuwe gebruiker.
     */
    @PluginMethod
    public void findWiim(PluginCall call) {
        WiimLog.add("app zoekt de WiiM in het netwerk");
        io.execute(() -> {
            Inet4Address me = localAddress();
            if (me == null) {
                call.reject("Niet verbonden met een thuisnetwerk");
                return;
            }
            byte[] b = me.getAddress();
            String prefix = (b[0] & 255) + "." + (b[1] & 255) + "." + (b[2] & 255) + ".";
            int self = b[3] & 255;
            ExecutorService scan = Executors.newFixedThreadPool(48);
            List<Future<JSObject>> jobs = new ArrayList<>();
            for (int i = 1; i < 255; i++) {
                if (i == self) continue;
                final String host = prefix + i;
                jobs.add(scan.submit(() -> {
                    try (Socket sock = new Socket()) {
                        sock.connect(new InetSocketAddress(host, 443), 400);
                    } catch (Exception e) {
                        return null;
                    }
                    try {
                        String body = lanFetch("https://" + host + "/httpapi.asp?command=getStatusEx", 2000);
                        org.json.JSONObject j = new org.json.JSONObject(body);
                        if (!j.has("uuid") && !j.has("DeviceName")) return null;
                        JSObject o = new JSObject();
                        o.put("host", host);
                        o.put("name", j.optString("DeviceName", j.optString("ssid", "WiiM")));
                        return o;
                    } catch (Exception e) {
                        return null;
                    }
                }));
            }
            JSArray found = new JSArray();
            for (Future<JSObject> f : jobs) {
                try {
                    JSObject o = f.get(5, TimeUnit.SECONDS);
                    if (o != null) found.put(o);
                } catch (Exception ignored) {
                }
            }
            scan.shutdownNow();
            JSObject ret = new JSObject();
            ret.put("devices", found);
            call.resolve(ret);
        });
    }

    /** Eenvoudige GET naar de WiiM vanuit native code (alleen thuisnetwerk). */
    private static final String PLAY = "command=setPlayerCmd:play:";

    /**
     * Elk verzoek aan de WiiM (app, melding, herstel) komt hier langs. Bediening onthouden (stopt de WiiM
     * daarna, dan was dat bewust) en een radiostream via de telefoon laten lopen als dat kan (Relay):
     * dan weten we precies welke titel er bij de WiiM klinkt.
     */
    static String prepareCommand(String urlStr) {
        int c = urlStr.indexOf("command=");
        if (c >= 0 && !urlStr.startsWith("command=get", c)) WiimLog.add("app → WiiM: " + urlStr.substring(c + 8));
        if (urlStr.contains("setPlayerCmd") || urlStr.contains("switchmode")) WiimRemoteService.lastCommandAt = System.currentTimeMillis();
        int i = urlStr.indexOf(PLAY);
        if (i < 0) return urlStr;
        setUpnpRadio(false);
        String orig = Relay.original(urlStr.substring(i + PLAY.length())
            .replace("%26", "&").replace("%23", "#").replace("%20", " "));
        String w = Relay.wrap(orig);
        WiimRemoteService.rememberRelay(orig);
        if (w != null) return urlStr.substring(0, i) + PLAY + w;
        // Direct (doorgifte uit of niet mogelijk): altijd de echte stream, ook als het commando ons adres had.
        return urlStr.substring(0, i) + PLAY + orig.replace("&", "%26").replace("#", "%23").replace(" ", "%20");
    }

    static void lanGet(String urlStr, int timeout) throws Exception {
        lanFetch(urlStr, timeout);
    }

    /** Als lanGet, maar geeft de inhoud van het antwoord terug. */
    static String lanFetch(String urlStr, int timeout) throws Exception {
        URL url = new URL(urlStr);
        if (!isPrivateHost(url.getHost())) throw new IllegalArgumentException("Geen adres in het thuisnetwerk");
        String[] res = lanRequest(urlStr, timeout);
        if (Integer.parseInt(res[0]) >= 400) throw new Exception("HTTP " + res[0]);
        return res[1];
    }

    /**
     * GET naar een openbare https-API (bijv. 'nu op de radio' van een zender), zonder CORS-gedoe.
     * Gewone certificaatcontrole; alleen https, maximaal 512 kB.
     */
    @PluginMethod
    public void webGet(PluginCall call) {
        io.execute(() -> doWebGet(call));
    }

    private void doWebGet(PluginCall call) {
        try {
            String[] r = webFetch(call.getString("url"));
            JSObject ret = new JSObject();
            ret.put("status", Integer.parseInt(r[0]));
            ret.put("body", r[1]);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("webGet: " + e.getMessage());
        }
    }

    /** Geeft {status, body} terug. Ook gebruikt door NowPlaying op de achtergrond. */
    static String[] webFetch(String urlStr) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            if (!"https".equals(url.getProtocol())) throw new Exception("alleen https");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) BitterFM/1.0");
            conn.setRequestProperty("Accept", "application/json");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0 && out.size() < 512 * 1024) out.write(buf, 0, n);
            }
            return new String[] { String.valueOf(code), out.toString("UTF-8") };
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Eerste http(s)-adres uit een .pls- of .m3u-bestand (max. 16 kB lezen). */
    private static String firstStreamUrl(InputStream in) throws Exception {
        byte[] buf = new byte[16384];
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) break;
            off += n;
        }
        Matcher m = Pattern.compile("(https?://[^\\s\"'<>]+)").matcher(new String(buf, 0, off, StandardCharsets.UTF_8));
        return m.find() ? m.group(1) : null;
    }

    /**
     * Wat speelt er nu? Leest één ICY-metadatablok ('StreamTitle') uit een radiostream
     * en sluit de verbinding meteen weer. Werkt los van de speler, dus thuis én op de telefoon.
     */
    @PluginMethod
    public void icy(PluginCall call) {
        io.execute(() -> doIcy(call));
    }

    private void doIcy(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null) {
            call.reject("url ontbreekt");
            return;
        }
        try {
            String[] r = icyRead(urlStr);
            JSObject ret = new JSObject();
            if (r[0] != null) ret.put("name", r[0]);
            if (r[1] != null) ret.put("title", r[1]);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("ICY: " + e.getMessage());
        }
    }

    /**
     * Opent een stream met ICY-metadata (redirects en .pls/.m3u gevolgd). Null als de stream geen
     * ICY-metadata heeft (bijv. HLS). Aanroeper sluit de verbinding.
     */
    static HttpURLConnection openIcy(String urlStr, int readTimeoutMs) throws Exception {
        for (int list = 0; list < 2; list++) {
            URL url = new URL(urlStr);
            HttpURLConnection conn = null;
            for (int hop = 0; hop < 5; hop++) {
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Icy-MetaData", "1");
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) BitterFM/1.0");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(readTimeoutMs);
                int code = conn.getResponseCode();
                if (code < 300 || code >= 400) break;
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                conn = null;
                if (loc == null) break;
                url = new URL(url, loc);
            }
            if (conn == null) return null;
            if (conn.getHeaderField("icy-metaint") != null) return conn;
            String type = String.valueOf(conn.getContentType()).toLowerCase();
            String path = url.getPath().toLowerCase();
            boolean playlist = !path.endsWith(".m3u8") && !type.contains("vnd.apple")
                && (type.contains("mpegurl") || type.contains("scpls") || path.endsWith(".m3u") || path.endsWith(".pls"));
            String next = playlist && list == 0 ? firstStreamUrl(conn.getInputStream()) : null;
            conn.disconnect();
            if (next == null) return null;
            urlStr = next;
        }
        return null;
    }

    /** Geeft {icy-name, StreamTitle} terug; null waar de stream niets meldt. */
    static String[] icyRead(String urlStr) throws Exception {
        String[] ret = new String[2];
        HttpURLConnection conn = null;
        try {
          // Een playlist (.pls/.m3u) eerst openen en de eerste stream erin nemen.
          for (int list = 0; list < 2; list++) {
            URL url = new URL(urlStr);
            for (int hop = 0; hop < 5; hop++) {
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Icy-MetaData", "1");
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) BitterFM/1.0");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(8000);
                int code = conn.getResponseCode();
                if (code < 300 || code >= 400) break;
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                conn = null;
                if (loc == null) break;
                url = new URL(url, loc); // ook http <-> https
            }
            if (conn == null) return ret;
            ret[0] = conn.getHeaderField("icy-name");
            String mi = conn.getHeaderField("icy-metaint");
            if (mi == null) {
                String type = String.valueOf(conn.getContentType()).toLowerCase();
                String path = url.getPath().toLowerCase();
                boolean playlist = !path.endsWith(".m3u8") && !type.contains("vnd.apple")
                    && (type.contains("mpegurl") || type.contains("scpls") || path.endsWith(".m3u") || path.endsWith(".pls"));
                String next = playlist ? firstStreamUrl(conn.getInputStream()) : null;
                if (next != null && list == 0) {
                    conn.disconnect();
                    conn = null;
                    urlStr = next;
                    continue;
                }
                return ret; // stream zonder ICY (bijv. HLS)
            }
            int metaint = Integer.parseInt(mi.trim());
            InputStream in = conn.getInputStream();
            byte[] skip = new byte[8192];
            int left = metaint;
            while (left > 0) {
                int n = in.read(skip, 0, Math.min(skip.length, left));
                if (n < 0) throw new Exception("stream te kort");
                left -= n;
            }
            int lenByte = in.read();
            if (lenByte <= 0) {
                return ret; // leeg blok: titel ongewijzigd
            }
            byte[] buf = new byte[lenByte * 16];
            int off = 0;
            while (off < buf.length) {
                int n = in.read(buf, off, buf.length - off);
                if (n < 0) break;
                off += n;
            }
            Matcher m = Pattern.compile("StreamTitle='(.*?)';", Pattern.DOTALL)
                .matcher(new String(buf, 0, off, StandardCharsets.UTF_8));
            if (m.find()) ret[1] = m.group(1).trim();
            return ret;
          }
          return ret;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
