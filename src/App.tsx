import logo from './logo.png';
import { App as CapApp } from '@capacitor/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Display } from './components/Display';
import { MiniPlayer, PlayerSheet, type NowInfo } from './components/Player';
import { Presets } from './components/Presets';
import { getPlayed, recordPlayed, type Played } from './lib/history';
import { EqPanel } from './components/EqPanel';
import { SearchView, type Filter } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { SpotifyView } from './components/SpotifyView';
import { Vondsten } from './components/Vondsten';
import { findWiims, isNative, isVriend, nativeNowPlaying, nativeTitleLag, setNativeNowPlaying, streamTitle } from './lib/native';
import { hasOnAirApi, isStationText, onAirApi, stationOnAir } from './lib/onair';
import { phone, splitStreamTitle, type PhoneState } from './lib/phone';
import { betterStream, searchStations, type RadioResult } from './lib/radio';
import { https, logoSources, monogram, siteIcon } from './components/Logo';
import * as sp from './lib/spotify';
import * as mix from './lib/mix';
import * as knop from './lib/knop';
import * as upd from './lib/update';
import { hardwareVolume } from './lib/volume';
import { levels } from './lib/levels';
import { nowPlaying, type Heard } from './lib/nowplaying';
import { store, type Settings, type Station } from './lib/store';
import { Wiim, wiimCommandAt, type Source, type WiimStatus } from './lib/wiim';
import { HeartIcon } from './components/Icons';

type Tab = 'home' | 'search' | 'settings';
type Output = Settings['output'];
type Mode = Settings['mode'];
type RadioStation = Station & { kind: 'radio' };

const SOURCE_LABEL: Record<Source, string> = {
  spotify: 'Spotify',
  radio: 'Radio',
  'line-in': 'Line-in',
  bluetooth: 'Bluetooth',
  optical: 'Optisch',
  airplay: 'AirPlay',
  tidal: 'TIDAL',
  other: 'Streaming',
  idle: 'Stand-by',
};

const EMPTY_STATUS: WiimStatus = {
  online: false,
  playing: false,
  state: 'unknown',
  volume: 0,
  muted: false,
  source: 'idle',
  title: '',
  artist: '',
  album: '',
  positionMs: 0,
  durationMs: 0,
  fetchedAt: 0,
};

/** Wat je laatst op Spotify luisterde, om na de radio gewoon verder te kunnen. */
interface LastSpotify {
  item: sp.Item;
  contextUri: string | null;
  progressMs: number;
}

const readLast = (): LastSpotify | null => {
  try {
    return JSON.parse(localStorage.getItem('lastSpotify') ?? 'null');
  } catch {
    return null;
  }
};

