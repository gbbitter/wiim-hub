package nl.gijsbitter.wiimhub;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.PowerManager;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;

/**
 * BitterFM-mix op de telefoon (bluetooth/auto), ook met het scherm uit. Volledig los van de radiospeler
 * (PlaybackService): Spotify speelt de nummers, dit stuk kijkt mee via de Web API en speelt tussen twee
 * nummers op de klok een jingle of het NOS-nieuws met een eigen, tijdelijke speler. Daarna gaat de mix verder.
 * Stopt vanzelf zodra Spotify iets anders speelt of op een ander apparaat (bv. de WiiM).
 */
final class MixEngine {
    private static final String NEWS_URL = "https://icecast.omroep.nl/radio1-bb-mp3";
    private static final String PREFS = "bitterfm.mix";

    private static MixEngine engine;

    /** deviceId: het Spotify-apparaat (telefoon of WiiM). wiimHost: alleen bij de WiiM, dan speelt die de jingles. */
    static synchronized void start(Context c, List<String> uris, List<String[]> jingles, boolean news, String deviceId, String wiimHost) {
        stop();
        engine = new MixEngine(c.getApplicationContext(), uris, jingles, news, deviceId, wiimHost);
        // Bewaren: stopt Android de app (of na een update), dan pakt restore() het weer op.
        try {
            JSONArray u = new JSONArray();
            for (String x : uris) u.put(x);
            JSONArray j = new JSONArray();
            for (String[] x : jingles) j.put(new JSONArray().put(x[0]).put(x[1]));
            JSONObject st = new JSONObject().put("uris", u).put("jingles", j).put("news", news)
                .put("deviceId", deviceId == null ? "" : deviceId).put("wiimHost", wiimHost == null ? "" : wiimHost)
                .put("at", System.currentTimeMillis());
            c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("state", st.toString()).apply();
        } catch (Exception ignored) {}
        WiimRemoteService.refresh();
        WiimLog.add("BitterFM-mix gestart (" + (wiimHost == null || wiimHost.isEmpty() ? "telefoon" : "WiiM") + ", " + uris.size() + " nummers)");
    }

    static synchronized void stop() {
        if (engine != null) engine.quit();
        engine = null;
        WiimRemoteService.refresh();
    }

    /** Liep er een mix toen de app werd gestopt? Dan weer meekijken (stopt vanzelf als hij niet meer speelt). */
    static synchronized void restore(Context c) {
        if (engine != null) return;
        try {
            String raw = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("state", null);
            if (raw == null) return;
            JSONObject st = new JSONObject(raw);
            if (System.currentTimeMillis() - st.optLong("at") > 12 * 3600_000L) return;
            List<String> uris = new ArrayList<>();
            JSONArray u = st.getJSONArray("uris");
            for (int i = 0; i < u.length(); i++) uris.add(u.getString(i));
            List<String[]> jingles = new ArrayList<>();
            JSONArray j = st.getJSONArray("jingles");
            for (int i = 0; i < j.length(); i++) jingles.add(new String[] { j.getJSONArray(i).getString(0), j.getJSONArray(i).getString(1) });
            engine = new MixEngine(c.getApplicationContext(), uris, jingles, st.optBoolean("news"), st.optString("deviceId"), st.optString("wiimHost"));
            WiimLog.add("BitterFM-mix: weer opgepakt na herstart van de app");
        } catch (Exception ignored) {}
    }

    /** Wekker afgegaan: kort wakker blijven en meteen kijken. */
    static synchronized void alarm(Context c) {
        if (engine == null) { restore(c); return; }
        engine.wake.acquire(60_000L);
        engine.h.removeCallbacks(engine.pollTask);
        engine.h.post(engine.pollTask);
    }

