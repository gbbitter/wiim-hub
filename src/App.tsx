import { App as CapApp } from '@capacitor/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DialWindow } from './components/DialWindow';
import { Knob } from './components/Knob';
import { MiniPlayer, PlayerSheet, ProgressLine, type NowInfo } from './components/Player';
import { RadioView } from './components/RadioView';
import { SettingsView } from './components/SettingsView';
import { SpotifyView } from './components/SpotifyView';
import { isNative } from './lib/native';
import { phone, type PhoneState } from './lib/phone';
import type { RadioResult } from './lib/radio';
import * as sp from './lib/spotify';
import * as upd from './lib/update';
import { store, type Settings, type Station } from './lib/store';
import { Wiim, type Source, type WiimStatus } from './lib/wiim';

type Tab = 'tune' | 'spotify' | 'radio' | 'settings';
type Output = Settings['output'];

const STEP = 40; // graden draaien per zender
const VOL_MIN = -135;
const VOL_MAX = 135;

const SOURCE_LABEL: Record<Source, string> = {
  spotify: 'Spotify Connect',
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

export function App() {
  const [settings, setSettings] = useState<Settings>(store.settings);
  const [stations, setStations] = useState<Station[]>(store.stations);
  const [loggedIn, setLoggedIn] = useState(sp.isLoggedIn());
  const [tab, setTab] = useState<Tab>('tune');
  const [wiimStatus, setWiimStatus] = useState<WiimStatus>(EMPTY_STATUS);
  const [spState, setSpState] = useState<sp.PlayerState | null>(null);
  const [phoneSt, setPhoneSt] = useState<PhoneState>(phone.current);
  const [wiimName, setWiimName] = useState<string>();
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  const initialIndex = Math.max(0, stations.findIndex((s) => s.id === store.lastStationId()));
  const [position, setPosition] = useState(initialIndex);
  const [activeId, setActiveId] = useState<string | null>(store.lastStationId());
  const [turning, setTurning] = useState(false);
  const [volume, setVolume] = useState(0);
  const volumeTouched = useRef(0);
  const volumeTimer = useRef<number | undefined>(undefined);
  const lastDetent = useRef(initialIndex);
  const backHandler = useRef<(() => boolean) | null>(null);
  const registerBack = useCallback((fn: (() => boolean) | null) => {
    backHandler.current = fn;
  }, []);
  /** Het nummer dat Spotify nu afspeelt, en of het is opgeslagen. */
  const [spotifyNow, setSpotifyNow] = useState<{ item: sp.Item; saved: boolean } | null>(null);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [upNext, setUpNext] = useState<sp.Item[] | null>(null);

  const output: Output = settings.output;
  const wiim = useMemo(() => new Wiim(settings.wiimHost), [settings.wiimHost]);
  /** De WiiM rechtstreeks via het thuisnetwerk aansturen (alleen in de Android-app). */
  const lanMode = isNative && output === 'wiim';
  const dest: sp.Dest = useMemo(() => ({ output, wiimName }), [output, wiimName]);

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
    setPosition((p) => Math.min(p, Math.max(0, list.length - 1)));
  };

  /* ---------- Spotify-login opvangen ---------- */

  useEffect(
    () =>
      sp.listenForLogin((err) => {
        if (err) say(err.message, 'err');
        else {
          setLoggedIn(true);
          say('Spotify gekoppeld');
          setTab('spotify');
        }
      }),
    [say],
  );

  /* ---------- Bij het opstarten even kijken of er een update is ---------- */

  useEffect(() => {
    if (!isNative) return;
    upd
      .check(store.settings().updateUrl)
      .then((c) => {
        if (c.state === 'available') say('Er staat een nieuwe versie klaar. Ga naar Instellingen om bij te werken.');
        if (c.state === 'needs-app') say('Er is een nieuwe app-versie. Ga naar Instellingen om hem te downloaden.');
      })
      .catch(() => undefined);
  }, [say]);

  /* ---------- Telefoonspeler volgen ---------- */

  useEffect(() => phone.subscribe(setPhoneSt), []);

  // Stuurknoppen in de auto wisselen van zender: laat de knop meedraaien.
  useEffect(() => {
    if (!phoneSt.id || turning) return;
    const i = stations.findIndex((s) => s.id === phoneSt.id);
    if (i >= 0) {
      setActiveId(phoneSt.id);
      setPosition(i);
      lastDetent.current = i;
      store.saveLastStationId(phoneSt.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneSt.id]);

  /* ---------- Status bijhouden ---------- */

  const phoneRadioActive = output === 'phone' && phoneSt.active;

  const poll = useCallback(async () => {
    if (document.hidden) return;
    if (lanMode) {
      const s = await wiim.status();
      setWiimStatus(s);
      if (s.online && Date.now() - volumeTouched.current > 2000) setVolume(s.volume);
      return;
    }
    if (phoneRadioActive || !loggedIn) return;
    try {
      const s = await sp.playerState();
      setSpState(s);
      if (s?.volume != null && Date.now() - volumeTouched.current > 2000) setVolume(s.volume);
    } catch {
      /* geen Spotify-status: niets tonen */
    }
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
    const onVis = () => void poll();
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
  const status: WiimStatus = useMemo(() => {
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

  const refreshSoon = useCallback(() => window.setTimeout(() => void poll(), 1200), [poll]);

  /* ---------- Android-terugknop ---------- */

  useEffect(() => {
    if (!isNative) return;
    const sub = CapApp.addListener('backButton', () => {
      if (playerOpen) {
        setPlayerOpen(false);
        return;
      }
      if (backHandler.current?.()) return;
      if (tab !== 'tune') setTab('tune');
      else void CapApp.minimizeApp();
    });
    return () => void sub.then((s) => s.remove());
  }, [tab, playerOpen]);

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

  /* ---------- Spotify: huidig nummer + opgeslagen? ---------- */

  useEffect(() => {
    if (!loggedIn || status.source !== 'spotify' || !status.title) {
      setSpotifyNow(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const item = spState?.item ?? (await sp.currentItem());
        if (!item || !alive) return;
        const saved = item.kind === 'track' ? (await sp.savedState([item.uri]))[item.uri] : false;
        if (alive) setSpotifyNow({ item, saved });
      } catch {
        /* geen extra info: dan geen hartje */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn, status.source, status.title]);

  /* ---------- Afspelen ---------- */

  const radioItems = (first: Station & { kind: 'radio' }) => {
    const onKnob = stations.filter((s): s is Station & { kind: 'radio' } => s.kind === 'radio');
    const list = onKnob.some((s) => s.id === first.id) ? onKnob : [first, ...onKnob];
    return {
      items: list.map((s) => ({ id: s.id, url: s.url, title: s.name, artwork: s.logo })),
      index: list.findIndex((s) => s.id === first.id),
    };
  };

  const playStation = useCallback(
    async (s: Station, on: Output = output) => {
      setActiveId(s.id);
      store.saveLastStationId(s.id);
      try {
        if (s.kind === 'radio') {
          if (on === 'phone') {
            const { items, index } = radioItems(s);
            await phone.load(items, index);
          } else if (isNative) {
            if (phone.current.active) await phone.stop();
            await wiim.playUrl(s.url);
          } else {
            throw new Error('Radio op de WiiM kan alleen vanuit de Android-app. Op iPhone: kies Telefoon en stuur het via AirPlay naar de WiiM.');
          }
        } else {
          if (on === 'phone' && phone.current.active) await phone.stop();
          await sp.playUri(s.uri, { output: on, wiimName });
        }
        refreshSoon();
      } catch (e) {
        say((e as Error).message, 'err');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [output, wiim, wiimName, say, refreshSoon, stations],
  );

  const tuneTo = (index: number) => {
    if (!stations.length) return;
    const i = Math.max(0, Math.min(stations.length - 1, index));
    setPosition(i);
    lastDetent.current = i;
    if (stations[i].id !== activeId || !status.playing) void playStation(stations[i]);
  };

  /** Wisselen tussen thuis en telefoon; wat er speelt gaat mee. */
  const switchOutput = async (next: Output) => {
    if (next === output) return;
    const wasPlaying = status.playing;
    const source = status.source;
    const station = stations.find((s) => s.id === activeId);
    updateSettings({ output: next });
    say(next === 'phone' ? 'Speelt nu op deze telefoon' : 'Speelt nu thuis op de WiiM');
    if (!wasPlaying) return;
    try {
      if (source === 'spotify') {
        await sp.transfer({ output: next, wiimName });
        if (next === 'phone' && phone.current.active) await phone.stop();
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
      if (lanMode) {
        if (status.playing) return wiim.pause();
        if (status.source === 'idle' && stations[Math.round(position)]) return playStation(stations[Math.round(position)]);
        return wiim.play();
      }
      if (status.source === 'spotify') return status.playing ? sp.control.pause() : sp.control.resume();
      if (stations[Math.round(position)]) return playStation(stations[Math.round(position)]);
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
      say((e as Error).message, 'err');
    }
  };

  const togglePlay = act(() => controls.toggle());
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

  /* ---------- Knoppen ---------- */

  const maxAngle = Math.max(0, (stations.length - 1) * STEP);

  const onTune = (angle: number) => {
    setTurning(true);
    const p = angle / STEP;
    setPosition(p);
    const detent = Math.round(p);
    if (detent !== lastDetent.current) {
      lastDetent.current = detent;
      navigator.vibrate?.(8);
    }
  };

  const onTuneRelease = () => {
    setTurning(false);
    tuneTo(Math.round(position));
  };

  const onVolume = (angle: number) => setVol(((angle - VOL_MIN) / (VOL_MAX - VOL_MIN)) * 100);

  const setVol = (raw: number) => {
    const v = Math.max(0, Math.min(100, Math.round(raw)));
    setVolume(v);
    volumeTouched.current = Date.now();
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => void controls.volume(v)?.catch(() => undefined), 150);
  };

  const heart = async () => {
    if (spotifyNow) {
      const { item, saved } = spotifyNow;
      setSpotifyNow({ item, saved: !saved });
      try {
        await sp.setSaved(item.uri, !saved);
        say(saved ? `“${item.name}” verwijderd uit je opgeslagen nummers` : `“${item.name}” opgeslagen`);
      } catch (e) {
        setSpotifyNow({ item, saved });
        say((e as Error).message, 'err');
      }
      return;
    }
    try {
      if (!loggedIn) {
        say('Koppel eerst Spotify bij Instellingen', 'err');
        return;
      }
      const t = await sp.saveHeard(status.title, status.artist);
      say(`“${t.name}” staat in ${sp.HEARD_PLAYLIST_NAME}`);
    } catch (e) {
      say((e as Error).message, 'err');
    }
  };

  /* ---------- Vastzetten op de knop ---------- */

  const toggleSpotifyPin = (item: sp.Item) => {
    const exists = stations.find((s) => s.kind === 'spotify' && s.uri === item.uri);
    if (exists) updateStations(stations.filter((s) => s !== exists));
    else
      updateStations([
        ...stations,
        { kind: 'spotify', id: `sp-${item.id}`, name: item.name, uri: item.uri, image: item.image },
      ]);
  };

  const toggleRadioPin = (r: RadioResult) => {
    const exists = stations.find((s) => s.kind === 'radio' && s.url === r.url);
    if (exists) updateStations(stations.filter((s) => s !== exists));
    else updateStations([...stations, { kind: 'radio', id: `rb-${r.id}`, name: r.name, url: r.url, logo: r.logo }]);
  };

  /* ---------- Weergave ---------- */

  const activeIndex = stations.findIndex((s) => s.id === activeId);
  const underNeedle = stations[Math.round(position)];
  const active = activeIndex >= 0 ? stations[activeIndex] : undefined;

  const sourceLabel =
    status.source === 'radio' && active?.kind === 'radio'
      ? active.name
      : status.source === 'spotify' && !lanMode && spState?.deviceName
        ? `Spotify op ${spState.deviceName}`
        : SOURCE_LABEL[status.source];

  let readout: string;
  let sub: string;
  if (turning && underNeedle) {
    readout = underNeedle.name;
    sub = underNeedle.kind === 'spotify' ? 'Spotify' : 'Radio';
  } else if (!status.online) {
    readout = 'Geen WiiM';
    sub = `Zoeken op ${settings.wiimHost}`;
  } else if (phoneRadioActive && phoneSt.buffering && !phoneSt.playing) {
    readout = active?.name ?? 'Radio';
    sub = 'Verbinden…';
  } else if (status.title) {
    readout = [status.artist, status.title].filter(Boolean).join(' – ');
    sub = [sourceLabel, status.quality].filter(Boolean).join('  ');
  } else {
    readout = status.source === 'idle' ? 'Stand-by' : active?.name ?? sourceLabel;
    sub = status.source === 'idle' ? (output === 'phone' ? 'Telefoon' : 'Thuis') : sourceLabel;
  }

  const artwork = status.artUrl ?? (active?.kind === 'spotify' ? active.image : active?.logo);
  const canHeartRadio = status.online && status.source === 'radio' && !!status.title;
  const canHeartSpotify = status.online && !!spotifyNow && spotifyNow.item.kind === 'track';

  const nowInfo: NowInfo = {
    title: status.title || active?.name || (status.online ? SOURCE_LABEL[status.source] : 'WiiM niet bereikbaar'),
    artist: status.artist,
    album: status.album,
    art: status.source === 'spotify' ? (status.artUrl ?? spotifyNow?.item.image) : artwork,
    source: sourceLabel,
    quality: status.quality,
    glyph: status.source === 'spotify' ? '◉' : '≋',
  };
  const heartProps =
    canHeartRadio || canHeartSpotify
      ? {
          filled: canHeartSpotify ? !!spotifyNow?.saved : true,
          label: canHeartSpotify
            ? spotifyNow?.saved
              ? 'Niet meer opslaan in je nummers'
              : 'Opslaan in je nummers'
            : `Bewaar in ${sp.HEARD_PLAYLIST_NAME}`,
          onClick: heart,
        }
      : null;
  const showMini = tab !== 'tune' && status.online && status.source !== 'idle';

  return (
    <div className={`faceplate ${showMini ? 'has-mini' : ''}`}>
      <header className="topbar">
        <span className="brand">Draaiknop</span>
        {/* Zoals de speakerschakelaar A/B op de versterker */}
        <div className="outswitch" role="radiogroup" aria-label="Afspelen op">
          {(
            [
              ['wiim', 'Thuis'],
              ['phone', 'Telefoon'],
            ] as [Output, string][]
          ).map(([id, label]) => (
            <button key={id} role="radio" aria-checked={output === id} className={output === id ? 'on' : ''} onClick={() => void switchOutput(id)}>
              <span className="sel-lamp" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </header>

      <DialWindow
        stations={stations}
        position={position}
        activeIndex={activeIndex >= 0 ? activeIndex : null}
        readout={readout}
        subReadout={sub}
        online={status.online}
        compact={tab !== 'tune'}
        onPick={tuneTo}
      />

      {tab === 'tune' && (
        <main className="deck">
          <div className="now-block">
            <div className="now">
              <button className="now-open" onClick={() => setPlayerOpen(true)} aria-label="Speler openen">
                {nowInfo.art ? (
                  <img className="now-art" src={nowInfo.art} alt="" />
                ) : (
                  <span className="now-art blank" aria-hidden>
                    {nowInfo.glyph}
                  </span>
                )}
                <span className="now-text">
                  <span className="now-title">{nowInfo.title}</span>
                  <span className="now-sub">{status.artist || nowInfo.source}</span>
                </span>
              </button>
              {heartProps && (
                <button
                  className={`heart ${heartProps.filled ? '' : 'empty'}`}
                  onClick={heartProps.onClick}
                  aria-pressed={heartProps.filled}
                  aria-label={heartProps.label}
                >
                  {heartProps.filled ? '♥' : '♡'}
                </button>
              )}
            </div>
            <ProgressLine status={status} />
          </div>

          <div className="transport">
            <button className="key" onClick={prev} aria-label={phoneRadioActive ? 'Vorige zender' : 'Vorige'}>
              ⏮
            </button>
            <button className={`key main ${status.playing ? 'down' : ''}`} onClick={togglePlay} aria-label={status.playing ? 'Pauze' : 'Afspelen'}>
              {status.playing ? '❚❚' : '▶'}
            </button>
            <button className="key" onClick={next} aria-label={phoneRadioActive ? 'Volgende zender' : 'Volgende'}>
              ⏭
            </button>
          </div>

          <div className="knobs">
            <Knob
              size={150}
              label="Afstemmen"
              angle={position * STEP}
              min={0}
              max={maxAngle}
              onTurn={onTune}
              onRelease={onTuneRelease}
              onStep={(d) => tuneTo(Math.round(position) + d)}
              ariaValueText={underNeedle?.name ?? 'Geen zenders'}
            />
            <div className="vol-col">
              <Knob
                size={104}
                label="Volume"
                angle={VOL_MIN + (volume / 100) * (VOL_MAX - VOL_MIN)}
                min={VOL_MIN}
                max={VOL_MAX}
                onTurn={onVolume}
                onStep={(d) => setVol(volume + d * 2)}
                ariaValueText={`${volume} procent`}
              />
              <span className="vol-value vfd-ink">{volume}</span>
            </div>
          </div>

          {lanMode && (
            <button className="btn ghost vinyl" onClick={() => wiim.pause().then(() => say('WiiM gepauzeerd. Zet de SU-4 op PHONO.'))}>
              Plaat draaien
            </button>
          )}
        </main>
      )}

      {/* Spotify blijft geladen bij het wisselen van tabblad, zodat je niet steeds opnieuw begint. */}
      <div hidden={tab !== 'spotify'}>
        <SpotifyView
          active={tab === 'spotify'}
          loggedIn={loggedIn}
          hasClientId={!!settings.spotifyClientId}
          dest={dest}
          stations={stations}
          onTogglePin={toggleSpotifyPin}
          onGoSettings={() => setTab('settings')}
          onPlayed={() => {
            if (output === 'phone' && phone.current.active) void phone.stop();
            refreshSoon();
          }}
          say={say}
          registerBack={registerBack}
        />
      </div>

      {tab === 'radio' && (
        <RadioView
          pinned={stations}
          onPlay={(r) => void playStation({ kind: 'radio', id: `rb-${r.id}`, name: r.name, url: r.url, logo: r.logo })}
          onTogglePin={toggleRadioPin}
        />
      )}

      {tab === 'settings' && (
        <SettingsView
          settings={settings}
          stations={stations}
          loggedIn={loggedIn}
          onSettings={updateSettings}
          onStations={updateStations}
          onLoggedOut={() => setLoggedIn(false)}
          say={say}
        />
      )}

      {showMini && !playerOpen && <MiniPlayer status={status} info={nowInfo} onOpen={() => setPlayerOpen(true)} onToggle={togglePlay} />}

      {playerOpen && (
        <PlayerSheet
          status={status}
          info={nowInfo}
          volume={volume}
          heart={heartProps}
          upNext={upNext}
          onClose={() => setPlayerOpen(false)}
          onToggle={togglePlay}
          onPrev={prev}
          onNext={next}
          onSeek={seek}
          onVolume={setVol}
        />
      )}

      <nav className="selector" aria-label="Bron">
        {(
          [
            ['tune', 'Afstemmen'],
            ['spotify', 'Spotify'],
            ['radio', 'Radio'],
            ['settings', 'Instellingen'],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} className={`sel ${tab === id ? 'on' : ''}`} onClick={() => setTab(id)} aria-current={tab === id}>
            <span className="sel-lamp" aria-hidden />
            {label}
          </button>
        ))}
      </nav>

      {toast && (
        <div className={`toast ${toast.tone}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
