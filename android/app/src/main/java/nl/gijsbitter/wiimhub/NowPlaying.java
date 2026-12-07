package nl.gijsbitter.wiimhub;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Wat er nu speelt volgens de app (uit de stream of de omroep-API). De WiiM en de
 * telefoonspeler weten dat zelf vaak niet; zo krijgen de melding, het vergrendelscherm
 * en de auto (bluetooth) toch artiest en titel.
 */
final class NowPlaying {
    private NowPlaying() {}

    static volatile String title = "";
    static volatile String artist = "";
    static volatile String station = "";
    private static volatile long at = 0;

    static void set(String t, String a, String st) {
        title = t == null ? "" : t.trim();
        artist = a == null ? "" : a.trim();
        station = st == null ? "" : st.trim();
        at = System.currentTimeMillis();
        Jaarlog.heard(title, artist, station);
        PlaybackService.onNowPlaying();
    }

    /** Zender gewisseld: oude titel en een nog wachtende titelwissel vergeten. */
    static void clearFor(String newStation) {
        if (newStation.equals(station)) return; // zelfde zender (alleen gegevens bijgewerkt)
        pendingKey = null;
        set("", "", newStation);
    }

    /** Tweede regel van de melding: "Artiest · Zender". */
    static String subline(CharSequence fallbackStation) {
        String st = station.isEmpty() && fallbackStation != null ? fallbackStation.toString() : station;
        if (artist.isEmpty()) return st;
        return st.isEmpty() ? artist : artist + " · " + st;
    }

    /** Alleen geldig als de app het onlangs (binnen 10 min) heeft doorgegeven. */
    static boolean fresh() {
        return !title.isEmpty() && System.currentTimeMillis() - at < 600_000;
    }

    /* ---------- Zelf bijwerken, ook als de app dicht is ---------- */

    // Wat de app als laatste speelde: stream-adres en (bij VRT, Radio BOB!, BBC) de omroep-API.
    private static volatile String streamUrl = "";
    private static volatile String apiType = "";
    private static volatile String apiUrl = "";
    private static ScheduledExecutorService poller;
    /** Stream-adres -> {apiType, apiUrl} van alle zenders in de lijst van de telefoonspeler. */
    private static final java.util.Map<String, String[]> APIS = new java.util.concurrent.ConcurrentHashMap<>();

    static void registerApi(String url, String type, String api) {
        if (url == null || url.isEmpty()) return;
        if (type == null || type.isEmpty() || api == null || api.isEmpty()) APIS.remove(url);
        else APIS.put(url, new String[] { type, api });
    }

    /** Stream die de app als laatste op de WiiM/telefoon zette ("" als onbekend). */
    static String sourceUrl() {
        return streamUrl;
    }

    private static final String PREFS = "nowPlaying";