export function App() {
  const [settings, setSettings] = useState<Settings>(store.settings);
  const [stations, setStations] = useState<Station[]>(store.stations);
  const [loggedIn, setLoggedIn] = useState(sp.isLoggedIn());
  // Gijs 16 dec: playlist 'ClaudeFM' bijwerken zodra Spotify gekoppeld is (1x per dag).
  useEffect(() => {
    if (loggedIn) void mix.syncOntdekPlaylist();
  }, [loggedIn]);
  const [tab, setTab] = useState<Tab>('home');
  // Melding 'Pinguin-vondsten' opent nl.gijsbitter.wiimhub://vondsten.
  const [vondsten, setVondsten] = useState(false);
  useEffect(() => {
    if (!isNative) return;
    const isV = (u?: string) => !!u && u.startsWith('nl.gijsbitter.wiimhub://vondsten');
    void CapApp.getLaunchUrl().then((r) => isV(r?.url) && setVondsten(true));
    const sub = CapApp.addListener('appUrlOpen', ({ url }) => isV(url) && setVondsten(true));
    return () => void sub.then((s) => s.remove());
  }, []);
  // Groen stipje bij 'Vondsten' op Home: werkdag en vandaag nog niet geopend.
  const today = new Date().toDateString();
  const [vondstenSeen, setVondstenSeen] = useState(() => {
    try {
      return localStorage.getItem('vondstenGezien') || '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    if (!vondsten) return;
    setVondstenSeen(today);
    try {
      localStorage.setItem('vondstenGezien', today);
    } catch {
      /* negeren */
    }
  }, [vondsten, today]);
  const vondstenNew = vondstenSeen !== today && new Date().getDay() % 6 !== 0;
  const [wiimStatus, setWiimStatus] = useState<WiimStatus>(EMPTY_STATUS);
  const [spState, setSpState] = useState<sp.PlayerState | null>(null);
  const [phoneSt, setPhoneSt] = useState<PhoneState>(phone.current);
  const [wiimName, setWiimName] = useState<string>();
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(store.lastStationId());
  const lastPlayed = useRef<Station | null>(null);
  /** Wanneer de app zelf een zender startte: alleen dan klopt de opgehaalde titel meteen. */
  const playStartedAt = useRef(0);
  /** Pas titels naar Android sturen als we eerst hebben gevraagd wat Android al weet (anders wissen we die). */
  const nativeSeeded = useRef(false);
  const [volume, setVolume] = useState(0);
  const [searchQ, setSearchQ] = useState('');
  /** Doorgeklikt naar een artiest/album vanuit Zoeken: dan zoekbalk weg, zoals in Spotify. */
  const [searchDepth, setSearchDepth] = useState(0);
  /** Zoekveld aangetikt: schermvullend zoeken zoals Spotify (geen kop, geen speler onderin). */
  const [searchFull, setSearchFull] = useState(false);
  /** Vanuit de grote speler naar een artiestpagina (via Zoeken). */
  const [openReq, setOpenReq] = useState<sp.Item | null>(null);
  useEffect(() => {
    if (tab !== 'search') setSearchFull(false);
  }, [tab]);
  const [filter, setFilter] = useState<Filter>('all');
  const [lastSpotify, setLastSpotify] = useState<LastSpotify | null>(readLast);
  const volumeTouched = useRef(0);
  const volumeTimer = useRef<number | undefined>(undefined);
  const backHandler = useRef<(() => boolean) | null>(null);
  const registerBack = useCallback((fn: (() => boolean) | null) => {
    backHandler.current = fn;
  }, []);
  const searchBack = useRef<(() => boolean) | null>(null);
  const registerSearchBack = useCallback((fn: (() => boolean) | null) => {
    searchBack.current = fn;
  }, []);
  /** Het nummer dat Spotify nu afspeelt, en of het is opgeslagen. */
  const [spotifyNow, setSpotifyNow] = useState<{ item: sp.Item; saved: boolean; contextUri: string | null } | null>(null);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [upNext, setUpNext] = useState<sp.Item[] | null>(null);

  const output: Output = settings.output;
  const mode: Mode = settings.mode;
  const wiim = useMemo(() => new Wiim(settings.wiimHost), [settings.wiimHost]);
  /** De WiiM rechtstreeks via het thuisnetwerk aansturen (alleen in de Android-app). */
  const lanMode = isNative && output === 'wiim';
  const dest: sp.Dest = useMemo(() => ({ output, wiimName }), [output, wiimName]);
  /** iPhone/webversie: Thuis alleen tonen als Spotify een WiiM kent. Android blijft zoals het is. */
  const [webWiim, setWebWiim] = useState(() => !!store.settings().spotifyDeviceId);
  useEffect(() => {
    if (isNative || !loggedIn || webWiim) return;
    sp.findWiim()
      .then((d) => d && setWebWiim(true))
      .catch(() => undefined);
  }, [loggedIn, webWiim]);
  const radios = stations.filter((s): s is RadioStation => s.kind === 'radio');

  const say = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4200);
  }, []);

  /* ---------- Opslaan ---------- */

  const updateSettings = (patch: Partial<Settings>) => {
    store.saveSettings(patch);
    setSettings(store.settings());
  };

  const updateStations = (list: Station[]) => {
    store.saveStations(list);
    setStations(list);
  };

  /* ---------- Spotify-login opvangen ---------- */

  useEffect(
    () =>
      sp.listenForLogin((err, forKnop) => {
        if (err) say(err.message, 'err');
        else if (forKnop) {
          void knop
            .sendSpotify()
            .then(() => say('Spotify gekoppeld aan de muurknop'))
            .catch((e: Error) => say(e.message, 'err'));
        } else {
          setLoggedIn(true);
          say('Spotify gekoppeld');
          updateSettings({ mode: 'spotify' });
          setTab('home');
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [say],
  );

  /* ---------- Bij het opstarten even kijken of er een update is ---------- */

  useEffect(() => {
    if (!isNative) return;
    upd
      .check(store.settings().updateUrl)
      .then((c) => {
        if (c.state === 'available') say('Er staat een nieuwe versie klaar. Ga naar Instellingen om bij te werken.');
        if (c.state === 'needs-app') say('Er is een nieuwe app-versie. Ga naar Instellingen en tik op Update installeren.');
      })
      .catch(() => undefined);
  }, [say]);

  /* ---------- Telefoonspeler volgen ---------- */

  useEffect(() => phone.subscribe(setPhoneSt), []);

  // Stuurknoppen in de auto wisselen van zender: laat het lampje meelopen.
  useEffect(() => {
    if (phoneSt.id && stations.some((s) => s.id === phoneSt.id)) {
      setActiveId(phoneSt.id);
      store.saveLastStationId(phoneSt.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneSt.id]);

  /* ---------- Status bijhouden ---------- */

  /**
   * Hoeveel een nieuwe titel voorloopt op wat je hoort (ms). Zelfde regels als NowPlaying.lagMs (Android).
   * Telefoon: gemeten buffer; WiiM: ca. 8 s buffer. Omroep-API: +10 s (stream loopt achter op de studio).
   * HLS (BBC): +20 s (speler zit een paar blokken achter live).
   */
  const titleLagMs = (url: string, viaApi: boolean, phoneAheadMs: number | null) =>
    Math.min(60_000, (phoneAheadMs ?? 8000) + (viaApi ? 10_000 : 0) + (/\.m3u8/i.test(url) ? 20_000 : 0));

  const phoneRadioActive = output === 'phone' && phoneSt.active;

  /**
   * Net getikt: dat meteen laten zien tot de WiiM of Spotify het zelf meldt. De WiiM schakelt pas na een paar
   * tellen om; zonder dit leek een tik seconden lang niets te doen (Gijs 18 dec: 'heel traag').
   */
  const expect = useRef<{ until: number; playing?: boolean; source?: Source } | null>(null);
  const optimistic = (e: { playing?: boolean; source?: Source }, ms = 8000) => {
    expect.current = { until: Date.now() + ms, ...e };
    setWiimStatus((s) => {
      const switching = !!e.source && e.source !== s.source;
      return {
        ...s,
        ...(switching ? { title: '', artist: '', album: '', artUrl: undefined, quality: undefined, positionMs: 0, durationMs: 0 } : {}),
        online: true,
        source: e.source ?? s.source,
        playing: e.playing ?? s.playing,
        state: e.playing === undefined ? s.state : e.playing ? (switching ? 'load' : 'play') : 'pause',
        fetchedAt: Date.now(),
      };
    });
    if (e.playing !== undefined) setSpState((s) => (s ? { ...s, playing: e.playing! } : s));
  };
  /** Klopt een gemeten stand nog niet met wat er net getikt is? Dan de getikte stand laten staan. */
  const behind = (source: Source, playing: boolean, loading: boolean) => {
    const x = expect.current;
    if (!x) return false;
    if (Date.now() > x.until) {
      expect.current = null;
      return false;
    }
    const ok = (!x.source || x.source === source) && (x.playing === undefined || x.playing === playing || (x.playing && loading));
    if (ok) expect.current = null;
    return !ok;
  };

  // Thuis/Telefoon gewisseld: een getikte stand van het andere apparaat niet meer vasthouden.
  useEffect(() => {
    expect.current = null;
  }, [output]);

  const polling = useRef(false);
  const misses = useRef(0);
  const searchedAt = useRef(0);
  const lastPoll = useRef(0);
  const poll = useCallback(async () => {
    if (document.hidden || polling.current) return;
    if (lanMode) {
      // De WiiM niet onnodig vaak uitlezen (Gijs 22 nov: elke vraag kan zijn weergave storen):
      // vlak na een tik elke 2,5 s, anders elke 10 s.
      const busy = Date.now() - wiimCommandAt < 20_000;
      if (!busy && Date.now() - lastPoll.current < 9_500) return;
      lastPoll.current = Date.now();
      // Niet twee metingen tegelijk (een trage WiiM loopt anders achter zichzelf aan).
      polling.current = true;
      try {
        const s = await wiim.status();
        if (s.online) {
          misses.current = 0;
          if (!behind(s.source, s.playing, s.state === 'load')) setWiimStatus(s.state === 'load' ? { ...s, playing: true } : s);
          if (Date.now() - volumeTouched.current > 2000) setVolume(s.volume);
          return;
        }
        // Eén gemiste meting (wifi even druk) is nog geen 'niet bereikbaar'.
        if (++misses.current >= 2) setWiimStatus(s);
        // Langer weg: misschien heeft de router de WiiM een ander adres gegeven. Zoeken (hooguit eens per 2 min).
        if (misses.current >= 4 && Date.now() - searchedAt.current > 120_000) {
          searchedAt.current = Date.now();
          const found = (await findWiims()).filter((d) => d.host !== wiim.host);
          if (found.length) {
            misses.current = 0;
            updateSettings({ wiimHost: found[0].host });
            say(`${found[0].name} gevonden op ${found[0].host}`);
          }
        }
      } finally {
        polling.current = false;
      }
      return;
    }
    if (phoneRadioActive || !loggedIn) return;
    try {
      const s = await sp.playerState();
      if (s && behind('spotify', s.playing, false)) return;
      setSpState(s);
      if (s?.volume != null && Date.now() - volumeTouched.current > 2000) setVolume(s.volume);
    } catch {
      /* geen Spotify-status: niets tonen */
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanMode, wiim, phoneRadioActive, loggedIn]);

  useEffect(() => {
    if (lanMode) {
      wiim
        .info()
        .then((i) => setWiimName(i.name))
        .catch(() => undefined);
    }
    void poll();
    const id = window.setInterval(poll, lanMode ? 2500 : 4000);
    const onVis = () => { lastPoll.current = 0; void poll(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [poll, lanMode, wiim]);

  useEffect(() => {
    if (phoneRadioActive) setVolume(Math.round(phoneSt.volume * 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneRadioActive]);

  /** Eén status voor het scherm, ongeacht waar het geluid vandaan komt. */
  const rawStatus: WiimStatus = useMemo(() => {
    if (lanMode) return wiimStatus;
    if (phoneRadioActive) {
      return {
        ...EMPTY_STATUS,
        online: true,
        playing: phoneSt.playing || phoneSt.buffering,
        state: phoneSt.playing ? 'play' : phoneSt.buffering ? 'load' : 'pause',
        volume: Math.round(phoneSt.volume * 100),
        source: 'radio',
        title: phoneSt.nowTitle,
        artist: phoneSt.nowArtist,
        fetchedAt: Date.now(),
      };
    }
    if (spState?.item) {
      return {
        ...EMPTY_STATUS,
        online: true,
        playing: spState.playing,
        state: spState.playing ? 'play' : 'pause',
        volume: spState.volume ?? 0,
        source: 'spotify',
        title: spState.item.name,
        artist: spState.item.subtitle,
        album: spState.album,
        artUrl: spState.item.image,
        positionMs: spState.progressMs,
        durationMs: spState.durationMs,
        fetchedAt: Date.now(),
      };
    }
    return { ...EMPTY_STATUS, online: true };
  }, [lanMode, wiimStatus, phoneRadioActive, phoneSt, spState]);

  // Titel rechtstreeks uit de stream (ICY), elke 20 s, voor de zender die nu speelt.
  // Veel zenders sturen 'Artiest - Titel' mee, maar WiiM en telefoonspeler laten dat niet altijd zien.
  // Ook zenders die (nog) geen favoriet zijn, bijv. uit Zoeken.
  const radioNow =
    rawStatus.source === 'radio'
      ? (stations.find((s) => s.id === activeId) ?? (lastPlayed.current?.id === activeId ? lastPlayed.current : undefined))
      : undefined;
  const radioUrl = radioNow?.kind === 'radio' ? radioNow.url : undefined;
  const [icy, setIcy] = useState<{ url: string; title: string; artist: string; native?: boolean } | null>(null);
  useEffect(() => {
    if (!radioUrl || !rawStatus.playing) return;
    const name = radioNow?.name ?? '';
    const onPhone = phone.current.active;
    let stop = false;
    let shown: string | null = null;
    let pending: string | null = null;
    let timer: number | undefined;
    let lastFetch = 0;
    const show = (now: { title: string; artist: string }, key: string, native = false) => {
      shown = key;
      pending = null;
      setIcy(now.title ? { url: radioUrl, title: now.title, artist: now.artist, native } : null);
    };
    const justStarted = Date.now() - playStartedAt.current < 25_000;
    // App geopend terwijl er al iets speelt: Android heeft het nummer al die tijd (met de juiste
    // vertraging) bijgehouden. Dat meteen overnemen in plaats van opnieuw te wachten.
    const seed = justStarted
      ? Promise.resolve()
      : nativeNowPlaying().then((n) => {
          if (!stop && shown === null && n && n.title && n.station === name) show(n, `${n.artist}\n${n.title}`);
        });
    void seed.finally(() => {
      if (!stop) nativeSeeded.current = true;
    });
    const tick = async () => {
      await seed;
      // Android leest de titel uit de stream zelf, gelijk met de muziek (telefoon én WiiM): die overnemen.
      const n = await nativeNowPlaying();
      if (stop) return;
      if (n?.synced && n.station === name) {
        const key = `${n.artist}\n${n.title}`;
        window.clearTimeout(timer);
        if (key !== shown) show(n, key, true);
        return;
      }
      // Zelf ophalen hooguit eens per 9 s; met de app op de achtergrond eens per minuut (batterij, Gijs 27 nov).
      if (Date.now() - lastFetch < (document.hidden ? 60_000 : 9_000)) return;
      lastFetch = Date.now();
      // Omroep met eigen API (VRT, Radio BOB!, BBC) eerst; anders/daarna de stream zelf (ICY).
      let now = hasOnAirApi(name, radioUrl) ? await stationOnAir(name, radioUrl) : null;
      const viaApi = !!now?.title;
      if (!now?.title) {
        const icyNow = await streamTitle(radioUrl);
        now = splitStreamTitle(icyNow?.title, name);
        // 'RADIO BOB - Alternative Rock', 'NPO Radio 2 - Programma', 'commercial-in': geen nummer.
        if (!now.artist || isStationText(now, [name, icyNow?.name ?? ''])) now = { title: '', artist: '' };
      }
      if (stop) return;
      const key = `${now.artist}\n${now.title}`;
      if (key === shown || key === pending) return;
      // Zender net gestart: de speler begint vrijwel live, dus meteen tonen. In alle andere gevallen
      // (app geopend terwijl er al iets speelt, na een praatje of reclame) loopt een opgehaalde titel
      // voor op wat je hoort (de speler buffert, de omroep meldt het nummer bij de start in de studio).
      if (shown === null && justStarted) return show(now, key);
      pending = key;
      const lag =
        (await nativeTitleLag(radioUrl, viaApi)) ?? titleLagMs(radioUrl, viaApi, onPhone ? await phone.latencyMs() : null);
      window.clearTimeout(timer);
      const fixed = now;
      timer = window.setTimeout(() => !stop && pending === key && show(fixed, key), lag);
    };
    void tick();
    const t = setInterval(() => void tick(), 4_000);
    return () => {
      stop = true;
      clearInterval(t);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radioUrl, rawStatus.playing]);
  // Wat de speler zelf meldt (WiiM, of de stream op de telefoon) klinkt precies gelijk met de muziek.
  // Is dat een echt nummer, dan gaat dat voor; de opgehaalde titel (loopt voor) alleen als aanvulling.
  const syncedSong = useMemo(() => {
    if (rawStatus.source !== 'radio') return null;
    const name = radioNow?.name ?? '';
    const now = phoneRadioActive
      ? splitStreamTitle(phoneSt.syncTitle, name)
      : rawStatus.artist
        ? { title: rawStatus.title, artist: rawStatus.artist }
        : splitStreamTitle(rawStatus.title, name);
    return now.title && now.artist && !isStationText(now, [name]) ? now : null;
  }, [rawStatus.source, rawStatus.title, rawStatus.artist, phoneRadioActive, phoneSt.syncTitle, radioNow?.name]);
  const status: WiimStatus = useMemo(() => {
    // Android heeft de titel al gecontroleerd (o.a. Pinguin: hangende streamtitel vervangen door die van hun site): die gaat voor.
    if (icy?.native && icy.url === radioUrl) return { ...rawStatus, title: icy.title, artist: icy.artist };
    if (syncedSong) return { ...rawStatus, ...syncedSong };
    if (icy && icy.url === radioUrl) return { ...rawStatus, title: icy.title, artist: icy.artist };
    if (rawStatus.source !== 'radio' || !rawStatus.title) return rawStatus;
    // Wat de WiiM of speler zelf meldt: 'Artiest - Titel' in één veld splitsen, en zendernaam,
    // programma of reclame niet als nummer tonen (dan staat de zendernaam er al).
    const name = radioNow?.name ?? '';
    const now = rawStatus.artist ? { title: rawStatus.title, artist: rawStatus.artist } : splitStreamTitle(rawStatus.title, name);
    if (!now.title || isStationText(now, [name])) return { ...rawStatus, title: '', artist: '' };
    return { ...rawStatus, ...now };
  }, [rawStatus, icy, radioUrl, radioNow?.name, syncedSong]);

  // Ook in de Android-melding, op het vergrendelscherm en in de auto laten zien.
  // Wat de app toont (gesynchroniseerd of vertraagd), niet de ruwe opgehaalde titel.
  const nativeTitle = radioUrl && status.source === 'radio' ? status.title : '';
  const nativeArtist = radioUrl && status.source === 'radio' ? status.artist : '';
  const nativeStation = radioNow?.name ?? '';
  // Met de stream en omroep-API erbij werkt de Android-app het nummer ook zelf bij als BitterFM dicht is.
  const nativeSource = useMemo(() => {
    if (!radioUrl) return { url: '' };
    const api = onAirApi(nativeStation, radioUrl);
    return { url: radioUrl, apiType: api?.type ?? '', apiUrl: api?.url ?? '' };
  }, [radioUrl, nativeStation]);
  useEffect(() => {
    if (!nativeSeeded.current && !nativeTitle) return;
    setNativeNowPlaying(nativeTitle, nativeArtist, nativeStation, nativeSource);
    if (!nativeTitle) return;
    // Opnieuw doorgeven zolang het speelt; de native kant vergeet het na 10 min (app weg = terug naar zendernaam).
    const t = setInterval(() => setNativeNowPlaying(nativeTitle, nativeArtist, nativeStation, nativeSource), 30_000);
    return () => clearInterval(t);
  }, [nativeTitle, nativeArtist, nativeStation, nativeSource]);

  const refreshSoon = useCallback(() => window.setTimeout(() => void poll(), 1200), [poll]);

  /* ---------- Volumeknoppen van de telefoon -> WiiM ---------- */

  const hwOn = lanMode && status.online && status.source !== 'idle';
  useEffect(() => {
    if (!hardwareVolume.supported) return;
    if (!hwOn) {
      void hardwareVolume.deactivate();
      return;
    }
    const t = window.setTimeout(() => {
      void hardwareVolume.activate({
        host: settings.wiimHost,
        volume,
        title: status.title || 'BitterFM',
        artist: status.artist || (wiimName ?? 'WiiM'),
        playing: status.playing,
      });
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hwOn, settings.wiimHost, status.title, status.playing, volume]);

  useEffect(() => {
    const sub = hardwareVolume.onVolume((v) => {
      volumeTouched.current = Date.now();
      setVolume(v);
      levels.learn(v);
    });
    return () => void sub?.then((h) => h.remove());
  }, []);

  /* ---------- Pixel 'Nu speelt' ---------- */

  const [heard, setHeard] = useState<Heard | null>(null);
  const [heardSaved, setHeardSaved] = useState(false);
  useEffect(() => {
    void nowPlaying.status().then((s) => s.last && setHeard(s.last));
    const sub = nowPlaying.onSong((h) => {
      setHeard(h);
      setHeardSaved(false);
    });
    return () => void sub?.then((h) => h?.remove());
  }, []);

  const saveHeardSong = async () => {
    if (!heard) return;
    if (!loggedIn) return say('Koppel eerst Spotify bij Instellingen', 'err');
    try {
      const t = await sp.saveHeard(heard.title, heard.artist);
      setHeardSaved(true);
      say(`“${t.name}” staat in ${sp.heardName()}`);
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  /* ---------- Zenderlogo's aanvullen ---------- */

  useEffect(() => {
    let tried: string[] = [];
    try {
      tried = JSON.parse(localStorage.getItem('logoTried') ?? '[]');
    } catch {
      /* leeg */
    }
    const todo = stations.filter((s): s is RadioStation => s.kind === 'radio' && (!s.logo || !s.homepage) && !tried.includes(s.id));
    if (!todo.length) return;
    let alive = true;
    (async () => {
      const patch: Record<string, { logo?: string; homepage?: string }> = {};
      for (const s of todo) {
        tried.push(s.id);
        try {
          const res = await searchStations(s.name, { all: true });
          const norm = (u: string) => u.replace(/^https?:\/\//, '').replace(/\/+$/, '').toLowerCase();
          const hit =
            res.find((r) => norm(r.url) === norm(s.url)) ??
            res.find((r) => r.name.toLowerCase() === s.name.toLowerCase() && (r.logo || r.homepage)) ??
            res.find((r) => r.logo || r.homepage);
          if (hit) patch[s.id] = { logo: s.logo ?? hit.logo, homepage: s.homepage ?? hit.homepage };
        } catch {
          /* volgende keer opnieuw */
          tried.pop();
        }
      }
      try {
        localStorage.setItem('logoTried', JSON.stringify(tried));
      } catch {
        /* negeren */
      }
      if (!alive || !Object.keys(patch).length) return;
      const next = store.stations().map((s) => (s.kind === 'radio' && patch[s.id] ? { ...s, ...patch[s.id] } : s));
      updateStations(next);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations.length]);

  /* ---------- Opgeslagen zenders naar een betere stream (eens per 30 dagen per zender) ---------- */

  useEffect(() => {
    let checked: Record<string, number> = {};
    try {
      // '2': eenmalig alles opnieuw nalopen (21 nov 2026: zenders konden op een slechtere stream zijn gezet).
      checked = JSON.parse(localStorage.getItem('qualityChecked2') ?? '{}');
    } catch {
      /* leeg */
    }
    const due = stations.filter((s): s is RadioStation => s.kind === 'radio' && Date.now() - (checked[s.id] ?? 0) > 30 * 86_400_000);
    if (!due.length) return;
    let alive = true;
    (async () => {
      const better: Record<string, string> = {};
      for (const s of due) {
        if (!alive) return;
        try {
          const b = await betterStream(s);
          if (b) better[s.id] = b.url;
          checked[s.id] = Date.now();
        } catch {
          /* database even weg: volgende keer */
        }
      }
      try {
        localStorage.setItem('qualityChecked2', JSON.stringify(checked));
      } catch {
        /* negeren */
      }
      if (!alive || !Object.keys(better).length) return;
      updateStations(store.stations().map((s) => (s.kind === 'radio' && better[s.id] ? { ...s, url: better[s.id] } : s)));
      const names = stations.filter((s) => better[s.id]).map((s) => s.name);
      say(`Betere stream gevonden voor ${names.join(', ')}`);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations.length]);

  /* ---------- Kapotte stream? Automatisch een andere stream van dezelfde zender ---------- */

  const retried = useRef<Record<string, string[]>>({});
  const tryOtherStream = async (station: RadioStation, reason: string) => {
    const tried = (retried.current[station.id] ??= [station.url]);
    try {
      // Alleen echt dezelfde zender: alle kenmerkende woorden moeten overeenkomen
      // (anders wordt 'BBC Radio 6 Music' ineens 'BBC Radio 1').
      const words = (n: string) => n.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !['radio', 'fm', 'the'].includes(w));
      const need = words(station.name);
      // BBC: wereldwijde streams (/ww/) werken buiten het VK, /uk/ niet. Verder de hoogste kwaliteit eerst.
      const region = (r: { url: string }) => (/\/ww\//i.test(r.url) ? 1 : 0) - (/\/uk\//i.test(r.url) ? 1 : 0);
      const score = (r: { url: string; codec: string }) => (/MP3|AAC/.test(r.codec) ? 1 : 0) + (r.url.startsWith('https') ? 1 : 0);
      const alts = (await searchStations(station.name, { all: true }))
        .filter((r) => !tried.includes(r.url) && need.every((w) => words(r.name).includes(w)))
        .sort((a, b) => region(b) - region(a) || b.bitrate - a.bitrate || score(b) - score(a));
      const next = alts[0];
      if (!next || tried.length >= 4) {
        say(`${station.name} speelt niet af (${reason}). Er is geen andere werkende stream gevonden.`, 'err');
        return;
      }
      tried.push(next.url);
      say(`${station.name}: andere stream proberen…`);
      const fixed: RadioStation = { ...station, url: next.url, logo: station.logo ?? next.logo, homepage: station.homepage ?? next.homepage };
      await playStation(fixed);
      // Pas onthouden als hij na een minuut nog steeds goed speelt. Eerder werd een andere stream na één
      // mislukte meting meteen voorgoed opgeslagen, ook als het probleem tijdelijk was (wifi, tunnel).
      window.setTimeout(async () => {
        const cur = lastPlayed.current;
        if (store.lastStationId() !== station.id || cur?.kind !== 'radio' || cur.url !== fixed.url) return;
        const ok = phone.current.active ? phone.current.playing : (await wiim.status()).state === 'play';
        if (ok) updateStations(store.stations().map((s) => (s.id === station.id && s.kind === 'radio' ? { ...s, url: fixed.url, logo: s.logo ?? fixed.logo, homepage: s.homepage ?? fixed.homepage } : s)));
      }, 60_000);
    } catch {
      say(`${station.name} speelt niet af (${reason}).`, 'err');
    }
  };

  useEffect(() => {
    if (!phoneSt.error) return;
    const st = stations.find((s): s is RadioStation => s.kind === 'radio' && s.id === phoneSt.id);
    if (st) void tryOtherStream(st, phoneSt.error);
    else say(`Deze zender speelt niet af (${phoneSt.error}).`, 'err');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneSt.error]);

  /* ---------- Android-terugknop ---------- */

  useEffect(() => {
    if (!isNative) return;
    const sub = CapApp.addListener('backButton', () => {
      if (deviceOpen) return setDeviceOpen(false);
      if (playerOpen) return setPlayerOpen(false);
      if (tab === 'search' && searchBack.current?.()) return;
      if (tab === 'search' && searchFull) {
        setSearchFull(false);
        setSearchQ('');
        return;
      }
      if (tab === 'home' && mode === 'spotify' && backHandler.current?.()) return;
      if (tab !== 'home') setTab('home');
      else void CapApp.minimizeApp();
    });
    return () => void sub.then((s) => s.remove());
  }, [tab, mode, playerOpen, deviceOpen, searchFull]);

  /* ---------- Wat komt er hierna (Spotify) ---------- */

  useEffect(() => {
    if (!playerOpen || !loggedIn || status.source !== 'spotify') {
      setUpNext(null);
      return;
    }
    let alive = true;
    sp.upNext()
      .then((q) => alive && setUpNext(q))
      .catch(() => alive && setUpNext(null));
    return () => {
      alive = false;
    };
  }, [playerOpen, loggedIn, status.source, status.title]);

  /* ---------- Spotify: huidig nummer, opgeslagen?, en onthouden ---------- */

  useEffect(() => {
    if (!loggedIn || status.source !== 'spotify' || !status.title) {
      setSpotifyNow(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        // Alleen de bewaarde Spotify-status als die over dit nummer gaat: na even de Spotify-app
        // (of Thuis/Telefoon wisselen) is die oud, en dan bleven hoes en hartje op dat nummer hangen.
        const fresh = !lanMode && spState?.item?.name === status.title;
        const ps = fresh ? spState : await sp.playerState();
        const item = ps?.item;
        if (!item || !alive) return;
        // BitterFM-mix: het hartje gaat over de radioplaylist ('Gehoord'), niet over je likes.
        const saved = item.kind !== 'track' ? false : mix.inMix(item.name) ? await sp.heardHas(item.uri) : (await sp.savedState([item.uri]))[item.uri];
        if (alive) setSpotifyNow({ item, saved, contextUri: ps?.contextUri ?? null });
      } catch {
        /* geen extra info: dan geen hartje */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn, status.source, status.title, lanMode]);

  // Positie in Spotify bijhouden, zodat 'Verder luisteren' op de goede plek begint.
  useEffect(() => {
    if (status.source !== 'spotify' || !spotifyNow) return;
    const last: LastSpotify = { item: spotifyNow.item, contextUri: spotifyNow.contextUri, progressMs: status.positionMs };
    try {
      localStorage.setItem('lastSpotify', JSON.stringify(last));
    } catch {
      /* negeren */
    }
    setLastSpotify(last);
  }, [status.source, status.positionMs, spotifyNow]);

  /* ---------- Afspelen ---------- */

  const radioItems = (first: RadioStation) => {
    // De gekozen zender met precies deze stream (kan een proefstream zijn die nog niet is opgeslagen).
    const list = radios.some((s) => s.id === first.id) ? radios.map((s) => (s.id === first.id ? first : s)) : [first, ...radios];
    return {
      items: list.map((s) => {
        const api = onAirApi(s.name, s.url);
        return { id: s.id, url: s.url, title: s.name, artwork: https(s.logo) ?? siteIcon(s.homepage), apiType: api?.type ?? '', apiUrl: api?.url ?? '' };
      }),
      index: list.findIndex((s) => s.id === first.id),
    };
  };

  const playStation = async (s: Station, on: Output = output) => {
    setActiveId(s.id);
    lastPlayed.current = s;
    playStartedAt.current = Date.now();
    if (settings.mode !== s.kind) updateSettings({ mode: s.kind });
    store.saveLastStationId(s.id);
    try {
      // Iets anders gekozen: de mix niet meer laten meekijken (die verborg anders tot 30 min de WiiM-speler).
      void mix.stopEngine();
      // Thuis: de speler meteen op deze zender zetten, niet pas als de WiiM na een paar tellen omschakelt.
      if (lanMode && on === 'wiim') optimistic({ playing: true, source: s.kind === 'radio' ? 'radio' : 'spotify' }, 15000);
      if (s.kind === 'radio') {
        if (on === 'phone') {
          // Spotify op de telefoon eerst pauzeren; de plek wordt onthouden.
          if (!lanMode && spState?.playing) await sp.control.pause().catch(() => undefined);
          const { items, index } = radioItems(s);
          await phone.load(items, index);
        } else if (isNative) {
          if (phone.current.active || phone.current.id) await phone.stop();
          await wiim.playUrl(s.url, s.name);
          // Na een paar seconden controleren of de WiiM de stream echt afspeelt. Alleen als je intussen niet
          // al iets anders koos (anders zette deze controle de vorige zender terug), en pas na twee metingen.
          const stillThis = () => store.lastStationId() === s.id && lastPlayed.current?.kind === 'radio' && lastPlayed.current.url === s.url;
          const silent = async () => {
            const st = await wiim.status();
            return st.online && (st.source === 'radio' || st.source === 'idle') && st.state !== 'play' && st.state !== 'load';
          };
          window.setTimeout(async () => {
            if (!stillThis() || !(await silent())) return;
            await new Promise((r) => window.setTimeout(r, 6000));
            if (stillThis() && (await silent())) void tryOtherStream(s, 'geen geluid op de WiiM');
          }, 8000);
        } else {
          throw new Error('Radio op de WiiM kan alleen vanuit de Android-app. Op iPhone: kies Telefoon en stuur het via AirPlay naar de WiiM.');
        }
      } else {
        if (phone.current.active || phone.current.id) await phone.stop();
        await sp.playUri(s.uri, { output: on, wiimName });
      }
      // Zenders even hard laten klinken: volume op 'jouw volume + correctie van deze zender'.
      const target = levels.switchTo(s.kind === 'radio' ? s.id : 'spotify', volume);
      if (target != null && target !== volume) {
        setVolume(target);
        volumeTouched.current = Date.now();
        if (on === 'phone' && s.kind === 'radio') await phone.setVolume(target / 100).catch(() => undefined);
        else if (isNative) await wiim.setVolume(target).catch(() => undefined);
        else if (s.kind === 'spotify') await sp.control.volume(target).catch(() => undefined);
      }
      refreshSoon();
    } catch (e) {
      expect.current = null;
      refreshSoon();
      say((e as Error).message, 'err');
    }
  };

  /* ---------- BitterFM-zender: eigen reeks hele nummers via Spotify ---------- */

  const [mixBusy, setMixBusy] = useState(false);
  const playMix = async () => {
    if (!loggedIn) return say('Koppel eerst Spotify (Instellingen), dan kan BitterFM nummers kiezen.', 'err');
    if (mixBusy) return;
    setMixBusy(true);
    say('BitterFM kiest je nummers…');
    try {
      if (phone.current.active || phone.current.id) await phone.stop();
      await mix.playMix(dest);
      if (lanMode) optimistic({ playing: true, source: 'spotify' }, 15000);
      levels.switchTo('spotify', volume);
      refreshSoon();
    } catch (e) {
      say((e as Error).message, 'err');
    } finally {
      setMixBusy(false);
    }
  };

  // Leren: werd een BitterFM-nummer uitgeluisterd of overgeslagen? Alleen als de app het zag gebeuren.
  const mixTrack = useRef<{ uri: string; a: string; title: string; max: number; dur: number; seen: number } | null>(null);
  useEffect(() => {
    if (status.source !== 'spotify' || !status.title) return;
    const now = Date.now();
    const cur = mixTrack.current;
    if (cur && cur.title !== status.title) {
      if (now - cur.seen < 15000 && cur.dur > 0) {
        if (cur.max >= cur.dur * 0.7 || cur.dur - cur.max < 25000) mix.learn(cur.uri, cur.a, false);
        else if (cur.max < cur.dur * 0.5) mix.learn(cur.uri, cur.a, true);
      }
      mixTrack.current = null;
    }
    const hit = mixTrack.current ?? mix.inMix(status.title);
    if (hit) {
      if (!mixTrack.current) mix.markPlayed(hit.uri, hit.a);
      const c = mixTrack.current ?? { ...hit, title: status.title, max: 0, dur: 0, seen: now };
      c.max = Math.max(c.max, status.positionMs ?? 0);
      c.dur = status.durationMs || c.dur;
      c.seen = now;
      mixTrack.current = c;
    }
  }, [status.source, status.title, status.positionMs, status.durationMs]);
  const mixOn = status.source === 'spotify' && !!status.title && !!mix.inMix(status.title);
  // Jingles komen van het Android-deel; draait dat niet meer (na een update of herstart), dan weer aanzetten.
  useEffect(() => {
    if (mixOn && status.playing) void mix.ensureEngine(status.title, dest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixOn, status.playing, status.title, output]);

  // Als een echte zender: tussen twee nummers elk half uur een jingle, na het hele uur (als het aan staat)
  // het NOS-nieuws live van Radio 1, en na het laatste nummer zelf doordraaien. Alleen thuis op de WiiM (Android-app).
  const transitionBusy = useRef(false);
  const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
  const resumeMix = async (req: sp.PlayRequest) => {
    try {
      await sp.play(req, dest);
    } catch {
      await wait(2000);
      await sp.play(req, dest).catch(async (e) => {
        // Lukt het niet, dan stil op pauze (en niet een radiozender die vanzelf aangaat).
        await wiim.pause().catch(() => undefined);
        say((e as Error).message, 'err');
      });
    }
    refreshSoon();
  };
  const transition = async (title: string, brk: mix.Break | null) => {
    if (transitionBusy.current) return;
    transitionBusy.current = true;
    try {
      if (await mix.nativeRuns()) return;
      const st = await wiim.status();
      if (st.source !== 'spotify') return;
      const same = st.title === title;
      // Te laat (het volgende nummer loopt al een tijdje): deze keer overslaan.
      if (!same && st.positionMs > 4000) return;
      let uris = mix.mixFrom(same ? title : st.title, same);
      if (!uris.length) uris = await mix.buildMix();
      if (brk) {
        await wiim.playUrl(brk.url, brk.news ? 'NOS nieuws' : 'BitterFM');
        // Wachten tot de WiiM echt speelt (omschakelen van Spotify kost een paar seconden),
        // en dan tot de jingle klaar is. Niet op een vaste tijd: dan viel de jingle soms weg.
        const t0 = Date.now();
        let started = 0;
        for (;;) {
          await wait(300);
          const st2 = await wiim.status().catch(() => null);
          const now = Date.now();
          if (!started && st2?.state === 'play' && st2.source === 'radio') started = now;
          if (!started && now - t0 > 12_000) {
            say('De WiiM kon de jingle niet starten', 'err');
            break;
          }
          if (started && brk.news && now - started >= brk.ms) break;
          // Jingle helemaal laten uitklinken (Gijs 3 dec: slot werd afgekapt), pas dan Spotify.
          if (started && !brk.news && (st2?.state === 'stop' || (st2?.positionMs ?? 0) >= brk.ms - 300 || now - started > brk.ms + 1000)) break;
          if (now - t0 > brk.ms + 20_000) break;
        }
        mix.breakDone(brk);
        // Tijdens het nieuws zelf iets anders gekozen? Dan niet terugschakelen.
        if (brk.news && (await wiim.status()).source !== 'radio') return;
      }
      await resumeMix({ uris });
    } catch {
      /* niet gelukt: de mix speelt gewoon door zonder jingle */
    } finally {
      transitionBusy.current = false;
    }
  };
  useEffect(() => {
    if (!lanMode || !mixOn || !status.playing || !status.durationMs || transitionBusy.current) return;
    const left = status.durationMs - status.positionMs - (Date.now() - (status.fetchedAt || Date.now()));
    if (left > 20_000 || left < 1000) return;
    // Nieuws (als het aan staat): het eerste nummer dat na het hele uur afloopt, daarna NOS live via Radio 1.
    const brk = (settings.mixNews ? mix.newsBreak(Date.now() + left) : null) ?? mix.nextBreak(settings.updateUrl, Date.now() + left);
    const last = mix.mixFrom(status.title, true).length === 0;
    if (!brk && !last) return;
    const title = status.title;
    // Iets voor het einde al wisselen: de WiiM heeft een paar seconden nodig om de jingle te laden.
    const t = window.setTimeout(() => void transition(title, brk), Math.max(0, left - (brk ? 1500 : 600)));
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanMode, mixOn, status.playing, status.title, status.positionMs, status.durationMs]);

  const resumeSpotify = async () => {
    const last = lastSpotify;
    if (!last) return;
    try {
      if (phone.current.active || phone.current.id) await phone.stop();
      levels.switchTo('spotify', volume);
      const { item, contextUri, progressMs } = last;
      await sp.play(
        contextUri && !contextUri.startsWith('spotify:artist:')
          ? { contextUri, offsetUri: item.uri, positionMs: progressMs }
          : { uris: [item.uri], positionMs: progressMs },
        dest,
      );
      refreshSoon();
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  /** Wisselen tussen thuis en telefoon; wat er speelt gaat mee. */
  const switchOutput = async (next: Output) => {
    if (next === output) return;
    const wasPlaying = status.playing;
    const source = status.source;
    const station = stations.find((s) => s.id === activeId);
    updateSettings({ output: next });
    say(next === 'phone' ? 'Speelt nu op deze telefoon' : 'Speelt nu thuis op de WiiM');
    if (!wasPlaying && !(source === 'spotify' && mix.inMix(status.title))) return;
    try {
      if (source === 'spotify' && mix.inMix(status.title)) {
        // BitterFM-mix: verder vanaf hetzelfde nummer op het andere apparaat, met jingles daar.
        const pos = (status.positionMs ?? 0) + (Date.now() - (status.fetchedAt || Date.now()));
        if (!(await mix.moveMix(status.title, pos, { output: next, wiimName }))) await sp.transfer({ output: next, wiimName });
      } else if (source === 'spotify') {
        await sp.transfer({ output: next, wiimName });
      } else if (source === 'radio' && station?.kind === 'radio') {
        if (output === 'phone') await phone.stop();
        else if (isNative) await wiim.pause();
        await playStation(station, next);
      }
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  /* ---------- Bediening, afhankelijk van waar het speelt ---------- */

  const controls = {
    async toggle() {
      if (phoneRadioActive) return status.playing ? phone.pause() : phone.play();
      if (status.source === 'idle') {
        if (mode === 'spotify' && lastSpotify) return resumeSpotify();
        const st = stations.find((s) => s.id === activeId) ?? radios[0];
        return st ? playStation(st) : undefined;
      }
      if (lanMode) return status.playing ? wiim.pause() : wiim.play();
      if (status.source === 'spotify') return status.playing ? sp.control.pause() : sp.control.resume();
    },
    async next() {
      if (phoneRadioActive) return phone.next();
      if (lanMode) return wiim.next();
      return sp.control.next();
    },
    async prev() {
      if (phoneRadioActive) return phone.prev();
      if (lanMode) return wiim.prev();
      return sp.control.prev();
    },
    async seek(ms: number) {
      if (status.source === 'spotify' && loggedIn) return sp.control.seek(ms);
      if (lanMode) return wiim.seek(ms / 1000);
    },
    async volume(v: number) {
      if (phoneRadioActive) return phone.setVolume(v / 100);
      if (lanMode) return wiim.setVolume(v);
      if (status.source === 'spotify') return sp.control.volume(v);
    },
  };

  const act = (fn: () => Promise<unknown> | undefined) => async () => {
    try {
      await fn();
      refreshSoon();
    } catch (e) {
      expect.current = null;
      refreshSoon();
      say((e as Error).message, 'err');
    }
  };

  const togglePlay = act(() => {
    // Knop meteen omzetten; de WiiM/Spotify volgt een paar tellen later.
    if (!phoneRadioActive && status.source !== 'idle') optimistic({ playing: !status.playing }, 6000);
    return controls.toggle();
  });
  const next = act(() => controls.next());
  const prev = act(() => controls.prev());

  const seek = async (ms: number) => {
    setWiimStatus((s) => ({ ...s, positionMs: ms, fetchedAt: Date.now() }));
    setSpState((s) => (s ? { ...s, progressMs: ms } : s));
    try {
      await controls.seek(ms);
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  const setVol = (raw: number) => {
    const v = Math.max(0, Math.min(100, Math.round(raw)));
    setVolume(v);
    levels.learn(v);
    volumeTouched.current = Date.now();
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => void controls.volume(v)?.catch(() => undefined), 150);
  };

  // Radio-hartje: gevuld zolang het nummer echt in de radioplaylist staat.
  const radioKey = `${status.title}|${status.artist}`;
  const [radioTrack, setRadioTrack] = useState<{ key: string; uri?: string }>({ key: '' });
  const [, setHeardTick] = useState(0);
  useEffect(() => sp.onHeardChange(() => setHeardTick((n) => n + 1)), []);
  // Spotify-sleutels gelijk houden met het Android-deel (BitterFM-mix op de telefoon, NATIVE_API 70).
  useEffect(() => void sp.syncTokens(), []);
  useEffect(() => {
    if (!loggedIn || status.source !== 'radio' || !status.title) return;
    let alive = true;
    const key = radioKey;
    sp.heardTrack(status.title, status.artist)
      .then((t) => alive && setRadioTrack({ key, uri: t?.uri }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radioKey, loggedIn, status.source]);
  const radioUri = radioTrack.key === radioKey ? radioTrack.uri : undefined;
  const radioHearted = !!radioUri && sp.isHeard(radioUri);
  const heart = async () => {
    if (spotifyNow) {
      const { item, saved } = spotifyNow;
      setSpotifyNow({ ...spotifyNow, saved: !saved });
      try {
        if (mix.inMix(item.name)) {
          if (saved) await sp.unsaveHeard(item.uri);
          else await sp.addHeardUri(item.uri);
          return say(saved ? `“${item.name}” uit ${sp.heardName()} gehaald` : `“${item.name}” staat in ${sp.heardName()}`);
        }
        await sp.setSaved(item.uri, !saved);
        say(saved ? `“${item.name}” verwijderd uit je opgeslagen nummers` : `“${item.name}” opgeslagen en in ${sp.heardName()}`);
      } catch (e) {
        setSpotifyNow({ ...spotifyNow, saved });
        say((e as Error).message, 'err');
      }
      return;
    }
    try {
      if (!loggedIn) return say('Koppel eerst Spotify bij Instellingen', 'err');
      if (radioHearted && radioUri) {
        await sp.unsaveHeard(radioUri);
        return say(`“${status.title}” uit ${sp.heardName()} gehaald`);
      }
      const t = await sp.saveHeard(status.title, status.artist);
      setRadioTrack({ key: radioKey, uri: t.uri });
      say(`“${t.name}” staat in ${sp.heardName()}`);
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  /* ---------- Voorkeuzes en favorieten ---------- */

  const toggleSpotifyPin = (item: sp.Item) => {
    const exists = stations.find((s) => s.kind === 'spotify' && s.uri === item.uri);
    if (exists) updateStations(stations.filter((s) => s !== exists));
    else updateStations([...stations, { kind: 'spotify', id: `sp-${item.id}`, name: item.name, uri: item.uri, image: item.image }]);
  };

  const toggleRadioPin = (r: RadioResult) => {
    const exists = stations.find((s) => s.kind === 'radio' && s.url === r.url);
    if (exists) updateStations(stations.filter((s) => s !== exists));
    else {
      updateStations([...stations, { kind: 'radio', id: `rb-${r.id}`, name: r.name, url: r.url, logo: r.logo, homepage: r.homepage }]);
      say(`${r.name} staat op toets ${radios.length + 1}`);
    }
  };

  const moveStation = (id: string, dir: -1 | 1) => {
    // Verplaatsen binnen de radiozenders, Spotify-favorieten blijven op hun plek.
    const list = [...stations];
    const ids = radios.map((s) => s.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    const a = list.findIndex((s) => s.id === ids[i]);
    const b = list.findIndex((s) => s.id === ids[j]);
    [list[a], list[b]] = [list[b], list[a]];
    updateStations(list);
  };

  const openSearch = (f: Filter) => {
    setFilter(f);
    setTab('search');
  };

  /* ---------- Weergave ---------- */

  // Eerder gedraaid: voor elke zender die speelt (favoriet of niet).
  // Alleen echte nummers (met artiest) en nooit een zendernaam; net gewisseld = nog niet opslaan.
  const [played, setPlayed] = useState<Played[]>([]);
  const favId = radioNow?.kind === 'radio' ? radioNow.id : null;
  const lastFav = useRef<string | null>(null);
  const radioNames = [...radios.map((r) => r.name), radioNow?.name ?? ''].map((n) => n.trim().toLowerCase()).join('\n');
  useEffect(() => {
    const switched = lastFav.current !== favId;
    lastFav.current = favId;
    if (!favId) return setPlayed([]);
    const names = new Set(radioNames.split('\n'));
    const isSong = (t: string, a: string) => !!t && !!a && !names.has(t.toLowerCase()) && !names.has(a.toLowerCase());
    const t = status.title?.trim() ?? '';
    const a = status.artist?.trim() ?? '';
    const list = !switched && isSong(t, a) ? recordPlayed(favId, t, a) : getPlayed(favId);
    setPlayed(list.filter((x) => isSong(x.title, x.artist)));
  }, [favId, radioNames, status.title, status.artist]);

  const active = stations.find((s) => s.id === activeId);
  const sourceLabel =
    status.source === 'radio' && active?.kind === 'radio'
      ? active.name
      : status.source === 'spotify' && !lanMode && spState?.deviceName
        ? `Spotify op ${spState.deviceName}`
        : SOURCE_LABEL[status.source];

  let dMain: string;
  let dLeft: string;
  let dRight: string | undefined;
  let dArtist: string | undefined;
  if (!status.online) {
    dMain = 'Geen WiiM';
    dLeft = `Zoeken op ${settings.wiimHost}`;
  } else if (phoneRadioActive && phoneSt.buffering && !phoneSt.playing) {
    dMain = active?.name ?? 'Radio';
    dLeft = 'Verbinden…';
  } else if (status.title) {
    dMain = status.title;
    dArtist = status.artist;
    dLeft = sourceLabel;
    dRight = status.source === 'radio' ? 'LIVE' : status.quality;
  } else if (status.source === 'idle') {
    dMain = 'Stand-by';
    dLeft = output === 'phone' ? 'Telefoon' : wiimName ?? 'Thuis';
  } else {
    dMain = active?.name ?? sourceLabel;
    dLeft = sourceLabel;
    dRight = status.source === 'radio' ? 'LIVE' : undefined;
  }

  const artwork = status.artUrl ?? (active?.kind === 'spotify' ? active.image : active?.logo);
  // Op iPhone kan radio niet naar de WiiM: Thuis dan uitgrijzen.
  const thuisOff = !isNative && status.source === 'radio' && output !== 'wiim';
  const outputs = (isNative || webWiim ? ['wiim', 'phone'] : ['phone']) as Output[];
  const pickOutput = (id: Output) => {
    if (id === 'wiim' && thuisOff) {
      say('Radio op de WiiM kan alleen vanuit de Android-app. Kies Telefoon en stuur het via AirPlay naar de WiiM.', 'err');
      return false;
    }
    void switchOutput(id);
    return true;
  };
  const canHeartRadio = status.online && status.source === 'radio' && !!status.title;
  const canHeartSpotify = status.online && !!spotifyNow && spotifyNow.item.kind === 'track';

  const nowInfo: NowInfo = {
    title: status.title || active?.name || (status.online ? SOURCE_LABEL[status.source] : 'WiiM niet bereikbaar'),
    // Overal dezelfde opbouw als de Android-melding: titel, daaronder 'Artiest · Zender'.
    artist: status.source === 'radio' && status.title ? [status.artist, sourceLabel].filter(Boolean).join(' · ') : status.artist,
    album: status.album,
    art:
      status.source === 'spotify'
        ? (status.artUrl ?? (spotifyNow?.item.name === status.title ? spotifyNow.item.image : undefined))
        : status.source === 'radio' && active?.kind === 'radio'
          ? (logoSources(active)[0] ?? status.artUrl)
          : artwork,
    fallbacks: status.source === 'radio' && active?.kind === 'radio' ? logoSources(active).slice(1) : undefined,
    source: sourceLabel,
    quality: status.source === 'radio' ? 'LIVE' : status.quality,
    // Geen logo? Dan de beginletters van de zender, zoals 'PR' voor Pinguin Radio.
    glyph:
      status.source === 'spotify'
        ? '◉'
        : monogram(active?.name ?? ''),
  };
  const heartProps =
    canHeartRadio || canHeartSpotify
      ? {
          filled: canHeartSpotify ? !!spotifyNow?.saved : radioHearted,
          label: canHeartSpotify
            ? spotifyNow?.saved
              ? 'Niet meer opslaan in je nummers'
              : 'Opslaan in je nummers'
            : radioHearted
              ? `Uit ${sp.heardName()} halen`
              : `Bewaar in ${sp.heardName()}`,
          onClick: heart,
        }
      : null;
  // BitterFM-mix: 'nooit meer deze artiest', meteen door naar het volgende nummer zonder die artiest.
  const banProps =
    mixOn && status.artist
      ? {
          label: `${status.artist.split(',')[0].trim()} nooit meer`,
          src: mix.sourceOf(status.title) ?? undefined,
          onClick: async () => {
            const a = status.artist.split(',')[0].trim();
            mix.blockArtist(a);
            say(`${a} komt nooit meer in BitterFM`);
            const rest = mix.mixFrom(status.title, true);
            await resumeMix({ uris: rest.length ? rest : await mix.buildMix() });
          },
        }
      : undefined;
  const showMini = status.online && status.source !== 'idle';
  // Tijdens schermvullend zoeken geen speler onderin; op een artiest/album weer wel (dan zie je wat je aanzette).
  const dockMini = showMini && !(tab === 'search' && searchFull && searchDepth === 0);
  const spotifyPlayingNow = status.source === 'spotify' && status.playing;

  const deviceName = output === 'phone' ? 'Deze telefoon' : wiimName ?? 'Woonkamer';
  const onSpotifyPlayed = () => {
    levels.switchTo('spotify', volume);
    if (phone.current.active) void phone.stop();
    if (mode !== 'spotify') updateSettings({ mode: 'spotify' });
    refreshSoon();
  };
  // Artiest van wat er speelt (ook radio) opzoeken op Spotify en die pagina openen.
  const openArtist = async (raw: string) => {
    const name = raw.split(/\s+(?:feat\.?|ft\.?|featuring|x|&|vs\.?)\s+|,\s*/i)[0].trim();
    if (!name) return;
    try {
      const found = await sp.searchType(name, 'artist');
      const n = (x: string) => x.toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
      const a = found.find((x) => n(x.name) === n(name)) ?? found[0];
      if (!a) return say(`${name} niet gevonden op Spotify`, 'err');
      setPlayerOpen(false);
      setFilter('spotify');
      setSearchQ(a.name);
      setOpenReq(a);
      setTab('search');
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };
  const spotifyFavs = stations.filter((s): s is Station & { kind: 'spotify' } => s.kind === 'spotify');

  return (
    <div className={`app ${dockMini ? 'has-mini' : ''}`}>
      {/* Home blijft geladen, zodat de Spotify-bibliotheek niet steeds opnieuw begint. */}
      <main className="page" hidden={tab !== 'home'}>
          <header className="page-head">
            <h1 className="brand">
              <img className="brand-logo" src={logo} alt="BitterFM" />
            </h1>
            <div className="head-right">
              {/* Begroetingsregel weg (ruimte); Vondsten staat nu klein in de kop. */}
              {isVriend() && (
                <button className="vondsten-link" onClick={() => setVondsten(true)} aria-label="Pinguin-vondsten openen">
                  🐧{vondstenNew && <i className="vondsten-dot" aria-label="nieuw" />}
                </button>
              )}
              <div className="sw" role="radiogroup" aria-label="Afspelen op">
                {(
                  [
                    ['wiim', 'Thuis'],
                    ['phone', 'Telefoon'],
                  ] as [Output, string][]
                )
                  .filter(([id]) => outputs.includes(id))
                  .map(([id, label]) => (
                  <button
                    key={id}
                    role="radio"
                    aria-checked={output === id}
                    aria-disabled={id === 'wiim' && thuisOff}
                    className={`${output === id ? 'on' : ''} ${id === 'wiim' && thuisOff ? 'off' : ''}`}
                    onClick={() => pickOutput(id)}
                  >
                    <i aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </header>

          <p className="greeting">Draait door, ook als jij stopt</p>

          {/* Speelt er iets, dan staat dat al in de speler onderin; Display alleen bij stand-by of geen WiiM. */}
          {!showMini && <Display main={dMain} artist={dArtist} left={dLeft} right={dRight} online={status.online} />}

          {heard && Date.now() - heard.at < 15 * 60_000 && (
            <div className="heard" role="status">
              <span className="heard-label">Herkend</span>
              <span className="heard-text">
                <span className="heard-title">{heard.title}</span>
                {heard.artist && <span className="heard-artist">{heard.artist}</span>}
              </span>
              <button className={`mini-heart ${heardSaved ? 'on' : ''}`} onClick={saveHeardSong} aria-label={`Bewaar in ${sp.heardName()}`}>
                <HeartIcon filled={heardSaved} />
              </button>
            </div>
          )}

          <div className="sw wide" role="radiogroup" aria-label="Luisteren naar">
            {(
              [
                ['radio', 'Radio', ''],
                ['spotify', 'Spotify', 'g'],
              ] as [Mode, string, string][]
            ).map(([id, label, cls]) => (
              <button key={id} role="radio" aria-checked={mode === id} className={`${mode === id ? 'on' : ''} ${cls}`} onClick={() => updateSettings({ mode: id })}>
                <i aria-hidden />
                {label}
              </button>
            ))}
          </div>

          {mode === 'radio' && (
            <Presets
              stations={radios}
              activeId={status.source === 'radio' ? activeId : null}
              playing={status.playing}
              onPlay={(s) => void playStation(s)}
              onAdd={() => openSearch('radio')}
              onMove={moveStation}
              onRemove={(id) => updateStations(stations.filter((s) => s.id !== id))}
              mix={loggedIn ? { on: mixOn && status.playing, busy: mixBusy, play: () => void playMix() } : undefined}
            />
          )}

          {/* Spotify: de bibliotheek, met verder luisteren en favorieten erboven. */}
          <div hidden={mode !== 'spotify'}>
            <SpotifyView
              active={tab === 'home' && mode === 'spotify'}
              loggedIn={loggedIn}
              hasClientId={!!settings.spotifyClientId}
              dest={dest}
              stations={stations}
              onTogglePin={toggleSpotifyPin}
              onGoSettings={() => setTab('settings')}
              onPlayed={onSpotifyPlayed}
              say={say}
              registerBack={registerBack}
              header={
                <>
                  {lastSpotify && !spotifyPlayingNow && (
                    <section className="block">
                      <h2 className="sec">
                        <i className="lamp g" aria-hidden />
                        Verder luisteren
                      </h2>
                      <button className="resume" onClick={resumeSpotify} aria-label={`Verder met ${lastSpotify.item.name}`}>
                        {lastSpotify.item.image ? <img className="resume-art" src={lastSpotify.item.image} alt="" /> : <span className="resume-art" />}
                        <span className="resume-text">
                          <span className="resume-title">{lastSpotify.item.name}</span>
                          <span className="resume-sub">{lastSpotify.item.subtitle}</span>
                        </span>
                        <span className="resume-play" aria-hidden>
                          ▶
                        </span>
                      </button>
                    </section>
                  )}

                  <section className="block">
                    <h2 className="sec">
                      <i className="lamp g" aria-hidden />
                      Spotify-favorieten
                    </h2>
                    {/* BitterFM-mix staat als eerste tegel in hetzelfde rooster als je favorieten. */}
                    {(loggedIn || spotifyFavs.length > 0) && (
                      <div className="quick">
                        {loggedIn && (
                          <button className={`quick-item ${mixOn ? 'on' : ''}`} onClick={() => void playMix()} disabled={mixBusy}>
                            <img src="/icon-192.png" alt="" className="mix-logo" />
                            <span>{mixBusy ? 'Even kiezen…' : 'BitterFM-mix'}</span>
                          </button>
                        )}
                        {spotifyFavs.map((f) => (
                          <button key={f.id} className={`quick-item ${f.id === activeId && status.source === 'spotify' ? 'on' : ''}`} onClick={() => void playStation(f)}>
                            {f.image ? <img src={f.image} alt="" loading="lazy" /> : <span className="quick-blank" />}
                            <span>{f.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {spotifyFavs.length === 0 && (
                      <button className="empty-cta" onClick={() => openSearch('spotify')}>
                        Zoek een playlist of album en tik op ☆ om hem hier te zetten.
                      </button>
                    )}
                  </section>
                </>
              }
            />
          </div>
      </main>

      {tab === 'search' && (
        <div className="page">
          <header className="page-head" hidden={searchDepth > 0 || searchFull}>
            <h1>Zoeken</h1>
          </header>
          <SearchView
            hideBar={searchDepth > 0}
            canRecent={loggedIn}
            onPickRecent={(it) => {
              setSearchQ(it.kind === 'track' ? `${it.name} ${it.artistName ?? ''}`.trim() : it.name);
              setOpenReq(it);
            }}
            full={searchFull}
            onFull={(on) => {
              setSearchFull(on);
              if (!on) setSearchQ('');
            }}
            filter={filter}
            onFilter={setFilter}
            query={searchQ}
            onQuery={setSearchQ}
            stations={stations}
            onPlayRadio={(r) => void playStation({ kind: 'radio', id: `rb-${r.id}`, name: r.name, url: r.url, logo: r.logo, homepage: r.homepage })}
            onToggleRadioPin={toggleRadioPin}
            spotify={
              loggedIn ? (
                <SpotifyView
                  active
                  loggedIn={loggedIn}
                  hasClientId={!!settings.spotifyClientId}
                  dest={dest}
                  stations={stations}
                  onTogglePin={toggleSpotifyPin}
                  onGoSettings={() => setTab('settings')}
                  onPlayed={onSpotifyPlayed}
                  say={say}
                  registerBack={registerSearchBack}
                  onDepth={setSearchDepth}
                  openItem={openReq}
                  onItemOpened={() => setOpenReq(null)}
                  query={searchQ}
                />
              ) : (
                <p className="hint">Koppel Spotify bij Instellingen om ook in Spotify te zoeken.</p>
              )
            }
          />
        </div>
      )}

      {tab === 'settings' && (
        <div className="page">
          <header className="page-head">
            <h1>Instellingen</h1>
          </header>
          <SettingsView
            settings={settings}
            stations={stations}
            loggedIn={loggedIn}
            onSettings={updateSettings}
            onStations={updateStations}
            onLoggedOut={() => setLoggedIn(false)}
            dest={dest}
          />
        </div>
      )}

      {/* Onderin vast: speler + menu, zoals in Spotify. Niets valt over de inhoud. */}
      <div className="dock">
        {dockMini && (
          <MiniPlayer
            status={status}
            info={nowInfo}
            device={deviceName}
            heart={heartProps}
            onOpen={() => setPlayerOpen(true)}
            onToggle={togglePlay}
            onDevice={() => setDeviceOpen(true)}
            deviceIcon={<Icon name={output === 'phone' ? 'phone' : 'speaker'} />}
          />
        )}
        <nav className="nav" aria-label="Menu">
          {(
            [
              ['home', 'Home', 'home'],
              ['search', 'Zoeken', 'search'],
              ['settings', 'Instellingen', 'gear'],
            ] as [Tab, string, IconName][]
          ).map(([id, label, icon]) => (
            <button key={id} className={`nav-btn ${tab === id ? 'on' : ''}`} onClick={() => setTab(id)} aria-current={tab === id}>
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </nav>
      </div>

      {playerOpen && (
        <PlayerSheet
          status={status}
          info={nowInfo}
          volume={volume}
          heart={heartProps}
          ban={banProps}
          upNext={upNext}
          played={favId ? played : null}
          device={deviceName}
          onDevice={() => setDeviceOpen(true)}
          eq={lanMode && status.online ? <EqPanel wiim={wiim} /> : undefined}
          onClose={() => setPlayerOpen(false)}
          onToggle={togglePlay}
          onPrev={prev}
          onNext={next}
          onSeek={seek}
          onVolume={setVol}
          onArtist={loggedIn ? () => void openArtist(nowInfo.artist) : undefined}
        />
      )}

      {deviceOpen && (
        <div className="scrim" onClick={() => setDeviceOpen(false)}>
          <div className="devices" role="dialog" aria-label="Afspelen op" onClick={(e) => e.stopPropagation()}>
            <h2>Afspelen op</h2>
            <p className="hint">De muziek gaat gewoon door.</p>
            {(
              [
                ['wiim', wiimName ?? 'Woonkamer', 'WiiM Pro Plus', 'speaker'],
                ['phone', 'Deze telefoon', 'Speaker, oortjes of bluetooth (auto)', 'phone'],
              ] as [Output, string, string, IconName][]
            )
              .filter(([id]) => outputs.includes(id))
              .map(([id, name, sub, icon]) => (
              <button
                key={id}
                className={`device ${output === id ? 'on' : ''} ${id === 'wiim' && thuisOff ? 'off' : ''}`}
                aria-disabled={id === 'wiim' && thuisOff}
                onClick={() => {
                  if (pickOutput(id)) setDeviceOpen(false);
                }}
                aria-pressed={output === id}
              >
                <Icon name={icon} />
                <span className="row-text">
                  <span className="row-title">{name}</span>
                  <span className="row-sub">{sub}</span>
                </span>
                {output === id && <i className="lamp" aria-hidden />}
              </button>
            ))}
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.tone}`} role="status">
          {toast.text}
        </div>
      )}
      {vondsten && <Vondsten onClose={() => setVondsten(false)} />}
    </div>
  );
}

type IconName = 'home' | 'search' | 'gear' | 'speaker' | 'phone';

/** Eenvoudige lijn-iconen, zelf getekend zodat er geen extra pakket nodig is. */
export function Icon({ name }: { name: IconName }) {
  const p: Record<IconName, React.ReactNode> = {
    home: <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="M16 16l4.5 4.5" />
      </>
    ),
    gear: (
      <path
        fill="currentColor"
        stroke="none"
        fillRule="evenodd"
        d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7 7 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.47.47 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"
      />
    ),
    speaker: (
      <>
        <rect x="6" y="3" width="12" height="18" rx="2" />
        <circle cx="12" cy="14" r="3.5" />
        <circle cx="12" cy="7" r="1" />
      </>
    ),
    phone: (
      <>
        <rect x="7" y="2.5" width="10" height="19" rx="2" />
        <path d="M11 18.5h2" />
      </>
    ),
  };
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {p[name]}
    </svg>
  );
}
