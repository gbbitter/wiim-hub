import { App as CapApp } from '@capacitor/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DialWindow } from './components/DialWindow';
import { Knob } from './components/Knob';
import { RadioView } from './components/RadioView';
import { SettingsView } from './components/SettingsView';
import { SpotifyView } from './components/SpotifyView';
import type { RadioResult } from './lib/radio';
import * as sp from './lib/spotify';
import { store, type Settings, type Station } from './lib/store';
import { Wiim, type Source, type WiimStatus } from './lib/wiim';

type Tab = 'tune' | 'spotify' | 'radio' | 'settings';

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
};

export function App() {
  const [settings, setSettings] = useState<Settings>(store.settings);
  const [stations, setStations] = useState<Station[]>(store.stations);
  const [loggedIn, setLoggedIn] = useState(sp.isLoggedIn());
  const [tab, setTab] = useState<Tab>('tune');
  const [status, setStatus] = useState<WiimStatus>(EMPTY_STATUS);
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
  /** Het nummer dat Spotify nu op de WiiM speelt, en of het is opgeslagen. */
  const [spotifyNow, setSpotifyNow] = useState<{ item: sp.Item; saved: boolean } | null>(null);

  const wiim = useMemo(() => new Wiim(settings.wiimHost), [settings.wiimHost]);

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

  /* ---------- Status van de WiiM bijhouden ---------- */

  useEffect(() => {
    let alive = true;
    wiim
      .info()
      .then((i) => alive && setWiimName(i.name))
      .catch(() => undefined);

    const poll = async () => {
      if (document.hidden) return;
      const s = await wiim.status();
      if (!alive) return;
      setStatus(s);
      if (s.online && Date.now() - volumeTouched.current > 2000) setVolume(s.volume);
    };
    void poll();
    const id = window.setInterval(poll, 2500);
    const onVis = () => void poll();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [wiim]);

  /* ---------- Android-terugknop ---------- */

  useEffect(() => {
    const sub = CapApp.addListener('backButton', () => {
      if (backHandler.current?.()) return;
      if (tab !== 'tune') setTab('tune');
      else void CapApp.minimizeApp();
    });
    return () => void sub.then((s) => s.remove());
  }, [tab]);

  /* ---------- Spotify: huidig nummer + opgeslagen? ---------- */

  useEffect(() => {
    if (!loggedIn || status.source !== 'spotify' || !status.title) {
      setSpotifyNow(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const item = await sp.currentItem();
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
  }, [loggedIn, status.source, status.title]);

  /* ---------- Afspelen ---------- */

  const playStation = useCallback(
    async (s: Station) => {
      setActiveId(s.id);
      store.saveLastStationId(s.id);
      try {
        if (s.kind === 'radio') await wiim.playUrl(s.url);
        else await sp.playOnWiim(s.uri, wiimName);
        window.setTimeout(() => void wiim.status().then(setStatus), 1200);
      } catch (e) {
        say((e as Error).message, 'err');
      }
    },
    [wiim, wiimName, say],
  );

  const tuneTo = (index: number) => {
    if (!stations.length) return;
    const i = Math.max(0, Math.min(stations.length - 1, index));
    setPosition(i);
    lastDetent.current = i;
    if (stations[i].id !== activeId || !status.playing) void playStation(stations[i]);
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

  const onVolume = (angle: number) => {
    const v = Math.round(((angle - VOL_MIN) / (VOL_MAX - VOL_MIN)) * 100);
    setVolume(v);
    volumeTouched.current = Date.now();
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => void wiim.setVolume(v).catch(() => undefined), 120);
  };

  const togglePlay = async () => {
    try {
      if (status.playing) await wiim.pause();
      else if (status.source === 'idle' && stations[Math.round(position)]) await playStation(stations[Math.round(position)]);
      else await wiim.play();
      setStatus((s) => ({ ...s, playing: !s.playing }));
    } catch (e) {
      say((e as Error).message, 'err');
    }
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

  let readout: string;
  let sub: string;
  if (turning && underNeedle) {
    readout = underNeedle.name;
    sub = underNeedle.kind === 'spotify' ? 'Spotify' : 'Radio';
  } else if (!status.online) {
    readout = 'Geen WiiM';
    sub = `Zoeken op ${settings.wiimHost}`;
  } else if (status.title) {
    readout = [status.artist, status.title].filter(Boolean).join(' – ');
    sub = [status.source === 'radio' && active?.kind === 'radio' ? active.name : SOURCE_LABEL[status.source], status.quality]
      .filter(Boolean)
      .join('  ');
  } else {
    readout = status.source === 'idle' ? 'Stand-by' : active?.name ?? SOURCE_LABEL[status.source];
    sub = SOURCE_LABEL[status.source];
  }

  const artwork = status.artUrl ?? (active?.kind === 'spotify' ? active.image : active?.logo);
  const canHeartRadio = status.online && status.source === 'radio' && !!status.title;
  const canHeartSpotify = status.online && !!spotifyNow && spotifyNow.item.kind === 'track';

  return (
    <div className="faceplate">
      <header className="topbar">
        <span className="brand">Draaiknop</span>
        <span className="engraved small">{wiimName ?? 'WiiM'}</span>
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
          <div className="now">
            {artwork ? <img className="now-art" src={artwork} alt="" /> : <div className="now-art blank" aria-hidden>
                {status.source === 'spotify' ? '◉' : '≋'}
              </div>}
            <div className="now-text">
              <div className="now-title">{status.title || active?.name || 'Niets aan het spelen'}</div>
              <div className="now-sub">{status.artist || (status.online ? SOURCE_LABEL[status.source] : 'WiiM niet bereikbaar')}</div>
            </div>
            {(canHeartRadio || canHeartSpotify) && (
              <button
                className={`heart ${canHeartSpotify && !spotifyNow?.saved ? 'empty' : ''}`}
                onClick={heart}
                aria-pressed={canHeartSpotify ? !!spotifyNow?.saved : undefined}
                aria-label={
                  canHeartSpotify
                    ? spotifyNow?.saved
                      ? 'Niet meer opslaan in je nummers'
                      : 'Opslaan in je nummers'
                    : `Bewaar in ${sp.HEARD_PLAYLIST_NAME}`
                }
              >
                {canHeartSpotify && !spotifyNow?.saved ? '♡' : '♥'}
              </button>
            )}
          </div>

          <div className="transport">
            <button className="key" onClick={() => wiim.prev().catch(() => undefined)} aria-label="Vorige">
              ⏮
            </button>
            <button className={`key main ${status.playing ? 'down' : ''}`} onClick={togglePlay} aria-label={status.playing ? 'Pauze' : 'Afspelen'}>
              {status.playing ? '❚❚' : '▶'}
            </button>
            <button className="key" onClick={() => wiim.next().catch(() => undefined)} aria-label="Volgende">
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
                onStep={(d) => onVolume(VOL_MIN + ((volume + d * 2) / 100) * (VOL_MAX - VOL_MIN))}
                ariaValueText={`${volume} procent`}
              />
              <span className="vol-value vfd-ink">{volume}</span>
            </div>
          </div>

          <button className="btn ghost vinyl" onClick={() => wiim.pause().then(() => say('WiiM gepauzeerd. Zet de SU-4 op PHONO.'))}>
            Plaat draaien
          </button>
        </main>
      )}

      {/* Spotify blijft geladen bij het wisselen van tabblad, zodat je niet steeds opnieuw begint. */}
      <div hidden={tab !== 'spotify'}>
        <SpotifyView
          active={tab === 'spotify'}
          loggedIn={loggedIn}
          hasClientId={!!settings.spotifyClientId}
          wiimName={wiimName}
          stations={stations}
          onTogglePin={toggleSpotifyPin}
          onGoSettings={() => setTab('settings')}
          onPlayed={() => window.setTimeout(() => void wiim.status().then(setStatus), 1500)}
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