    static synchronized void setSource(android.content.Context ctx, String url, String type, String api) {
        Jaarlog.init(ctx);
        PinguinSite.init(ctx);
        String u = url == null ? "" : url, t = type == null ? "" : type, a = api == null ? "" : api;
        boolean changed = !u.equals(streamUrl) || !t.equals(apiType) || !a.equals(apiUrl);
        // Andere zender op de WiiM gestart vanuit de app: telt als net begonnen.
        if (changed && !u.isEmpty() && !streamUrl.isEmpty()) WiimRemoteService.radioSince = System.currentTimeMillis();
        streamUrl = u;
        apiType = t;
        apiUrl = a;
        // Bewaren: na een herstart van de app (of telefoon) weet de melding zo nog welke zender het was.
        if (changed && ctx != null && !u.isEmpty()) {
            ctx.getApplicationContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE).edit()
                .putString("url", u).putString("apiType", t).putString("apiUrl", a).putString("station", station).apply();
        }
        startPoller();
    }

    /** Laatst bekende bron terugzetten als de dienst start zonder dat de app open is geweest. */
    static synchronized void restore(android.content.Context ctx) {
        Jaarlog.init(ctx);
        PinguinSite.init(ctx);
        if (!streamUrl.isEmpty()) {
            startPoller();
            return;
        }
        android.content.SharedPreferences p =
            ctx.getApplicationContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE);
        applyOrder(p.getString("order", ""));
        streamUrl = p.getString("url", "");
        apiType = p.getString("apiType", "");
        apiUrl = p.getString("apiUrl", "");
        if (station.isEmpty()) station = p.getString("station", "");
        startPoller();
    }

    /** Altijd aan zodra een speler draait: ook als de telefoon via auto of koptelefoon start zonder de app. */
    private static void startPoller() {
        if (poller == null) {
            poller = Executors.newSingleThreadScheduledExecutor();
            poller.scheduleWithFixedDelay(NowPlaying::tick, 10, 10, TimeUnit.SECONDS);
        }
    }

    /** Elke 20 s: speelt er radio (thuis of op de telefoon)? Dan zelf het nummer ophalen. */
    private static void tick() {
        try {
            String url, name, api, type;
            long since;
            if (PlaybackService.playingUri != null) {
                since = PlaybackService.playSince;
                // Telefoon: kan via het stuur van zender gewisseld zijn, dus de huidige stream nemen.
                url = PlaybackService.playingUri;
                name = PlaybackService.playingStation;
                boolean same = url.equals(streamUrl);
                String[] reg = same ? null : APIS.get(url);
                api = same ? apiUrl : reg != null ? reg[1] : "";
                type = same ? apiType : reg != null ? reg[0] : "";
            } else if (WiimRemoteService.radioPlaying && !streamUrl.isEmpty()) {
                since = WiimRemoteService.radioSince;
                url = streamUrl;
                name = station;
                api = apiUrl;
                type = apiType;
            } else {
                Jaarlog.stopped();
                ShadowIcy.stop();
                return;
            }
            // De titel ín de stream, op het moment dat dat stuk klinkt, loopt precies gelijk met de muziek.
            // Telefoon: die levert de speler zelf. WiiM: die meldt hem niet, dus luisteren we mee (ShadowIcy).
            String inStream;
            if (PlaybackService.playingUri != null) {
                ShadowIcy.stop();
                inStream = PinguinSite.fix(url, PlaybackService.streamTitle, PlaybackService.streamTitle);
            } else {
                // Meldt de WiiM zelf welke stream hij speelt, dan die volgen (ook als hij buiten de app om
                // van zender wisselde, of een doorverwezen adres van dezelfde stream gebruikt).
                String wiimUrl = WiimRemoteService.playingUrl;
                String follow = wiimUrl != null ? wiimUrl : url;
                if (Relay.active()) {
                    // Via de telefoon doorgegeven: we weten precies welke titel nu bij de WiiM klinkt.
                    ShadowIcy.stop();
                    inStream = Relay.heardTitle();
                } else {
                    // Nooit de WiiM zelf opnieuw starten (gaf 2-3 s stilte). Ook na thuiskomen loopt de titel gelijk:
                    // ShadowIcy schuift hem met de doorgemeten achterstand van de WiiM (driftMs) op.
                    ShadowIcy.follow(follow);
                    inStream = ShadowIcy.knows(follow) ? ShadowIcy.current : null;
                    // Pinguin: hangt hun streamtitel, dan de titel van hun site.
                    if (ShadowIcy.knows(follow) || ShadowIcy.live != null) inStream = PinguinSite.fix(follow, inStream, ShadowIcy.live);
                }
            }
            if (inStream != null) {
                String[] synced = song(inStream, "", name, null);
                // Geen nummer (praatje, reclame, jingle) en geen omroep-API: dat klopt nu ook, dus niets tonen.
                if (synced == null && api.isEmpty()) synced = new String[] { "", "" };
                if (synced != null) {
                    pendingKey = null;
                    syncedAt = System.currentTimeMillis();
                    if (!synced[0].equals(title) || !synced[1].equals(artist) || !name.equals(station)) apply(synced, name);
                    else set(synced[0], synced[1], name);
                    return;
                }
            }
            // Telefoon + stream met tijdstempels + omroep die starttijden meldt (ABC): precies wat nu klinkt.
            long heard = PlaybackService.playingUri != null ? PlaybackService.heardNow() : -1;
            if (heard > 0 && "abc".equals(type)) {
                String[] exact = abcAt(api, heard);
                if (exact != null) {
                    pendingKey = null;
                    syncedAt = System.currentTimeMillis();
                    String[] np = { exact[0], exact[1] };
                    if (!np[0].equals(title) || !np[1].equals(artist) || !name.equals(station)) apply(np, name);
                    else set(np[0], np[1], name);
                    long wait = Long.parseLong(exact[2]);
                    if (wait > 0 && wait < 15_000) poller.schedule(NowPlaying::tick, wait + 300, TimeUnit.MILLISECONDS);
                    return;
                }
            }
            String[] now = api.isEmpty() ? null : fromApi(type, api);
            boolean viaApi = now != null;
            if (now == null) {
                String[] icy = WiimHttpPlugin.icyRead(url);
                // Stream meldt niets nieuws: laten staan. Maar heeft de zender een API en weet die nu niets
                // (praatje tussen nummers), dan het vorige nummer niet laten hangen.
                if (icy[1] == null && api.isEmpty()) return;
                if (icy[1] == null) icy[1] = "";
                now = split(icy[1], name);
                if (now[1].isEmpty() || isStationText(now, name, icy[0])) now = new String[] { "", "" };
            }
            if (now[0].equals(title) && now[1].equals(artist) && name.equals(station)) {
                pendingKey = null;
                set(now[0], now[1], name); // alleen vers houden
                return;
            }
            // Zender net gestart: de speler begint vrijwel live, dus meteen tonen. In alle andere
            // gevallen (na een praatje of reclame, of de dienst start terwijl er al iets speelt)
            // loopt de opgehaalde titel voor: pas tonen als het nummer echt klinkt.
            boolean justStarted = System.currentTimeMillis() - since < 25_000;
            if (justStarted && (!name.equals(station) || title.isEmpty() && artist.isEmpty())) {
                pendingKey = null;
                apply(now, name);
                return;
            }
            // Andere zender dan wat er nog staat: oude titel weg (zendernaam tonen) en dan wachten.
            if (!name.equals(station)) apply(new String[] { "", "" }, name);
            String key = now[1] + "\n" + now[0];
            if (key.equals(pendingKey)) return; // staat al klaar
            pendingKey = key;
            final String[] fNow = now;
            final String fName = name;
            long lag = lagMs(url, viaApi);
            poller.schedule(() -> {
                if (key.equals(pendingKey) && fName.equals(currentName())) {
                    pendingKey = null;
                    apply(fNow, fName);
                }
            }, lag, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
            // netwerk weg: volgende keer weer
        }
    }

    /** Zender die nu speelt (telefoon gaat voor), om late titelwissels van een vorige zender te negeren. */
    private static String currentName() {
        return PlaybackService.playingUri != null ? PlaybackService.playingStation : station;
    }

    private static volatile String pendingKey = null;
    /** Laatste keer dat de titel uit de stream zelf (gelijklopend met de muziek) kwam. */
    private static volatile long syncedAt = 0;

    /** Komt de titel nu uit de stream zelf? Dan loopt hij gelijk en moet de app hem niet overschrijven. */
    static boolean synced() {
        return System.currentTimeMillis() - syncedAt < 30_000;
    }

    /** ShadowIcy hoort een nieuwe titel klinken: meteen bijwerken. */
    static void onShadowTitle() {
        ScheduledExecutorService p = poller;
        if (p != null) p.execute(NowPlaying::tick);
    }

    /** Nieuwe titel in de stream van de telefoonspeler: meteen bijwerken (op de achtergrondthread). */
    static void onStreamTitle() {
        ScheduledExecutorService p = poller;
        if (p != null) p.execute(NowPlaying::tick);
    }

    /**
     * {titel, artiest} als dit een echt nummer is (titel + artiest, geen zendernaam/programma/reclame),
     * anders null. Titel mag 'Artiest - Titel' in één veld zijn.
     */
    static String[] song(String rawTitle, String rawArtist, String name, String icyName) {
        if (rawTitle == null || rawTitle.trim().isEmpty()) return null;
        String[] now = rawArtist == null || rawArtist.trim().isEmpty()
            ? split(rawTitle, name) : new String[] { rawTitle.trim(), rawArtist.trim() };
        if (now[0].isEmpty() || now[1].isEmpty() || isStationText(now, name, icyName)) return null;
        return now;
    }

    private static void apply(String[] now, String name) {
        set(now[0], now[1], name);
        WiimRemoteService.refreshSoon();
    }

    /**
     * Hoeveel een titel uit de stream (nieuwe verbinding) of de omroep-API voorloopt op wat je hoort.
     * Zelfde regels als titleLagMs in App.tsx.
     */
    static long lagMs(String url, boolean fromApi) {
        boolean hls = url.toLowerCase().contains(".m3u8");
        // Telefoon met HLS: exacte achterstand op de live-rand + vaste ~15 s van studio tot live-rand
        // (segment van 10 s moet eerst klaar zijn). Geen schatting van buffer of haperingen nodig.
        // Met tijdstempels in de stream: precies hoe lang geleden het klinkende stuk is uitgezonden.
        long bl = PlaybackService.broadcastLagMs;
        if (PlaybackService.playingUri != null && bl >= 0) return Math.min(150_000, bl);
        long live = PlaybackService.liveOffsetMs;
        if (PlaybackService.playingUri != null && live >= 0) return Math.min(150_000, live + 15_000);
        // Buffer van de speler plus gemeten achterstand door haperingen/pauzes (zie driftMs).
        long base = PlaybackService.playingUri != null
            ? Math.max(PlaybackService.aheadMs, PlaybackService.driftMs)
            : 8000 + (hls ? 0 : WiimRemoteService.driftMs); // WiiM buffert ook; curpos zegt bij HLS niets
        return Math.min(600_000, base + (fromApi ? 10000 : 0) + (hls ? 20000 : 0));
    }

    /**
     * ABC: {titel, artiest, ms tot de volgende wissel} van het nummer dat op uitzendtijd `heard` klonk.
     * Lege titel = tussen twee nummers (praatje). null als de API niet bereikbaar is.
     */
    private static String[] abcAt(String apiUrl, long heard) {
        try {
            Matcher m = Pattern.compile("plays/([a-z0-9]+)/now|station=([a-z0-9]+)").matcher(apiUrl);
            if (!m.find()) return null;
            String svc = m.group(1) != null ? m.group(1) : m.group(2);
            String[] r = WiimHttpPlugin.webFetch(
                "https://music.abcradio.net.au/api/v1/plays/search.json?station=" + svc + "&limit=5&order=desc");
            if (!r[0].startsWith("2")) return null;
            JSONArray items = new JSONObject(r[1]).getJSONArray("items");
            long next = Long.MAX_VALUE;
            for (int i = 0; i < items.length(); i++) { // nieuwste eerst
                JSONObject it = items.getJSONObject(i);
                long start = parseTime(it.optString("played_time"));
                if (start <= 0) continue;
                if (start > heard) {
                    next = Math.min(next, start - heard);
                    continue;
                }
                JSONObject rec = it.optJSONObject("recording");
                long end = rec != null && rec.optInt("duration") > 0 ? start + rec.optInt("duration") * 1000L : Long.MAX_VALUE;
                JSONObject sum = it.optJSONObject("summary");
                String t = sum == null ? "" : sum.optString("title").trim();
                String a = sum == null ? "" : sum.optString("artist").trim();
                if (heard > end + 3000) { t = ""; a = ""; } // nummer is al afgelopen
                else next = Math.min(next, end + 3000 - heard);
                return new String[] { t, a, String.valueOf(next == Long.MAX_VALUE ? 0 : next) };
            }
            return new String[] { "", "", String.valueOf(next == Long.MAX_VALUE ? 0 : next) };
        } catch (Exception e) {
            return null;
        }
    }

    /** {titel, artiest} uit de API van de omroep; null als die niets weet. */
    private static String[] fromApi(String type, String url) {
        try {
            String[] r = WiimHttpPlugin.webFetch(url);
            if (!r[0].startsWith("2")) return null;
            JSONObject j = new JSONObject(r[1]);
            switch (type) {
                case "bob": {
                    JSONObject song = j.getJSONObject("result").getJSONArray("entry").getJSONObject(0)
                        .getJSONObject("song").getJSONArray("entry").getJSONObject(0);
                    JSONArray arts = song.optJSONObject("artist") != null
                        ? song.getJSONObject("artist").optJSONArray("entry") : null;
                    StringBuilder a = new StringBuilder();
                    for (int i = 0; arts != null && i < arts.length(); i++) {
                        String n = arts.getJSONObject(i).optString("name").trim();
                        if (n.isEmpty()) continue;
                        if (a.length() > 0) a.append(", ");
                        a.append(n);
                    }
                    String t = song.optString("title").trim();
                    return t.isEmpty() ? null : new String[] { t, a.toString() };
                }
                case "bbc": {
                    JSONObject s = j.getJSONArray("data").getJSONObject(0);
                    JSONObject off = s.optJSONObject("offset");
                    JSONObject t = s.optJSONObject("titles");
                    if (off == null || !off.optBoolean("now_playing") || t == null) return null;
                    String sec = t.optString("secondary").trim();
                    return sec.isEmpty() ? null : new String[] { sec, t.optString("primary").trim() };
                }
                case "vrt": {
                    JSONArray sch = j.optJSONArray("schedule");
                    JSONObject pick = null;
                    long now = System.currentTimeMillis();
                    for (int i = 0; sch != null && i < sch.length(); i++) {
                        JSONObject it = sch.getJSONObject(i).optJSONObject("nowOnAirItem");
                        if (it == null || it.optString("title").isEmpty()) continue;
                        if (!"MUSIC".equals(it.optString("nowOnAirType", "MUSIC"))) continue;
                        String time = sch.getJSONObject(i).optString("time");
                        long start = parseTime(time);
                        if (pick == null || start <= now) pick = it;
                        if (start > now) break;
                    }
                    if (pick == null) return null;
                    return new String[] { pick.optString("title").trim(), pick.optString("artist").trim() };
                }
                case "npo2": {
                    JSONArray plays = j.getJSONObject("data").getJSONObject("radioTrackPlays").getJSONArray("data");
                    JSONObject cur = null;
                    for (int i = 0; i < plays.length(); i++) {
                        JSONObject it = plays.getJSONObject(i);
                        if (cur == null || it.optString("from").compareTo(cur.optString("from")) > 0) cur = it;
                    }
                    if (cur == null || cur.optString("song").trim().isEmpty()) return null;
                    // Afgelopen nummer (praatje of nieuws erna): niets tonen.
                    String until = cur.optString("until");
                    if (!until.isEmpty() && until.compareTo(amsterdamNow(90_000)) < 0) return null;
                    return new String[] { cur.optString("song").trim(), cur.optString("artist").trim() };
                }
                case "abc": {
                    JSONObject now = j.optJSONObject("now");
                    JSONObject sum = now == null ? null : now.optJSONObject("summary");
                    String t = sum == null ? "" : sum.optString("title").trim();
                    if (t.isEmpty()) return null;
                    // Nummer afgelopen (praatje erna): niets tonen.
                    JSONObject rec = now.optJSONObject("recording");
                    int dur = rec == null ? 0 : rec.optInt("duration");
                    long start = parseTime(now.optString("played_time"));
                    if (dur > 0 && start > 0 && start + (dur + 90) * 1000L < System.currentTimeMillis()) return null;
                    return new String[] { t, sum.optString("artist").trim() };
                }
                case "nts": {
                    // Geen tracklijst live; wel de show die nu loopt. Kanaal staat achter '#'.
                    String ch = url.contains("#") ? url.substring(url.indexOf('#') + 1) : "1";
                    JSONArray res = j.getJSONArray("results");
                    for (int i = 0; i < res.length(); i++) {
                        JSONObject chan = res.getJSONObject(i);
                        if (!ch.equals(chan.optString("channel_name"))) continue;
                        JSONObject now = chan.optJSONObject("now");
                        if (now == null) return null;
                        JSONObject emb = now.optJSONObject("embeds");
                        JSONObject det = emb == null ? null : emb.optJSONObject("details");
                        String show = det == null ? "" : det.optString("name").trim();
                        if (show.isEmpty()) show = now.optString("broadcast_title").trim();
                        return show.isEmpty() ? null : new String[] { show, "" };
                    }
                    return null;
                }
                default:
                    return null;
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** Nu in Amsterdam als 'yyyy-MM-dd HH:mm:ss', min een marge (zelfde vorm als NPO's from/until). */
    private static String amsterdamNow(long marginMs) {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.ROOT);
        f.setTimeZone(java.util.TimeZone.getTimeZone("Europe/Amsterdam"));
        return f.format(new java.util.Date(System.currentTimeMillis() - marginMs));
    }

    private static long parseTime(String iso) {
        if (iso == null || iso.isEmpty()) return 0;
        for (String f : new String[] { "yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX" }) {
            try {
                return new java.text.SimpleDateFormat(f, java.util.Locale.ROOT).parse(iso).getTime();
            } catch (Exception ignored) {
                // volgende vorm proberen
            }
        }
        return 0;
    }

    /** 'Artiest - Titel' -> {titel, artiest}, of omgedraaid als de app (via Spotify) weet dat deze zender 'Titel - Artiest' stuurt. Zoals splitStreamTitle in de app. */
    private static String[] split(String raw, String name) {
        String t = raw == null ? "" : raw.trim();
        if (t.isEmpty() || t.equals(name) || t.matches("(?i)^https?://.*")) return new String[] { "", "" };
        Matcher m = Pattern.compile("^(.+?)\\s+[-\u2013\u2014]\\s+(.+)$").matcher(t);
        if (!m.find()) return new String[] { t, "" };
        String left = m.group(1).trim(), right = m.group(2).trim();
        return swapped(left, right, name) ? new String[] { left, right } : new String[] { right, left };
    }

    /* ---------- Volgorde artiest/titel (bijgehouden door de app, zie order.ts) ---------- */

    private static volatile JSONObject orderPairs = new JSONObject();
    private static volatile java.util.Set<String> swapStations = new java.util.HashSet<>();

    /** Zelfde als norm() in order.ts. */
    static String norm(String s) {
        return java.text.Normalizer.normalize(s.toLowerCase(), java.text.Normalizer.Form.NFD)
            .replaceAll("[\\u0300-\\u036f]", "").replaceAll("[^a-z0-9]", "");
    }

    private static boolean swapped(String left, String right, String station) {
        String k = norm(left) + "|" + norm(right);
        if (orderPairs.has(k)) return orderPairs.optBoolean(k, false);
        return station != null && swapStations.contains(station);
    }

    static void setOrder(android.content.Context ctx, String json) {
        applyOrder(json);
        if (ctx != null) ctx.getApplicationContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
            .edit().putString("order", json).apply();
    }

    private static void applyOrder(String json) {
        try {
            JSONObject o = new JSONObject(json == null || json.isEmpty() ? "{}" : json);
            JSONObject pairs = o.optJSONObject("pairs");
            JSONArray st = o.optJSONArray("stations");
            java.util.Set<String> set = new java.util.HashSet<>();
            if (st != null) for (int i = 0; i < st.length(); i++) set.add(st.optString(i));
            orderPairs = pairs == null ? new JSONObject() : pairs;
            swapStations = set;
        } catch (Exception ignored) {
            // kapotte gegevens: oude stand houden
        }
    }

    private static String compact(String s) {
        return s.toLowerCase().replaceAll("(?i)\\b(radio|fm)\\b", "").replaceAll("[^a-z0-9]", "");
    }

    /** Zendernaam, programma of reclame in plaats van een nummer (zoals isStationText in de app). */
    private static boolean isStationText(String[] now, String name, String icyName) {
        if ((now[1] + now[0]).matches("(?is)^(commercial|advert|reclame|werbung|jingle|nieuws|news|nachrichten).*")) return true;
        String[] names = { compact(name == null ? "" : name), compact(icyName == null ? "" : icyName) };
        for (String part : new String[] { compact(now[1]), compact(now[0]) }) {
            if (part.length() < 3) continue;
            for (String n : names) {
                if (n.length() >= 3 && (part.contains(n) || n.contains(part))) return true;
            }
        }
        return false;
    }
}