    /** Mag de app precies op tijd wekken? (Android 12+: instelling 'Wekkers en herinneringen'.) */
    static boolean canExact(Context c) {
        android.app.AlarmManager am = (android.app.AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        return am != null && (android.os.Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms());
    }

    private android.app.PendingIntent alarmIntent() {
        return android.app.PendingIntent.getBroadcast(ctx, 0, new android.content.Intent(ctx, MixAlarm.class),
            android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
    }

    /** Over 'ms' wekken; true als dat precies kan (dan hoeft de telefoon niet wakker te blijven). */
    private boolean wakeIn(long ms) {
        try {
            if (!canExact(ctx)) return false;
            android.app.AlarmManager am = (android.app.AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            am.setExactAndAllowWhileIdle(android.app.AlarmManager.ELAPSED_REALTIME_WAKEUP,
                android.os.SystemClock.elapsedRealtime() + ms, alarmIntent());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static synchronized boolean running() {
        return engine != null;
    }

    /** Speelt de mix op de telefoon (niet op de WiiM)? Dan toont Spotify zelf al de speler. */
    static synchronized boolean onPhone() {
        return engine != null && engine.wiimHost == null;
    }

    /** Speelt de mix via de WiiM? Ook dan toont Spotify (Connect) al een speler op de telefoon. */
    static synchronized boolean onWiim() {
        return engine != null && engine.wiimHost != null;
    }

    /** Nummers die de telefoon-mix speelde (uri, tijdstip), zodat de app ze niet snel herhaalt. Leegt de lijst. */
    static synchronized String takePlayed(Context c) {
        SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String s = p.getString("played", "[]");
        p.edit().remove("played").apply();
        return s;
    }

    private final Context ctx;
    private final List<String> uris;
    private final List<String[]> jingles; // {url, ms}
    private final boolean news;
    private final String deviceId;
    private final String wiimHost;
    private final HandlerThread thread = new HandlerThread("BitterMix");
    private final Handler h;
    private final PowerManager.WakeLock wake;
    private volatile boolean alive = true;
    private long graceUntil;
    private long idleSince = 0;
    private String lastUri = null;
    private String plannedFor = null;
    /** Eén vaste taak, zodat wekker en timer nooit samen een tweede kijkronde starten. */
    private final Runnable pollTask = this::poll;
    private ExoPlayer player;

    private MixEngine(Context ctx, List<String> uris, List<String[]> jingles, boolean news, String deviceId, String wiimHost) {
        this.ctx = ctx;
        this.deviceId = deviceId == null ? "" : deviceId;
        this.wiimHost = wiimHost == null || wiimHost.isEmpty() ? null : wiimHost;
        this.uris = new ArrayList<>(uris);
        this.jingles = jingles;
        this.news = news;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BitterFM:mix");
        wake.setReferenceCounted(false);
        thread.start();
        h = new Handler(thread.getLooper());
        graceUntil = System.currentTimeMillis() + 20_000;
        h.postDelayed(pollTask, 4000);
    }

    private void quit() {
        alive = false;
        try {
            ((android.app.AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE)).cancel(alarmIntent());
        } catch (Exception ignored) {}
        h.post(() -> {
            releasePlayer();
            if (wake.isHeld()) wake.release();
            thread.quitSafely();
        });
    }

    private void end() {
        WiimLog.add("BitterFM-mix: gestopt (iets anders gekozen of lang stil)");
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("state").apply();
        synchronized (MixEngine.class) {
            if (engine == this) engine = null;
        }
        quit();
    }

    private SharedPreferences prefs() {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /* ---------- Meekijken ---------- */

    private void poll() {
        if (!alive) return;
        h.removeCallbacks(pollTask);
        long next = 10_000;
        try {
            String[] r = SpotifyNative.api(ctx, "GET", "/me/player", null);
            JSONObject s = "200".equals(r[0]) && !r[1].isEmpty() ? new JSONObject(r[1]) : null;
            JSONObject dev = s == null ? null : s.optJSONObject("device");
            JSONObject item = s == null ? null : s.optJSONObject("item");
            long now = System.currentTimeMillis();
            boolean inGrace = now < graceUntil;
            if (dev == null || item == null) {
                if (!inGrace && idle(now)) return;
            } else if (!ours(dev)) {
                // De mix speelt nu ergens anders (WiiM, computer): dan is dit niet meer nodig.
                if (!inGrace) { end(); return; }
            } else {
                String uri = item.optString("uri");
                int idx = uris.indexOf(uri);
                if (idx < 0) {
                    // Iets anders gekozen in Spotify: de mix is klaar.
                    if (!inGrace) { end(); return; }
                } else if (!s.optBoolean("is_playing")) {
                    if (idle(now)) return;
                } else {
                    idleSince = 0;
                    // Telefoon wakker houden alleen als hij niet zelf al speelt (WiiM-stand); op de telefoon
                    // houdt Spotify hem al wakker.
                    if (wiimHost != null) wake.acquire(60_000L);
                    if (!uri.equals(lastUri)) { lastUri = uri; markPlayed(uri); }
                    long left = item.optLong("duration_ms") - s.optLong("progress_ms");
                    if (left > 16_000) {
                        // Zuinig: niet elke 15 s vragen, maar hooguit eens per minuut en net voor het einde (Gijs 27 nov).
                        next = Math.min(60_000, left - 14_000);
                        // WiiM-stand met wekker: pas vlak voor het einde weer kijken, telefoon mag tussendoor slapen.
                        // Hooguit 3 min, zodat een overgeslagen nummer niet ongemerkt blijft.
                        long sleep = Math.min(180_000, left - 14_000);
                        if (wiimHost != null && wakeIn(sleep)) {
                            next = sleep;
                            if (wake.isHeld()) wake.release();
                        }
                    } else if (!uri.equals(plannedFor)) {
                        plannedFor = uri;
                        long endsAt = now + left;
                        String[] brk = news ? newsBreak(endsAt) : null;
                        if (brk == null) brk = jingleBreak(endsAt);
                        boolean last = idx == uris.size() - 1;
                        WiimLog.add("BitterFM-mix: nummer eindigt over " + left / 1000 + " s, " + (brk == null ? "geen jingle" : "news".equals(brk[2]) ? "nieuws" : "jingle") + (last ? ", lijst op" : ""));
                        if (brk != null || last) {
                            final String[] b = brk;
                            if (b != null) {
                                // Alles nu al klaarzetten, zodat er op het moment zelf niets meer opgevraagd hoeft te worden
                                // (Gijs 28 nov: te veel stilte). Pas vlak voor het echte einde wisselen: niets afkappen.
                                List<String> rest = new ArrayList<>(uris.subList(idx + 1, uris.size()));
                                if (rest.isEmpty()) rest = again();
                                final List<String> r2 = rest;
                                final String devId = dev.optString("id");
                                if (wiimHost != null) {
                                    h.postDelayed(() -> { if (alive) wiimBreak(b, r2, devId); }, Math.max(0, left - 700));
                                } else {
                                    preparePlayer(b);
                                    h.postDelayed(() -> { if (alive) playBreak(b, r2, devId); }, Math.max(0, left - 350));
                                }
                            } else {
                                h.postDelayed(() -> transition(uri, null), Math.max(0, left - 800));
                            }
                            next = left + 30_000;
                        } else {
                            next = left + 3000;
                        }
                    } else {
                        next = left + 3000;
                    }
                }
            }
        } catch (Exception e) {
            // Geen netwerk of niet meer ingelogd: even wachten, na een half uur opgeven.
            if (idle(System.currentTimeMillis())) return;
            next = 15_000;
        }
        if (alive) {
            h.removeCallbacks(pollTask);
            h.postDelayed(pollTask, Math.max(1000, next));
        }
    }

    /** Speelt Spotify op het apparaat van deze mix? */
    private boolean ours(JSONObject dev) {
        if (!deviceId.isEmpty()) return deviceId.equals(dev.optString("id"));
        return wiimHost == null && "smartphone".equalsIgnoreCase(dev.optString("type"));
    }

    /** Lang niets aan het spelen: dan stoppen. */
    private boolean idle(long now) {
        if (idleSince == 0) idleSince = now;
        if (now - idleSince > 30 * 60_000L) { end(); return true; }
        // Na een minuut stilte rustiger kijken (zuinig); weer spelen wordt dan binnen 30 s opgemerkt.
        if (now - idleSince > 60_000L) {
            h.removeCallbacks(pollTask);
            h.postDelayed(pollTask, 30_000);
            if (wake.isHeld()) wake.release();
            return true;
        }
        if (wake.isHeld()) wake.release();
        return false;
    }

    private void markPlayed(String uri) {
        try {
            JSONArray a = new JSONArray(prefs().getString("played", "[]"));
            a.put(new JSONArray().put(uri).put(System.currentTimeMillis()));
            while (a.length() > 300) a.remove(0);
            prefs().edit().putString("played", a.toString()).apply();
        } catch (Exception ignored) {}
    }

    /* ---------- Klok: jingle elk half uur, nieuws na het hele uur (zoals in de app, mix.ts) ---------- */

    private static String hourKey(long t) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        return c.get(Calendar.DAY_OF_YEAR) + " " + c.get(Calendar.HOUR_OF_DAY);
    }

    private static String slotKey(long t) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        return hourKey(t) + " " + (c.get(Calendar.MINUTE) >= 30 ? 30 : 0);
    }

    private static long inHour(long t) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        return (c.get(Calendar.MINUTE) * 60L + c.get(Calendar.SECOND)) * 1000L;
    }

    private String[] newsBreak(long endsAt) {
        long in = inHour(endsAt);
        if (in > 3 * 60_000 || hourKey(endsAt).equals(prefs().getString("news", ""))) return null;
        return new String[] { NEWS_URL, String.valueOf(4 * 60_000 + 30_000 - in), "news" };
    }

    private String[] jingleBreak(long endsAt) {
        if (jingles.isEmpty()) return null;
        // Ook een nummer dat net voor :00/:30 afloopt (2 min) telt al (Gijs: 'om 16 uur geen jingle').
        long t = endsAt + 120_000;
        long in = inHour(t);
        boolean half = in >= 30 * 60_000;
        if (in % (30 * 60_000) > 17 * 60_000 || (news && !half)) return null;
        if (slotKey(t).equals(prefs().getString("slot", ""))) return null;
        // Om de beurt (Gijs 29 nov: 'wisselen niet echt af'): de jingle die het langst niet klonk.
        java.util.List<String> recent = java.util.Arrays.asList(prefs().getString("jingleRecent", "").split("\n"));
        String[] j = jingles.get(0);
        int best = -1;
        for (String[] c : jingles) {
            int at = recent.indexOf(c[0]);
            int age = at < 0 ? Integer.MAX_VALUE : at; // hoe verder achteraan, hoe langer geleden; nooit gespeeld = eerst
            if (age > best || (age == best && Math.random() < 0.5)) { best = age; j = c; }
        }
        // Alle jingles even vaak (Gijs 2 dec): gewoon om de beurt.
        return new String[] { j[0], j[1], "" };
    }

    private void breakDone(String[] b) {
        long now = System.currentTimeMillis();
        SharedPreferences.Editor e = prefs().edit().putString("slot", slotKey(now + 60_000));
        if (!"news".equals(b[2])) {
            // Nieuwste vooraan, de oudste achteraan: zo weet jingleBreak welke het langst geleden was.
            StringBuilder r = new StringBuilder(b[0]);
            for (String u : prefs().getString("jingleRecent", "").split("\n"))
                if (!u.isEmpty() && !u.equals(b[0])) r.append('\n').append(u);
            e.putString("jingleRecent", r.toString());
        }
        if ("news".equals(b[2])) e.putString("news", hourKey(now - 5 * 60_000));
        e.apply();
    }

    /* ---------- Overgang ---------- */

    private void transition(String uri, String[] brk) {
        if (!alive) return;
        try {
            String[] r = SpotifyNative.api(ctx, "GET", "/me/player", null);
            if (!"200".equals(r[0]) || r[1].isEmpty()) return;
            JSONObject s = new JSONObject(r[1]);
            JSONObject dev = s.optJSONObject("device");
            JSONObject item = s.optJSONObject("item");
            if (dev == null || item == null || !ours(dev)) return;
            String cur = item.optString("uri");
            boolean same = cur.equals(uri);
            // Te laat (het volgende nummer loopt al even) of iets anders gekozen: overslaan.
            if (!same && s.optLong("progress_ms") > 4000) return;
            int idx = uris.indexOf(cur);
            if (idx < 0) return;
            List<String> rest = new ArrayList<>(uris.subList(same ? idx + 1 : idx, uris.size()));
            if (rest.isEmpty()) rest = again();
            String devId = dev.optString("id");
            if (brk != null) {
                if (wiimHost != null) {
                    wiimBreak(brk, rest, devId);
                } else {
                    SpotifyNative.api(ctx, "PUT", "/me/player/pause?device_id=" + Uri.encode(devId), null);
                    playBreak(brk, rest, devId);
                }
            } else {
                resume(rest, devId);
            }
        } catch (Exception ignored) {
            /* niet gelukt: de mix speelt gewoon door zonder jingle */
        }
    }

    /** Lijst op: opnieuw door elkaar, het langst geleden gespeelde eerst. */
    private List<String> again() {
        List<String> l = new ArrayList<>(uris);
        int keep = Math.min(l.size() / 2, 40);
        List<String> recent = new ArrayList<>(l.subList(l.size() - keep, l.size()));
        l.removeAll(recent);
        Collections.shuffle(l);
        Collections.shuffle(recent);
        l.addAll(recent);
        uris.clear();
        uris.addAll(l);
        return l;
    }

    private boolean resume(List<String> rest, String devId) {
        String body;
        try {
            JSONArray a = new JSONArray();
            for (String u : rest) a.put(u);
            body = new JSONObject().put("uris", a).toString();
        } catch (Exception e) {
            return false;
        }
        String path = "/me/player/play?device_id=" + Uri.encode(devId);
        boolean ok = false;
        String why = "";
        // Spotify zegt soms 'ok' terwijl de WiiM toch niets doet (Gijs 27 nov 17:30): daarom nakijken en zo nodig opnieuw.
        for (int i = 0; i < 4 && !ok && alive; i++) {
            try {
                String[] r = SpotifyNative.api(ctx, "PUT", path, body);
                why = "code " + r[0];
                if (Integer.parseInt(r[0]) < 300) {
                    WiimRemoteService.lastCommandAt = System.currentTimeMillis();
                    Thread.sleep(5000);
                    String[] p = SpotifyNative.api(ctx, "GET", "/me/player", null);
                    JSONObject st = "200".equals(p[0]) && !p[1].isEmpty() ? new JSONObject(p[1]) : null;
                    JSONObject dev = st == null ? null : st.optJSONObject("device");
                    ok = st != null && st.optBoolean("is_playing") && dev != null && devId.equals(dev.optString("id"));
                    if (!ok) why = "speelt niet na 5 s";
                }
            } catch (Exception e) {
                why = String.valueOf(e.getMessage());
            }
            if (!ok) try { Thread.sleep(2000); } catch (InterruptedException ignored) {}
        }
        WiimLog.add("BitterFM-mix: Spotify verder " + (ok ? "gelukt" : "MISLUKT (" + why + ")"));
        // De WiiM-dienst niet laten denken dat de radio stilviel (die zet anders na 15 s een zender aan).
        WiimRemoteService.lastCommandAt = System.currentTimeMillis();
        graceUntil = System.currentTimeMillis() + 10_000;
        plannedFor = null;
        return ok;
    }

    /* ---------- Jingle/nieuws op de WiiM (zoals de app dat deed, maar nu ook met het scherm uit) ---------- */

    private String wiim(String command) throws Exception {
        String h = WiimRemoteService.host != null ? WiimRemoteService.host : wiimHost;
        return WiimHttpPlugin.lanFetch("https://" + h + "/httpapi.asp?command=" + command, 3000);
    }

    private void wiimBreak(String[] brk, List<String> rest, String devId) {
        boolean isNews = "news".equals(brk[2]);
        long ms = Long.parseLong(brk[1]);
        try {
            wiim("setPlayerCmd:play:" + brk[0].replace("&", "%26").replace("#", "%23").replace(" ", "%20"));
        } catch (Exception e) {
            resume(rest, devId);
            return;
        }
        long t0 = System.currentTimeMillis();
        long started = 0;
        boolean radio = true;
        while (alive) {
            try { Thread.sleep(300); } catch (InterruptedException e) { return; }
            long now = System.currentTimeMillis();
            String st = "";
            long pos = 0;
            radio = true;
            try {
                JSONObject p = new JSONObject(wiim("getPlayerStatus"));
                st = p.optString("status");
                pos = p.optLong("curpos");
                // 31 = Spotify Connect: dan is de jingle (nog) niet begonnen of heeft iemand Spotify weer aangezet.
                radio = !"31".equals(p.optString("mode"));
            } catch (Exception ignored) {}
            if (started == 0 && "play".equals(st) && radio) started = now;
            if (started == 0 && now - t0 > 12_000) break;
            if (started != 0 && isNews && now - started >= ms) break;
            // Jingle helemaal laten uitklinken (Gijs 3 dec: slot werd afgekapt), pas dan Spotify.
            if (started != 0 && !isNews && ("stop".equals(st) || pos >= ms - 300 || now - started > ms + 1000)) break;
            if (now - t0 > ms + 20_000) break;
        }
        if (!alive) return;
        WiimLog.add("BitterFM-mix: jingle/nieuws op WiiM " + (started == 0 ? "NIET gestart" : "klaar") + ", verder met Spotify");
        breakDone(brk);
        // Tijdens het nieuws zelf iets anders gekozen? Dan niet terugschakelen.
        if (isNews && !radio) return;
        if (!resume(rest, devId)) {
            // Lukt het niet, dan stil op pauze (en niet een radiozender die vanzelf aangaat).
            try { wiim("setPlayerCmd:pause"); } catch (Exception ignored) {}
        }
    }

    private void playBreak(String[] brk, List<String> rest, String devId) {
        final boolean isNews = "news".equals(brk[2]);
        final long ms = Long.parseLong(brk[1]);
        final long t0 = System.currentTimeMillis();
        final long[] started = { 0 };
        final boolean[] done = { false };
        if (player == null || !brk[0].equals(preparedUrl)) preparePlayer(brk);
        Runnable finish = new Runnable() {
            @Override public void run() {
                if (done[0]) return;
                done[0] = true;
                breakDone(brk);
                releasePlayer();
                if (alive) resume(rest, devId);
            }
        };
        Runnable abort = () -> {
            // Zelf iets anders aangezet tijdens de jingle/het nieuws: niet terugschakelen.
            if (done[0]) return;
            done[0] = true;
            breakDone(brk);
            releasePlayer();
        };
        player.addListener(new Player.Listener() {
            @Override public void onIsPlayingChanged(boolean playing) {
                if (playing && started[0] == 0) started[0] = System.currentTimeMillis();
            }
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED) finish.run();
            }
            @Override public void onPlayWhenReadyChanged(boolean pwr, int reason) {
                if (!pwr && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS) abort.run();
            }
            @Override public void onPlayerError(PlaybackException e) { finish.run(); }
        });
        Runnable watch = new Runnable() {
            @Override public void run() {
                if (done[0] || player == null) return;
                long now = System.currentTimeMillis();
                if (started[0] == 0 && now - t0 > 12_000) { finish.run(); return; }
                if (started[0] != 0 && isNews && now - started[0] >= ms) { finish.run(); return; }
                // Geen vroege stop meer (Gijs 3 dec: slot werd afgekapt): STATE_ENDED rondt af.
                if (now - t0 > ms + 20_000) { finish.run(); return; }
                h.postDelayed(this, 250);
            }
        };
        // Spotify pas nu stilzetten: de jingle staat al geladen klaar en begint meteen.
        try { SpotifyNative.api(ctx, "PUT", "/me/player/pause?device_id=" + Uri.encode(devId), null); } catch (Exception ignored) {}
        player.play();
        h.postDelayed(watch, 250);
    }

    private String preparedUrl = null;

    /** Jingle of nieuws alvast laden (nog niet afspelen), zodat hij op het moment zelf direct klinkt. */
    private void preparePlayer(String[] brk) {
        releasePlayer();
        boolean isNews = "news".equals(brk[2]);
        player = new ExoPlayer.Builder(ctx).setLooper(thread.getLooper()).build();
        player.setAudioAttributes(new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA).setContentType(isNews ? C.AUDIO_CONTENT_TYPE_SPEECH : C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        player.setMediaItem(MediaItem.fromUri(brk[0]));
        player.prepare();
        preparedUrl = brk[0];
    }

    private void releasePlayer() {
        preparedUrl = null;
        if (player != null) {
            try { player.release(); } catch (Exception ignored) {}
            player = null;
        }
    }
}
