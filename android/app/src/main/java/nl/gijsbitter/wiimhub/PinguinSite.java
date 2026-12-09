package nl.gijsbitter.wiimhub;

import org.json.JSONObject;

/**
 * Pinguin Radio: de titel in hun stream blijft soms minutenlang op een oud nummer hangen, terwijl hun site
 * (pinguinradio.com) al het goede nummer toont (Gijs 4 dec, ook 24 nov). De site leest die titel uit hun
 * openbare database (Firestore, doc streams/{id}, velden artist_name en track_title). Wijkt de site langer
 * dan HANG_MS af van wat de stream op dat moment uitzendt, dan geldt de site. Onofficieel: werkt het niet
 * meer, dan blijft gewoon de streamtitel staan.
 */
final class PinguinSite {
    private PinguinSite() {}

    private static final String DOC =
        "https://firestore.googleapis.com/v1/projects/pinguin-radio-d46f3/databases/(default)/documents/streams/";
    /** Openbare web-sleutel van pinguinradio.com (staat in hun site-code). */
    private static final String KEY = "AIzaSyDJwnxuIhc8Kr3IBv5hz3TBPUJ_GBlinsA";
    /**
     * Pas als de stream zo lang dezelfde titel uitzendt, hangt hij (langer dan een nummer duurt). Daarvoor geldt de
     * stream: hun site loopt soms zelf voor, achter of vast, en toonde dan een ander nummer dan er speelde (Gijs 9 dec).
     */
    private static final long HANG_MS = 12 * 60_000;
    private static final long POLL_MS = 20_000;

    private static String cachedId = null, siteTitle = null, liveSeen = null;
    private static long fetchedAt = 0, liveSince = 0;

    /**
     * Streamtitels die al eens bleven hangen (bv. dagenlang 'Grandmas House', Gijs 7 dec). Zie je die weer,
     * dan meteen de site, niet eerst weer een minuut de oude titel. Bewaard, zodat het ook na een herstart geldt.
     */
    private static final java.util.LinkedHashSet<String> stuck = new java.util.LinkedHashSet<>();
    private static android.content.SharedPreferences prefs;

    static synchronized void init(android.content.Context ctx) {
        if (prefs != null || ctx == null) return;
        prefs = ctx.getApplicationContext().getSharedPreferences("pinguinSite", android.content.Context.MODE_PRIVATE);
        for (String t : prefs.getString("stuck2", "").split("\n")) if (!t.isEmpty()) stuck.add(t);
        // Hangt al dagen (7 dec): meteen bekend, ook bij een eerste start.
        stuck.add(NowPlaying.norm("Grandmas House - Baby You're A Winner"));
    }

    private static boolean isStuck(String t) {
        return t != null && !t.trim().isEmpty() && stuck.contains(NowPlaying.norm(t));
    }

    private static void markStuck(String t) {
        if (!stuck.add(NowPlaying.norm(t))) return;
        while (stuck.size() > 20) stuck.remove(stuck.iterator().next());
        if (prefs != null) prefs.edit().putString("stuck2", String.join("\n", stuck)).apply();
    }

    /** Ruwe streamtitel voor de app: een bekende hangende Pinguin-titel nooit tonen, maar die van de site (of niets). */
    static synchronized String clean(String url, String raw) {
        String id = id(url);
        if (id == null || !isStuck(raw)) return raw;
        return siteTitle != null && id.equals(cachedId) ? siteTitle : "";
    }

    /** Pinguin-zender-id op de site bij dit stream-adres, of null (geen Pinguin). Lijst uit pinguinradio.com/api/streams-web. */
    static String id(String url) {
        if (url == null) return null;
        String u = url.toLowerCase();
        if (u.contains("streams.pinguinradio.com/")) {
            if (u.contains("/pinguinradio")) return "pinguinindie";
            if (u.contains("/pinguinclassics")) return "pinguinclassic";
            if (u.contains("/pinguinontherocks")) return "pinguinrock";
            if (u.contains("/aardschok")) return "pinguinaardschok";
            return null;
        }
        if (u.contains("samcloud.spacial.com")) {
            if (u.contains("sid=98586")) return "pinguinpop";
            if (u.contains("sid=98587")) return "pinguingroove";
            if (u.contains("sid=98569")) return "pinguinpluche";
            if (u.contains("sid=93462")) return "pinguinblues";
            if (u.contains("sid=98570")) return "pinguinworld";
            if (u.contains("sid=110690")) return "pinguinshowcase";
            if (u.contains("sid=131111")) return "vintage";
        }
        return null;
    }

    /**
     * Titel om te tonen: `inStream` (gelijk met de muziek), tenzij de stream hangt. `live` = wat de stream nu
     * uitzendt (zonder vertraging). Geeft dan 'Artiest - Titel' van de site terug.
     */
    static synchronized String fix(String url, String inStream, String live) {
        String id = id(url);
        if (id == null) return inStream;
        long now = System.currentTimeMillis();
        if (!id.equals(cachedId)) {
            cachedId = id;
            siteTitle = null;
            liveSince = 0;
            liveSeen = null;
            fetchedAt = 0;
        }
        if (now - fetchedAt >= POLL_MS) {
            fetchedAt = now;
            String fresh = fetch(id);
            if (fresh != null) siteTitle = fresh;
        }
        if (live != null && !live.trim().isEmpty() && !live.equals(liveSeen)) {
            liveSeen = live;
            liveSince = now;
        }
        if (siteTitle == null || live == null || live.trim().isEmpty()) {
            // Bekende hangende titel en de site nog niet gelezen: liever niets dan die oude titel.
            return isStuck(live) || isStuck(inStream) ? "" : inStream;
        }
        if (same(siteTitle, live)) return inStream;
        if (isStuck(live)) return siteTitle;
        // Stream wisselt gewoon van titel: die klopt (en loopt gelijk met de muziek), niet de site.
        if (now - liveSince < HANG_MS) return inStream;
        markStuck(live);
        if (!same(siteTitle, inStream == null ? "" : inStream)) WiimLog.add("Pinguin: streamtitel hangt (" + live + "), site: " + siteTitle);
        return siteTitle;
    }

    private static boolean same(String a, String b) {
        return NowPlaying.norm(a).equals(NowPlaying.norm(b));
    }

    private static String fetch(String id) {
        try {
            String[] r = WiimHttpPlugin.webFetch(DOC + id + "?key=" + KEY);
            if (!r[0].startsWith("2")) {
                failLog("HTTP " + r[0] + " " + (r[1] == null ? "" : r[1].replaceAll("\\s+", " ")));
                return null;
            }
            JSONObject f = new JSONObject(r[1]).optJSONObject("fields");
            if (f == null) return null;
            String t = str(f, "track_title"), a = str(f, "artist_name");
            if (t.isEmpty() || a.isEmpty()) return null;
            return a + " - " + t; // zelfde vorm als hun streamtitel
        } catch (Exception e) {
            failLog(String.valueOf(e));
            return null;
        }
    }

    private static long failLoggedAt = 0;

    /** Site-bron werkt niet: eens per 10 min in het logboek, om te zien waarom. */
    private static void failLog(String why) {
        long now = System.currentTimeMillis();
        if (now - failLoggedAt < 600_000) return;
        failLoggedAt = now;
        WiimLog.add("Pinguin-site niet leesbaar: " + (why.length() > 160 ? why.substring(0, 160) : why));
    }

    private static String str(JSONObject f, String k) {
        JSONObject v = f.optJSONObject(k);
        return v == null ? "" : v.optString("stringValue").trim();
    }
}
