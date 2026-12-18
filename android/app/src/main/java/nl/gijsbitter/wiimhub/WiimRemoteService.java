package nl.gijsbitter.wiimhub;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.PowerManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.DeviceInfo;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.SimpleBasePlayer;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.CommandButton;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaNotification;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Afstandsbediening voor de WiiM in de Android-melding en op het vergrendelscherm.
 *
 * Een 'remote' speler: hij speelt zelf niets af, maar leest elke paar seconden de
 * status van de WiiM uit en stuurt play/pauze, vorige/volgende en volume door.
 * De volumeknoppen regelen zo ook met het scherm uit het volume van de WiiM.
 * Blijft altijd draaien (ook als de app is weggeveegd of de WiiM stil staat), zodat de
 * speler er meteen is als thuis iets gaat spelen, ook zonder de app eerst te openen.
 * Speelt er niets (of speelt de telefoon zelf), dan geen speler maar alleen een stille,
 * ingeklapte melding 'BitterFM op de achtergrond' (Android eist een melding om te blijven draaien).
 */
@OptIn(markerClass = UnstableApi.class)
public class WiimRemoteService extends MediaSessionService {

    /** Krijgt een seintje als het volume via melding of knoppen verandert. */
    interface VolumeListener {
        void onVolume(int volume);
    }

    static volatile String host;
    static volatile VolumeListener volumeListener;
    private static WiimRemoteService running;

    /** Start de dienst (of werkt hem bij) vanuit de app. Aanroepen op de hoofdthread. */
    static void start(Context ctx, String newHost, int volume) {
        if (newHost != null && !newHost.equals(host)) {
            ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("host", newHost).apply();
        }
        host = newHost;
        if (running != null) {
            running.player.knownVolume(volume);
            running.player.pollSoon(0);
            return;
        }
        ctx.startService(new Intent(ctx, WiimRemoteService.class));
    }

    private static final String PREFS = "wiim";
    /** Eigen meldingnummer: de telefoonspeler gebruikt het standaardnummer van Media3. */
    private static final int NOTIFICATION_ID = 2002;

    /** WiiM-adres van de vorige keer, ook na een herstart. */
    @Nullable
    private static String savedHost(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("host", null);
    }

