package nl.gijsbitter.wiimhub;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Spotify Web API vanuit Android zelf, voor de BitterFM-mix op de telefoon (ook met het scherm uit).
 * De app (web) en dit deel delen één set sleutels: wie ververst, schrijft hier weg; de app leest hier
 * de nieuwste terug. Zo raakt niemand uitgelogd doordat de ander de verversingssleutel al had gebruikt.
 */
final class SpotifyNative {
    private static final String PREFS = "bitterfm.spotify";

    private SpotifyNative() {}

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** JSON {access, refresh, expires, scope, clientId}. */
    static synchronized void setTokens(Context c, String json) {
        if (json == null) prefs(c).edit().remove("t").apply();
        else prefs(c).edit().putString("t", json).apply();
    }

    static synchronized String getTokens(Context c) {
        return prefs(c).getString("t", null);
    }

    /** Geldige toegangssleutel; ververst zo nodig. Null als er niet ingelogd is of verversen mislukt. */
    static synchronized String token(Context c) {
        try {
            String raw = getTokens(c);
            if (raw == null) return null;
            JSONObject t = new JSONObject(raw);
            if (System.currentTimeMillis() < t.optLong("expires") - 60_000) return t.optString("access");
            String clientId = t.optString("clientId", "");
            if (clientId.isEmpty()) return null;
            String body = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(t.optString("refresh"), "UTF-8")
                + "&client_id=" + URLEncoder.encode(clientId, "UTF-8");
            String[] r = http("POST", "https://accounts.spotify.com/api/token", null, body, "application/x-www-form-urlencoded");
            if (!"200".equals(r[0])) return null;
            JSONObject j = new JSONObject(r[1]);
            t.put("access", j.getString("access_token"));
            if (j.has("refresh_token")) t.put("refresh", j.getString("refresh_token"));
            t.put("expires", System.currentTimeMillis() + j.optLong("expires_in", 3600) * 1000);
            if (j.has("scope")) t.put("scope", j.getString("scope"));
            setTokens(c, t.toString());
            return t.optString("access");
        } catch (Exception e) {
            return null;
        }
    }

    /** Aanroep op api.spotify.com/v1; geeft {status, body}. */
    static String[] api(Context c, String method, String path, String jsonBody) throws Exception {
        String tok = token(c);
        if (tok == null) throw new Exception("niet ingelogd");
        return http(method, "https://api.spotify.com/v1" + path, tok, jsonBody, "application/json");
    }

    private static String[] http(String method, String urlStr, String bearer, String body, String type) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            if (bearer != null) conn.setRequestProperty("Authorization", "Bearer " + bearer);
            if (body != null || "PUT".equals(method) || "POST".equals(method)) {
                byte[] b = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", type);
                conn.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = conn.getOutputStream()) {
                    o.write(b);
                }
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0 && out.size() < 1024 * 1024) out.write(buf, 0, n);
            }
            return new String[] { String.valueOf(code), out.toString("UTF-8") };
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
