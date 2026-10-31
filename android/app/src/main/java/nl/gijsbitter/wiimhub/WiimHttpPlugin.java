package nl.gijsbitter.wiimhub;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.cert.X509Certificate;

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
    public static final int NATIVE_API = 4;

    @PluginMethod
    public void nativeInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("nativeApi", NATIVE_API);
        call.resolve(ret);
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

    @PluginMethod
    public void get(PluginCall call) {
        String urlStr = call.getString("url");
        int timeout = call.getInt("timeoutMs", 4000);
        if (urlStr == null) {
            call.reject("url ontbreekt");
            return;
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            if (!isPrivateHost(url.getHost())) {
                call.reject("Alleen adressen in het thuisnetwerk zijn toegestaan");
                return;
            }
            conn = (HttpURLConnection) url.openConnection();
            if (conn instanceof HttpsURLConnection) {
                HttpsURLConnection https = (HttpsURLConnection) conn;
                https.setSSLSocketFactory(lanContext().getSocketFactory());
                https.setHostnameVerifier((h, s) -> true);
            }
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setRequestMethod("GET");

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
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("body", body);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getClass().getSimpleName() + ": " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Eenvoudige GET naar de WiiM vanuit native code (alleen thuisnetwerk). */
    static void lanGet(String urlStr, int timeout) throws Exception {
        URL url = new URL(urlStr);
        if (!isPrivateHost(url.getHost())) throw new IllegalArgumentException("Geen adres in het thuisnetwerk");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            if (conn instanceof HttpsURLConnection) {
                HttpsURLConnection https = (HttpsURLConnection) conn;
                https.setSSLSocketFactory(lanContext().getSocketFactory());
                https.setHostnameVerifier((h, s) -> true);
            }
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.getResponseCode();
        } finally {
            conn.disconnect();
        }
    }
}