    /** App komt op de voorgrond: dienst (weer) starten met het bekende adres, ook als de WiiM stil staat. */
    static void ensure(Context ctx) {
        if (running != null) {
            running.player.pollSoon(0);
            return;
        }
        if (host == null) host = savedHost(ctx);
        if (host == null) return;
        try {
            ctx.startService(new Intent(ctx, WiimRemoteService.class));
        } catch (Exception ignored) {
            // niet toegestaan vanaf de achtergrond: volgende keer
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, WiimRemoteService.class));
    }

    /** Speelt de WiiM nu radio? Dan haalt NowPlaying zelf het nummer op. */
    static volatile boolean radioPlaying = false;
    /** Laatste bedieningscommando aan de WiiM (ms). */
    static volatile long lastCommandAt = 0;
    private static final long[] recoveries = new long[3];
    private static int recoveryN = 0;
    /** Sinds wanneer de WiiM radio speelt (ms), zie NowPlaying. */
    static volatile long radioSince = 0;
    /** Stream-adres dat de WiiM zelf meldt (bij een stream via BitterFM staat dat in de titel), anders null. */
    static volatile String playingUrl = null;
    /**
     * Hoeveel de WiiM achterloopt op 'live' (ms), gemeten: klok sinds de start min de
     * afgespeelde tijd (curpos). Loopt op bij haperingen of hervatten na pauze. 0 als de WiiM
     * voor radio geen oplopende positie meldt.
     */
    static volatile long driftMs = 0;
    private static long driftWall = 0, driftPos = -1;
    /** Opgetelde achterstand zonder afronding of ondergrens: meetruis valt zo tegen elkaar weg. */
    private static long driftRaw = 0;
    private static long lastWall = 0, lastPos = -1;
    /** Laatst gemelde positie (curpos) van de WiiM, ms. */
    static volatile long posNowMs = 0;

    /** Telt curpos van deze stream gewoon in milliseconden mee? Anders niet gebruiken. */
    private static boolean curposOk = true;
    private static int oddSteps = 0;

    /** NowPlaying heeft een nieuw nummer: meteen in de melding zetten. */
    static void refreshSoon() {
        new Handler(Looper.getMainLooper()).post(() -> {
            if (running != null) running.player.pollSoon(0);
        });
    }

    /** Speelt er thuis iets (en niet op de telefoon)? Alleen dan regelen de volumeknoppen de WiiM. */
    static boolean isRunning() {
        WiimRemoteService r = running;
        return r != null && host != null && r.player.active();
    }

    /** Volumeknop in de app: 2 stappen per druk. */
    static boolean adjust(int dir) {
        if (running == null) return false;
        running.player.changeVolume(running.player.volume + dir * 2, true);
        return true;
    }

    private MediaSession session;
    private WiimPlayer player;

    @Override
    public void onCreate() {
        super.onCreate();
        if (host == null) host = savedHost(this);
        NowPlaying.restore(this);
        MixEngine.restore(this);
        // Doorgifte via de telefoon (Relay): bekende streams terugzetten, server starten.
        try {
            for (java.util.Map.Entry<String, ?> e : getSharedPreferences("relay", MODE_PRIVATE).getAll().entrySet()) {
                if (e.getValue() instanceof String) Relay.remember(e.getKey(), (String) e.getValue());
            }
        } catch (Exception ignored) { }
        Relay.onTitle = NowPlaying::onShadowTitle;
        Relay.driftMs = () -> driftMs;
        Relay.start();
        setMediaNotificationProvider(new KeepProvider(
            new DefaultMediaNotificationProvider.Builder(this).setNotificationId(NOTIFICATION_ID).build()));
        setShowNotificationForIdlePlayer(SHOW_NOTIFICATION_FOR_IDLE_PLAYER_NEVER);
        player = new WiimPlayer(Looper.getMainLooper());
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        sessionActivity = pi;
        running = this;
        quiet(); // sessie (en speler in de melding) pas als er thuis iets speelt, zie syncSession
        player.pollSoon(0);
        // Scherm aan of (weer) op wifi: meteen kijken, want met het scherm uit of buiten de deur meten we rustiger.
        registerReceiver(screenOn, new IntentFilter(Intent.ACTION_SCREEN_ON));
        try {
            getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(netWatch);
        } catch (Exception ignored) {
            // zonder melding van netwerkwissels gewoon het vaste ritme
        }
    }

    private final BroadcastReceiver screenOn = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            if (player != null) player.pollSoon(0);
        }
    };

    private final ConnectivityManager.NetworkCallback netWatch = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
            boolean lan = lan(caps);
            if (lan && !wasLan && player != null) player.pollSoon(0);
            wasLan = lan;
        }
    };
    private volatile boolean wasLan = true;

    private static boolean lan(@Nullable NetworkCapabilities caps) {
        return caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
    }

    /** Op wifi (of kabel/VPN)? Alleen dan kan de WiiM bereikbaar zijn; anders hoeft de telefoon niet te zoeken. */
    static boolean onLan() {
        WiimRemoteService s = running;
        if (s == null) return true;
        try {
            ConnectivityManager cm = s.getSystemService(ConnectivityManager.class);
            return lan(cm.getNetworkCapabilities(cm.getActiveNetwork()));
        } catch (Exception e) {
            return true;
        }
    }

    /** Stream onthouden onder zijn doorgifte-id, zodat de WiiM hem na een herstart van de app nog kan ophalen. */
    static void rememberRelay(String url) {
        WiimRemoteService s = running;
        if (s == null || url == null || !url.startsWith("http")) return;
        String id = Integer.toHexString(url.hashCode());
        Relay.remember(id, url);
        try {
            s.getSharedPreferences("relay", MODE_PRIVATE).edit().putString(id, url).apply();
        } catch (Exception ignored) { }
    }

    private android.os.PowerManager.WakeLock relayWake;
    private android.net.wifi.WifiManager.WifiLock relayWifi;
    private int weakWifi = 0;

    /**
     * Elke meting: adres van de telefoon op het wifi bijhouden, telefoon wakker en wifi aan houden zolang
     * de WiiM via ons speelt, en bij zwak wifi (je loopt weg) de WiiM zelf terugzetten op de echte stream.
     */
    static void relayHousekeeping(String h, boolean wiimPlaying) {
        WiimRemoteService s = running;
        if (s == null) return;
        try {
            ConnectivityManager cm = s.getSystemService(ConnectivityManager.class);
            Network n = cm.getActiveNetwork();
            String ip = null;
            if (n != null && lan(cm.getNetworkCapabilities(n))) {
                android.net.LinkProperties lp = cm.getLinkProperties(n);
                if (lp != null) {
                    for (android.net.LinkAddress la : lp.getLinkAddresses()) {
                        if (la.getAddress() instanceof java.net.Inet4Address && !la.getAddress().isLoopbackAddress()) {
                            ip = la.getAddress().getHostAddress();
                            break;
                        }
                    }
                }
            }
            Relay.ip = ip;
            Relay.start();
            boolean on = Relay.active();
            // Telefoon alleen wakker houden zolang de WiiM echt speelt; gepauzeerd kan de doorgifte uren blijven hangen.
            boolean hold = on && wiimPlaying;
            synchronized (s) {
                if (hold && s.relayWake == null) {
                    s.relayWake = s.getSystemService(PowerManager.class)
                        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BitterFM:relay");
                    s.relayWake.acquire(6 * 3600_000L);
                    android.net.wifi.WifiManager wm = s.getApplicationContext().getSystemService(android.net.wifi.WifiManager.class);
                    s.relayWifi = wm.createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF, "BitterFM:relay");
                    s.relayWifi.acquire();
                } else if (!hold && s.relayWake != null) {
                    try { s.relayWake.release(); } catch (Exception ignored) { }
                    try { if (s.relayWifi != null) s.relayWifi.release(); } catch (Exception ignored) { }
                    s.relayWake = null;
                    s.relayWifi = null;
                }
            }
            if (!on || h == null) {
                s.weakWifi = 0;
                return;
            }
            @SuppressWarnings("deprecation")
            int rssi = s.getApplicationContext().getSystemService(android.net.wifi.WifiManager.class).getConnectionInfo().getRssi();
            s.weakWifi = rssi < -78 && rssi > -127 ? s.weakWifi + 1 : 0;
            if (s.weakWifi >= 2) {
                // Telefoon gaat (waarschijnlijk) weg: WiiM nu zelf de stream laten halen, voordat de doorgifte breekt.
                String orig = Relay.activeUrl();
                Relay.offUntil = System.currentTimeMillis() + 30 * 60_000L;
                s.weakWifi = 0;
                if (orig != null) {
                    WiimHttpPlugin.lanGet("https://" + h + "/httpapi.asp?command=setPlayerCmd:play:"
                        + orig.replace("&", "%26").replace("#", "%23").replace(" ", "%20"), 3000);
                }
            }
        } catch (Exception ignored) {
            // volgende meting
        }
    }

    static boolean screenIsOn() {
        WiimRemoteService s = running;
        if (s == null) return true;
        try {
            return s.getSystemService(PowerManager.class).isInteractive();
        } catch (Exception e) {
            return true;
        }
    }

    private PendingIntent sessionActivity;

    /**
     * Sessie alleen zolang er thuis iets speelt. Bluetooth (de auto) volgt maar één sessie per app;
     * een lege WiiM-sessie ernaast zorgde dat de auto geen titel/artiest van de telefoonspeler kreeg.
     */
    /** Mix gestart/gestopt: speler meteen tonen of weghalen, niet pas bij de volgende uitleesronde. */
    static void refresh() {
        new Handler(Looper.getMainLooper()).post(() -> {
            WiimRemoteService r = running;
            if (r == null || r.player == null) return;
            r.player.pollSoon(0);
        });
    }

    void syncSession() {
        boolean want = player.active();
        if (want && session == null) {
            session = new MediaSession.Builder(this, player).setId("wiim").setSessionActivity(sessionActivity).build();
            // Zonder verbonden controller meldt Media3 de sessie niet vanzelf aan: dan geen melding.
            addSession(session);
        } else if (!want && session != null) {
            MediaSession s = session;
            session = null;
            quiet();
            removeSession(s);
            s.release();
        }
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    /**
     * Altijd op de voorgrond houden zolang de melding er is, ook bij pauze of als de WiiM stil staat.
     * Media3 zou de dienst anders na een pauze naar de achtergrond zetten; Android stopt hem dan
     * en de melding verdwijnt tot de app weer opent.
     */
    @Override
    public void onUpdateNotification(MediaSession session, boolean startInForegroundRequired) {
        if (player != null && !player.active()) {
            quiet();
            return;
        }
        super.onUpdateNotification(session, true);
        // Stille melding weg zodra de speler hem als voorgrondmelding heeft vervangen.
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (player != null && player.active()) {
                android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
                if (nm != null) nm.cancel(QUIET_ID);
            }
        }, 1500);
    }

    private static final int QUIET_ID = 2003;
    private static final String QUIET_CHANNEL = "achtergrond";

    /** Op de voorgrond blijven met een stille, ingeklapte melding in plaats van de speler. */
    private void quiet() {
        android.app.NotificationManager nm = getSystemService(android.app.NotificationManager.class);
        if (nm == null) return;
        if (android.os.Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(QUIET_CHANNEL) == null) {
            android.app.NotificationChannel ch = new android.app.NotificationChannel(
                QUIET_CHANNEL, "Op de achtergrond", android.app.NotificationManager.IMPORTANCE_MIN);
            ch.setDescription("Houdt BitterFM klaar om de WiiM-speler te tonen. Mag je uitzetten.");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        android.app.Notification n = new androidx.core.app.NotificationCompat.Builder(this, QUIET_CHANNEL)
            .setSmallIcon(androidx.media3.session.R.drawable.media3_notification_small_icon)
            .setContentTitle("BitterFM")
            .setContentText("Klaar voor de WiiM")
            .setPriority(androidx.core.app.NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setContentIntent(PendingIntent.getActivity(
                this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .build();
        try {
            androidx.core.app.ServiceCompat.startForeground(this, QUIET_ID, n,
                android.os.Build.VERSION.SDK_INT >= 29 ? android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0);
            nm.cancel(NOTIFICATION_ID); // de speler zelf weg
        } catch (Exception ignored) {
            // vanaf de achtergrond niet toegestaan: de dienst draait door tot Android hem stopt
        }
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // App weggeveegd: blijven draaien, dan is de melding er als thuis iets gaat spelen.
    }

    /**
     * Standaardmelding, maar een later geladen hoes gaat via onUpdateNotification (en blijft dus op
     * de voorgrond) in plaats van via Media3's eigen pad, dat bij pauze de voorgrond loslaat.
     */
    private final class KeepProvider implements MediaNotification.Provider {
        private final MediaNotification.Provider inner;

        KeepProvider(MediaNotification.Provider inner) {
            this.inner = inner;
        }

        @Override
        public MediaNotification createNotification(MediaSession s, ImmutableList<CommandButton> buttons,
                MediaNotification.ActionFactory factory, Callback callback) {
            return inner.createNotification(s, buttons, factory,
                n -> new Handler(Looper.getMainLooper()).post(() -> {
                    if (running == WiimRemoteService.this) triggerNotificationUpdate();
                }));
        }

        @Override
        public boolean handleCustomCommand(MediaSession s, String action, Bundle extras) {
            return inner.handleCustomCommand(s, action, extras);
        }

        @Override
        public NotificationChannelInfo getNotificationChannelInfo() {
            return inner.getNotificationChannelInfo();
        }
    }

    @Override
    public void onDestroy() {
        try { unregisterReceiver(screenOn); } catch (Exception ignored) { }
        try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(netWatch); } catch (Exception ignored) { }
        if (running == this) running = null;
        radioPlaying = false;
        // Speler eerst en altijd stoppen: bleef hij door een fout hieronder doorlopen, dan las een oude speler
        // de WiiM naast de nieuwe uit (logboek Gijs 22 nov: 2-3 keer 'bereikbaar' tegelijk).
        try { if (player != null) player.release(); } catch (Exception ignored) { }
        if (session != null) {
            try { removeSession(session); } catch (Exception ignored) { }
            try { session.release(); } catch (Exception ignored) { }
            session = null;
        }
        super.onDestroy();
    }

    /** De WiiM als Media3-speler. Alle statusvelden worden op de hoofdthread gelezen en geschreven. */
    static final class WiimPlayer extends SimpleBasePlayer {

        private final Handler main = new Handler(Looper.getMainLooper());
        private final ExecutorService io = Executors.newSingleThreadExecutor();
        private final ExecutorService volIo = Executors.newSingleThreadExecutor();
        private final Runnable pollTask = this::poll;
        private boolean released = false;

        boolean online = false;
        boolean playing = false;
        boolean loading = false;
        String mode = "0";
        int volume = 30;
        boolean muted = false;
        String title = "", artist = "", album = "", art = "";
        long posMs = 0, durMs = 0;

        private volatile int volTarget = -1;
        private int volSent = -1;
        private long volTouched = 0;

        /** De enige speler die de WiiM mag uitlezen; oudere exemplaren stoppen vanzelf. */
        private static volatile WiimPlayer current = null;

        WiimPlayer(Looper looper) {
            super(looper);
            current = this;
        }

        /* ---------- Status ---------- */

        @Override
        protected State getState() {
            // Alleen 'op afstand' als de WiiM echt iets doet. Android verbergt de speler van een app
            // met een sessie op afstand en een lokale sessie de lokale (zoals bij casten): dan zou
            // de telefoonspeler onzichtbaar worden zolang deze dienst draait.
            DeviceInfo device = active()
                ? new DeviceInfo.Builder(DeviceInfo.PLAYBACK_TYPE_REMOTE).setMinVolume(0).setMaxVolume(100).build()
                : DeviceInfo.UNKNOWN;
            State.Builder b = new State.Builder()
                .setDeviceInfo(device)
                .setDeviceVolume(volume)
                .setIsDeviceMuted(muted);
            if (!active()) {
                // Thuis staat niets aan of de WiiM is niet bereikbaar: geen speler tonen.
                return b.setAvailableCommands(new Commands.Builder().build())
                    .setPlaybackState(Player.STATE_IDLE)
                    .build();
            }
            Commands.Builder cmds = new Commands.Builder().addAll(
                COMMAND_PLAY_PAUSE, COMMAND_STOP, COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_PREVIOUS,
                COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_TIMELINE, COMMAND_GET_METADATA,
                COMMAND_GET_DEVICE_VOLUME, COMMAND_SET_DEVICE_VOLUME, COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS,
                COMMAND_ADJUST_DEVICE_VOLUME, COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS);
            boolean track = durMs > 0;
            if (track) cmds.add(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM);

            MediaMetadata.Builder md = new MediaMetadata.Builder()
                .setTitle(title.isEmpty() ? sourceLabel() : title)
                .setArtist(artist.isEmpty() ? "WiiM" : artist)
                .setIsPlayable(true);
            if (!album.isEmpty()) md.setAlbumTitle(album);
            if (!art.isEmpty()) md.setArtworkUri(Uri.parse(art));
            MediaItem item = new MediaItem.Builder().setMediaId("wiim").setMediaMetadata(md.build()).build();

            // Drie items (vorige, huidig, volgende), zodat Android de knoppen vorige/volgende
            // altijd doorgeeft; we sturen ze als commando naar de WiiM en blijven op het middelste.
            ImmutableList.Builder<MediaItemData> list = ImmutableList.builder();
            for (int i = 0; i < 3; i++) {
                MediaItemData.Builder d = new MediaItemData.Builder("wiim-" + i).setMediaItem(item);
                if (track) {
                    d.setDurationUs(durMs * 1000).setIsSeekable(true);
                } else {
                    d.setDurationUs(C.TIME_UNSET).setIsSeekable(false).setIsDynamic(true)
                        .setLiveConfiguration(MediaItem.LiveConfiguration.UNSET);
                }
                list.add(d.build());
            }
            return b.setAvailableCommands(cmds.build())
                .setPlaylist(list.build())
                .setCurrentMediaItemIndex(1)
                .setPlayWhenReady(playing || loading, PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
                .setPlaybackState(loading ? Player.STATE_BUFFERING : Player.STATE_READY)
                .setContentPositionMs(track
                    ? PositionSupplier.getExtrapolating(posMs, playing ? 1f : 0f)
                    : PositionSupplier.getConstant(0))
                .build();
        }

        /** Speelt (of pauzeert) er thuis iets, en niet op de telefoon? Alleen dan een speler tonen. */
        boolean active() {
            // Mix op de telefoon: Spotify heeft daar al een speler; een stilstaande WiiM-speler erbij is dubbel.
            if (MixEngine.onPhone() && !playing && !loading) return false;
            // Mix via de WiiM: wel de BitterFM-speler (Gijs 18 dec: één speler, van BitterFM, ook bij de mix;
            // anders ook geen volumeknoppen voor de WiiM). Verbergen gaf geen speler zolang de mix nog meekeek.
            return online && !"0".equals(mode) && !mode.isEmpty() && PlaybackService.playingUri == null;
        }

        /** Radio: de gewone radiomodi. */
        private boolean radioMode(String m) {
            return "10".equals(m) || "11".equals(m) || "20".equals(m) || "36".equals(m);
        }

        private String sourceLabel() {
            switch (mode) {
                case "31": return "Spotify";
                case "32": return "Tidal";
                case "1": return "AirPlay";
                case "2": return "AirPlay";
                case "10": case "11": case "20": case "36": return "Radio";
                case "40": return "Lijn-in";
                case "41": return "Bluetooth";
                case "43": return "Optisch";
                default: return "WiiM";
            }
        }

        /* ---------- Uitlezen ---------- */

        void pollSoon(long delayMs) {
            main.removeCallbacks(pollTask);
            if (!released) main.postDelayed(pollTask, delayMs);
        }

        private void poll() {
            final String h = host;
            if (h == null || released || current != this) return;
            // Niet op wifi (onderweg): de WiiM is dan sowieso onbereikbaar, dus geen verzoek die de radio wekt.
            if (!onLan()) {
                apply(null, null);
                return;
            }
            io.execute(() -> {
                JSONObject p = null;
                JSONObject meta = null;
                try {
                    p = new JSONObject(WiimHttpPlugin.lanFetch(url(h, "getPlayerStatus"), 3000));
                    // Radio via BitterFM: getMetaInfo meldt daar niets extra's, dus de WiiM niet onnodig belasten.
                    String m = p.optString("mode");
                    boolean radioMode = radioMode(m);
                    if (!radioMode) try {
                        meta = new JSONObject(WiimHttpPlugin.lanFetch(url(h, "getMetaInfo"), 3000))
                            .optJSONObject("metaData");
                    } catch (Exception ignored) {
                        // oudere firmware: geen getMetaInfo
                    }
                } catch (Exception ignored) {
                    // offline of buiten het thuisnetwerk
                }
                String st = p == null ? "" : p.optString("status");
                relayHousekeeping(h, "play".equals(st) || "load".equals(st));
                final JSONObject fp = p, fm = meta;
                main.post(() -> apply(fp, fm));
            });
        }

        private void apply(@Nullable JSONObject p, @Nullable JSONObject meta) {
            if (released || current != this) return;
            boolean wasOnline = online;
            String wasStatus = lastLogStatus, wasMode = mode;
            online = p != null;
            String status = "";
            if (wasOnline != online) WiimLog.add(online ? "WiiM bereikbaar" : "WiiM niet bereikbaar");
            if (p != null) {
                status = p.optString("status");
                playing = "play".equals(status);
                loading = "load".equals(status);
                mode = p.optString("mode", "0");
                // Tijdens het draaien aan het volume niet terugspringen naar een oude waarde.
                if (System.currentTimeMillis() - volTouched > 4000) volume = p.optInt("vol", volume);
                muted = "1".equals(p.optString("mute"));
                String rawTitle = hex(p.optString("Title")).trim();
                String rawUri = hex(p.optString("uri")).trim();
                lastRawUri = rawUri;
                // Ter vergelijking WiiM Home vs BitterFM (Gijs 23 nov): hoe de WiiM de stream speelt.
                lastRaw = "mode " + p.optString("mode") + ", type " + p.optString("type") + ", vendor " + p.optString("vendor")
                    + ", plicount " + p.optString("plicount") + ", loop " + p.optString("loop");
                playingUrl = Relay.original(rawUri.startsWith("http") ? rawUri : rawTitle.startsWith("http") ? rawTitle : null);
                title = clean(rawTitle);
                artist = clean(hex(p.optString("Artist")));
                album = clean(hex(p.optString("Album")));
                posMs = p.optLong("curpos", 0);
                posNowMs = posMs;
                durMs = p.optLong("totlen", 0);
                art = "";
                if (meta != null) {
                    title = firstNonEmpty(clean(meta.optString("title")), title);
                    artist = firstNonEmpty(clean(meta.optString("artist")), artist);
                    album = firstNonEmpty(clean(meta.optString("album")), album);
                    String a = meta.optString("albumArtURI", "").trim();
                    if (a.startsWith("http")) art = a;
                }
                // Radio: de WiiM kent vaak alleen de zendernaam; de app weet het nummer.
                boolean radio = radioMode(mode);
                // Meldt de WiiM zelf al een nummer, dan klopt dat met wat er klinkt: dat laten staan.
                String[] known = NowPlaying.song(title, artist, NowPlaying.station, null);
                boolean wiimKnows = known != null;
                if (radio && !wiimKnows && NowPlaying.fresh()) {
                    title = NowPlaying.title;
                    artist = NowPlaying.subline(null);
                    if (!NowPlaying.station.isEmpty()) album = NowPlaying.station;
                }
                // Zelfde opbouw als overal: 'Artiest · Zender' onder de titel (alleen als het de zender van de app is).
                else if (radio && wiimKnows) {
                    // Zelfde splitsing als overal (ook 'Titel - Artiest' omgedraaid).
                    title = known[0];
                    artist = known[1];
                    // 'Artiest · Zender' onder de titel, alleen als het de zender van de app is.
                    if (!NowPlaying.station.isEmpty() && playingUrl != null && playingUrl.equals(NowPlaying.sourceUrl())) {
                        artist = artist + " · " + NowPlaying.station;
                        album = NowPlaying.station;
                    }
                }
            }
            boolean radioNow = online && playing && radioMode(mode);
            if (radioNow) {
                long nowMs = System.currentTimeMillis();
                // Nieuwe stream (positie terug of net begonnen): opnieuw meten vanaf hier.
                // Na een pauze van meer dan 30 s verbindt de WiiM opnieuw (weer live): opnieuw meten.
                boolean afterPause = pausedSince > 0 && nowMs - pausedSince > 30_000;
                pausedSince = 0;
                if (driftPos < 0 || posMs < driftPos || (!radioPlaying && posMs < 10_000) || afterPause) {
                    driftWall = nowMs;
                    driftPos = posMs;
                    // App opnieuw gestart terwijl de WiiM al lang speelde: het opgeslagen beginpunt gebruiken,
                    // anders zou de achterstand die de WiiM al had opgebouwd vergeten worden.
                    WiimRemoteService svc = running;
                    android.content.SharedPreferences dp = svc == null ? null : svc.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                    long zero = dp == null ? 0 : dp.getLong("driftZero", 0);
                    String zUrl = dp == null ? null : dp.getString("driftUrl", null);
                    // Alleen als dat een geloofwaardige achterstand geeft (max 2 min): het bewaarde beginpunt kan van een
                    // eerdere sessie zijn (gisteren dezelfde zender, of de WiiM stond uit). Dan werd de achterstand meteen
                    // 10 min en bleef de titel minutenlang op een oud nummer staan (Gijs 4 dec, Pinguin).
                    if (!afterPause && posMs > 10_000 && zero > 0 && playingUrl != null && playingUrl.equals(zUrl)
                        && nowMs - zero >= posMs && nowMs - zero - posMs <= 120_000) {
                        driftWall = zero;
                        driftPos = 0;
                    } else if (dp != null) {
                        dp.edit().putLong("driftZero", nowMs - posMs).putString("driftUrl", playingUrl).apply();
                    }
                    driftMs = 0;
                    driftRaw = 0;
                    radioSince = driftPos == 0 ? driftWall : nowMs;
                    curposOk = true;
                    oddSteps = 0;
                } else {
                    // Controle: loopt curpos (als hij loopt) ongeveer gelijk op met de klok? Sommige
                    // firmware telt bij radio in seconden of met horten; dan klopt de meting niet.
                    long dWall = nowMs - lastWall, dPos = posMs - lastPos;
                    if (radioPlaying && lastPos >= 0 && dWall >= 2000 && dPos > 0) {
                        boolean odd = dPos < dWall * 0.6 || dPos > dWall * 1.5;
                        oddSteps = odd ? oddSteps + 1 : 0;
                        if (oddSteps >= 3) curposOk = false; // eenmalig haperen mag, structureel niet
                    }
                    // Achterstand alleen ophogen met echte haperingen tussen twee opeenvolgende metingen
                    // (curpos bleef >1 s achter bij de klok). Kleine afwijkingen (meetruis, net iets andere
                    // klok) en tijd waarin niet gemeten werd (gepauzeerd, offline, weg) tellen niet mee:
                    // die liepen anders op tot minuten en dan kwam de titel steeds later.
                    // Elk verschil telt mee, ook kleine en negatieve: een meting die laat binnenkomt (wifi druk)
                    // geeft +x en de volgende -x. Met een drempel of ondergrens bij elke stap bleef alleen de +x
                    // hangen en liep de achterstand in een paar uur op tot minuten (titel een half nummer te laat,
                    // Gijs 15 nov). Pas bij het gebruik afronden naar 0..60 s.
                    // Gijs 21 nov: titel liep een heel nummer VOOR. De WiiM loopt door kleine haperingen minuten
                    // achter op live; de oude grens van 60 s verborg dat. Nu rechtstreeks uit de eigen teller van
                    // de WiiM: verstreken tijd sinds zijn start min wat hij echt heeft afgespeeld (curpos).
                    // Geen optellen per stap en geen grens van 60 s meer; tijd zonder meting telt vanzelf goed.
                    driftRaw = curposOk ? (nowMs - driftWall) - (posMs - driftPos) : 0;
                    driftMs = Math.max(0, Math.min(600_000, driftRaw));
                }
                // Zelfde teller als vorige keer = (meestal) hetzelfde gedeelde antwoord van <8 s oud: geen nieuwe meting.
                boolean sameReading = radioPlaying && posMs == lastPos;
                if (radioPlaying && lastPos >= 0 && !sameReading) {
                    long dW = nowMs - lastWall, dP = posMs - lastPos;
                    if (dP < 0) WiimLog.add("WiiM begon de stream opnieuw (teller terug van " + lastPos / 1000 + " naar " + posMs / 1000 + " s)");
                    else if (dW <= 20_000 && dW - dP >= 800) WiimLog.add("hapering: " + dP / 100 / 10.0 + " s geluid in " + dW / 100 / 10.0 + " s, achterstand op live " + driftMs / 1000 + " s");
                    else if (dW <= 20_000 && dP - dW >= 800) WiimLog.add("sprong vooruit: " + dP / 100 / 10.0 + " s geluid in " + dW / 100 / 10.0 + " s");
                }
                if (!sameReading) {
                    lastWall = nowMs;
                    lastPos = posMs;
                }
                // Meer achter geraakt (wifi-haperingen)? Niet opnieuw starten (gat in het geluid);
                // ShadowIcy schuift de titel met driftMs mee.
            } else if (online && "pause".equals(status)) {
                if (pausedSince == 0) pausedSince = System.currentTimeMillis();
            } else if (online && "0".equals(mode)) {
                // Echt gestopt. Eén gemiste meting (wifi even druk) wist de meting niet.
                driftPos = -1;
                driftMs = 0;
                driftRaw = 0;
            }
            // Radio viel stil zonder dat iemand iets deed (stream-fout; bij Double J met zijn korte HLS-venster
            // gezien, Gijs 20 nov): meteen zelf weer aanzetten in plaats van stilte tot je opnieuw tikt.
            // Niet bij pauze (WiiM Home, afstandsbediening) of als er iets anders is gaan spelen.
            // Pas na 15 s aanhoudende stilte: de WiiM meldt bij een korte hapering soms even 'stop' en herstelt
            // dat zelf. Meteen opnieuw starten gaf dan juist een extra gat (Gijs 21 nov: blijft haperen).
            long nowQ = System.currentTimeMillis();
            boolean quietNow = online && !playing && !loading && !"pause".equals(status);
            if (!quietNow) {
                silentSince = 0;
            } else if (radioPlaying && !radioNow && nowQ - lastCommandAt > 15_000) {
                silentSince = nowQ;
            } else if (silentSince > 0 && nowQ - silentSince >= 15_000) {
                silentSince = 0;
                if (nowQ - lastCommandAt > 15_000) recoverRadio();
            }
            if (online && (!status.equals(wasStatus) || !mode.equals(wasMode))) {
                WiimLog.add("WiiM: " + (status.isEmpty() ? "?" : status) + ", bron " + sourceLabel() + " [" + lastRaw + "]" + (radioNow ? ", " + (playingUrl != null ? playingUrl : "adres WiiM: " + (lastRawUri.isEmpty() ? "?" : lastRawUri)) : ""));
                lastLogStatus = status;
            }
            if (radioNow && playingUrl != null) lastRadioUrl = playingUrl;
            radioPlaying = radioNow;
            invalidateState();
            if (running != null) running.syncSession();
            // Snel bij als er iets speelt (rustiger met het scherm uit: niemand kijkt); rustig als de WiiM uit of onbereikbaar is.
            // Rustig: elke vraag aan de WiiM kan zijn weergave storen (Gijs 22 nov, haperen alleen met BitterFM).
            // Niets aan de hand en scherm uit (Gijs 1 dec: 28% batterij terwijl er niets speelde): maar eens per
            // 2 min kijken. Scherm aan of net gestopt (herstel na stilte) blijft snel.
            boolean screen = screenIsOn();
            pollSoon(!online ? (screen ? 30000 : 120000)
                : playing ? (screen ? 8000 : 30000)
                : (screen || loading || silentSince > 0) ? 10000 : 120000);
        }

        /* ---------- Bediening ---------- */

        @Override
        protected ListenableFuture<?> handleSetPlayWhenReady(boolean play) {
            playing = play;
            send(play ? "setPlayerCmd:resume" : "setPlayerCmd:pause");
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleStop() {
            playing = false;
            send("setPlayerCmd:stop");
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
            if (seekCommand == COMMAND_SEEK_TO_NEXT || seekCommand == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) {
                send("setPlayerCmd:next");
            } else if (seekCommand == COMMAND_SEEK_TO_PREVIOUS || seekCommand == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) {
                send("setPlayerCmd:prev");
            } else if (positionMs != C.TIME_UNSET) {
                posMs = Math.max(0, positionMs);
                send("setPlayerCmd:seek:" + (posMs / 1000));
            }
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSetDeviceVolume(int deviceVolume, int flags) {
            changeVolume(deviceVolume, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleIncreaseDeviceVolume(int flags) {
            changeVolume(volume + 2, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleDecreaseDeviceVolume(int flags) {
            changeVolume(volume - 2, true);
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleSetDeviceMuted(boolean mute, int flags) {
            muted = mute;
            send("setPlayerCmd:mute:" + (mute ? 1 : 0));
            return Futures.immediateVoidFuture();
        }

        @Override
        protected ListenableFuture<?> handleRelease() {
            released = true;
            main.removeCallbacks(pollTask);
            io.shutdownNow();
            volIo.shutdownNow();
            return Futures.immediateVoidFuture();
        }

        /** Volume dat de app net heeft ingesteld: alleen tonen, niet opnieuw versturen. */
        void knownVolume(int v) {
            volume = Math.max(0, Math.min(100, v));
            volSent = volume;
            invalidateState();
        }

        void changeVolume(int v, boolean tellApp) {
            volume = Math.max(0, Math.min(100, v));
            volTouched = System.currentTimeMillis();
            volTarget = volume;
            invalidateState();
            // Snel achter elkaar drukken: alleen het laatste volume versturen.
            volIo.execute(() -> {
                int target = volTarget;
                String h = host;
                if (target == volSent || h == null) return;
                try {
                    WiimHttpPlugin.lanGet(url(h, "setPlayerCmd:vol:" + target), 3000);
                    volSent = target;
                } catch (Exception ignored) {
                    // volgende druk probeert het opnieuw
                }
            });
            VolumeListener l = volumeListener;
            if (tellApp && l != null) l.onVolume(volume);
        }

        private String lastRadioUrl = null;
        private long silentSince = 0;
        private String lastLogStatus = "";
        private String lastRawUri = "";
        private String lastRaw = "";
        private long pausedSince = 0;

        private void recoverRadio() {
            WiimLog.add("WiiM al 15 s stil zonder bediening: radio weer aanzetten");
            long now = System.currentTimeMillis();
            // Hooguit 3 keer per 10 minuten: blijft de stream falen, dan niet eindeloos proberen.
            if (now - recoveries[recoveryN % recoveries.length] < 600_000 && recoveries[recoveryN % recoveries.length] > 0) return;
            String u = NowPlaying.sourceUrl();
            if (u == null || u.isEmpty()) u = lastRadioUrl;
            if (u == null || u.isEmpty()) return;
            recoveries[recoveryN % recoveries.length] = now;
            recoveryN++;
            String safe = u.replace("&", "%26").replace("#", "%23").replace(" ", "%20");
            boolean list = u.toLowerCase().matches(".*\\.(m3u|pls)(\\?.*)?$");
            send(list ? "setPlayerCmd:m3u:play:" + safe : "setPlayerCmd:play:" + safe);
        }

        private void send(String command) {
            final String h = host;
            if (h == null || released) return;
            invalidateState();
            io.execute(() -> {
                try {
                    WiimHttpPlugin.lanGet(url(h, command), 3000);
                } catch (Exception ignored) {
                    // de volgende uitlezing laat de echte toestand zien
                }
            });
            pollSoon(700);
        }

        private static String url(String h, String command) {
            return "https://" + h + "/httpapi.asp?command=" + command;
        }

        /** LinkPlay levert titels als hex-gecodeerde UTF-8. */
        private static String hex(String v) {
            if (v == null || v.isEmpty() || v.length() % 2 != 0 || !v.matches("^[0-9a-fA-F]+$")) return v == null ? "" : v;
            byte[] out = new byte[v.length() / 2];
            for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(v.substring(i * 2, i * 2 + 2), 16);
            return new String(out, StandardCharsets.UTF_8);
        }

        private static String clean(String v) {
            if (v == null) return "";
            String t = v.trim();
            if (t.matches("(?i)^(un_?known?|null|none|-)$") || t.matches("(?i)^https?://.*")) return "";
            return t;
        }

        private static String firstNonEmpty(String a, String b) {
            return a.isEmpty() ? b : a;
        }
    }
}
