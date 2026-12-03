import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as sp from '../lib/spotify';
import { compute, importSpotify, loadRadio, loadSpotify, type Ranked, type SpPlay, type Wrapped as W } from '../lib/wrapped';

/*
 * BitterFM Wrapped (Instellingen › Extra): jaaroverzicht als kaarten om doorheen te tikken.
 * Rechts tikken = verder, links = terug.
 */

const JINGLE = 'https://radio.gijsbitter.nl/jingles/bitterfm1.mp3';
const fmt = (n: number) => Math.round(n).toLocaleString('nl-NL');
const hrs = (min: number) => (min >= 120 ? `${fmt(min / 60)} uur` : `${fmt(min)} minuten`);

function List({ items, unit }: { items: Ranked[]; unit: (v: number) => string }) {
  return (
    <ol className="wr-list">
      {items.map((x, i) => (
        <li key={i} style={{ animationDelay: `${0.15 + i * 0.12}s` }}>
          <span className="wr-n">{i + 1}</span>
          <span className="wr-li">
            <b>{x.name}</b>
            {x.sub && <small>{x.sub}</small>}
          </span>
          <span className="wr-v">{unit(x.value)}</span>
        </li>
      ))}
    </ol>
  );
}

function cards(w: W, playlist: ReactNode): { tone: string; body: ReactNode }[] {
  const out: { tone: string; body: ReactNode }[] = [];
  const total = w.spotifyMin + w.radioMin;
  out.push({
    tone: 'lime',
    body: (
      <>
        <p className="wr-kicker">BitterFM Wrapped</p>
        <h1 className="wr-huge">{w.year}</h1>
        <p className="wr-big">{hrs(total)} muziek</p>
        <p>
          {w.hasSpotify && `${hrs(w.spotifyMin)} Spotify`}
          {w.hasSpotify && w.hasRadio && ' · '}
          {w.hasRadio && `${hrs(w.radioMin)} radio`}
        </p>
        <p className="wr-small">
          {fmt(w.songs)} verschillende nummers van {fmt(w.artists)} artiesten
        </p>
      </>
    ),
  });
  if (w.firstSong)
    out.push({
      tone: 'night',
      body: (
        <>
          <p className="wr-kicker">Zo begon je jaar</p>
          <p className="wr-big">{w.firstSong.title}</p>
          <p>{w.firstSong.artist}</p>
          <p className="wr-small">
            {new Date(w.firstSong.at).toLocaleString('nl-NL', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}
          </p>
        </>
      ),
    });
  if (w.topArtists.length)
    out.push({
      tone: 'orange',
      body: (
        <>
          <p className="wr-kicker">Radio en Spotify samen</p>
          <h2>Jouw artiesten</h2>
          <List items={w.topArtists} unit={(v) => hrs(v)} />
        </>
      ),
    });
  if (w.topTracks.length)
    out.push({
      tone: 'pink',
      body: (
        <>
          <p className="wr-kicker">Zelf opgezet</p>
          <h2>Jouw nummers</h2>
          <List items={w.topTracks} unit={(v) => `${fmt(v)}×`} />
        </>
      ),
    });
  if (w.topStations.length)
    out.push({
      tone: 'blue',
      body: (
        <>
          <p className="wr-kicker">Aan de knop</p>
          <h2>Jouw zenders</h2>
          <List items={w.topStations} unit={(v) => hrs(v)} />
          {w.pinguinShare > 0 && <p className="wr-small">{Math.round(w.pinguinShare * 100)}% van je radiotijd was Pinguin.</p>}
        </>
      ),
    });
  if (w.radioSongs.length)
    out.push({
      tone: 'night',
      body: (
        <>
          <p className="wr-kicker">De radio draaide het, jij hoorde het</p>
          <h2>Vaakst op de radio</h2>
          <List items={w.radioSongs} unit={(v) => `${fmt(v)}×`} />
        </>
      ),
    });
  if (w.discovery)
    out.push({
      tone: 'lime',
      body: (
        <>
          <p className="wr-kicker">Ontdekking van het jaar</p>
          <p className="wr-big">{w.discovery.title}</p>
          <p>{w.discovery.artist}</p>
          <p className="wr-small">
            Voor het eerst gehoord op {w.discovery.station}, {new Date(w.discovery.heard).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}.
            Daarna draaide je hem nog {w.discovery.plays} keer zelf.
          </p>
        </>
      ),
    });
  const max = Math.max(...w.hours, 1);
  out.push({
    tone: 'blue',
    body: (
      <>
        <p className="wr-kicker">Je luisterklok</p>
        <h2>Rond {w.peakHour}:00 sta je aan</h2>
        <div className="wr-clock">
          {w.hours.map((h, i) => (
            <span key={i} className={i === w.peakHour ? 'peak' : ''} style={{ height: `${Math.max(3, (h / max) * 100)}%`, animationDelay: `${i * 0.03}s` }} />
          ))}
        </div>
        <div className="wr-clock-axis">
          <span>0</span>
          <span>6</span>
          <span>12</span>
          <span>18</span>
          <span>24</span>
        </div>
        <p className="wr-small">Je muziekdag van de week: {w.weekday}.</p>
      </>
    ),
  });
  if (w.streak > 1 || w.bestDay)
    out.push({
      tone: 'orange',
      body: (
        <>
          <p className="wr-kicker">Volhouden</p>
          {w.streak > 1 && <p className="wr-big">{w.streak} dagen</p>}
          {w.streak > 1 && <p>achter elkaar muziek, zonder één dag stilte</p>}
          {w.bestDay && (
            <p className="wr-small">
              Je drukste dag: {w.bestDay.day}, {hrs(w.bestDay.min)}.
            </p>
          )}
        </>
      ),
    });
  const months = w.months.filter((m) => m.artist);
  if (months.length > 2)
    out.push({
      tone: 'night',
      body: (
        <>
          <p className="wr-kicker">Je jaar in artiesten</p>
          <div className="wr-months">
            {months.map((m, i) => (
              <p key={m.month} style={{ animationDelay: `${i * 0.08}s` }}>
                <span>{m.month}</span> {m.artist}
              </p>
            ))}
          </div>
        </>
      ),
    });
  if (w.skipped || w.zapStation)
    out.push({
      tone: 'pink',
      body: (
        <>
          <p className="wr-kicker">Eerlijk is eerlijk</p>
          <h2>Dieptepunten</h2>
          {w.skipped && (
            <p>
              Vaakst doorgeskipt: <b>{w.skipped.name}</b> van {w.skipped.sub} ({w.skipped.value}×). Waarom bleef je hem opzetten?
            </p>
          )}
          {w.zapStation && (
            <p>
              Snelst weggezapt bij <b>{w.zapStation.name}</b>: {w.zapStation.value} keer binnen een minuut.
            </p>
          )}
        </>
      ),
    });
  if (w.newArtists > 0)
    out.push({
      tone: 'lime',
      body: (
        <>
          <p className="wr-kicker">Nieuw in je oren</p>
          <p className="wr-huge">{fmt(w.newArtists)}</p>
          <p>artiesten die je nog nooit eerder draaide</p>
        </>
      ),
    });
  if (w.ever) {
    const e = w.ever;
    out.push({
      tone: 'night',
      body: (
        <>
          <p className="wr-kicker">Sinds {e.since}</p>
          <p className="wr-huge">{fmt(e.hours)}</p>
          <p>uur Spotify in totaal</p>
          <p className="wr-small">
            Het begon op {new Date(e.first.at).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })} met {e.first.title} van{' '}
            {e.first.artist}.
          </p>
          {e.rank && (
            <p className="wr-small">
              {w.year} was je {e.rank === 1 ? 'drukste' : `${e.rank}e`} jaar van de {e.years.length}.
            </p>
          )}
        </>
      ),
    });
    out.push({
      tone: 'blue',
      body: (
        <>
          <p className="wr-kicker">All-time</p>
          <p className="wr-big">{e.topArtist.name}</p>
          <p>{hrs(e.topArtist.value)} sinds {e.since}</p>
          <p className="wr-big">{e.topTrack.name}</p>
          <p>
            {e.topTrack.sub}, {fmt(e.topTrack.value)} keer
          </p>
        </>
      ),
    });
    out.push({
      tone: 'night',
      body: (
        <>
          <p className="wr-kicker">Elk jaar een andere held</p>
          <div className="wr-months">
            {e.years.map((y, i) => (
              <p key={y.year} style={{ animationDelay: `${i * 0.06}s` }}>
                <span>{y.year}</span> {y.artist}
              </p>
            ))}
          </div>
        </>
      ),
    });
  }
  out.push({
    tone: 'orange',
    body: (
      <>
        <p className="wr-kicker">Jouw luistertype</p>
        <p className="wr-huge wr-persona">{w.persona.name}</p>
        <p>{w.persona.why}</p>
        {playlist}
      </>
    ),
  });
  return out;
}

export function Wrapped({ loggedIn, onClose }: { loggedIn: boolean; onClose: () => void }) {
  const year = new Date().getFullYear();
  const [spotify, setSpotify] = useState<SpPlay[] | null>(null);
  const [radio, setRadio] = useState<Awaited<ReturnType<typeof loadRadio>> | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(-1);
  const [plist, setPlist] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    void loadSpotify().then(setSpotify);
    void loadRadio(year).then(setRadio);
    return () => audio.current?.pause();
  }, [year]);

  const w = useMemo(() => (spotify && radio ? compute(year, spotify, radio) : null), [spotify, radio, year]);

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setMsg('Bezig met inladen…');
    try {
      const n = await importSpotify([...files]);
      setSpotify(await loadSpotify());
      setMsg(`${fmt(n)} Spotify-streams ingeladen.`);
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  };

  const makePlaylist = async () => {
    if (!w) return;
    setPlist('Bezig…');
    try {
      await sp.createPlaylist(`BitterFM Wrapped ${w.year}`, `Mijn top ${w.top50.length} van ${w.year}, gemaakt met BitterFM.`, w.top50);
      setPlist('Staat in je Spotify-bibliotheek.');
    } catch (e) {
      setPlist((e as Error).message);
    }
  };

  const playlist =
    w && loggedIn && w.top50.length ? (
      <button className="wr-btn" onClick={(e) => (e.stopPropagation(), void makePlaylist())} disabled={!!plist}>
        {plist || `Zet je top ${w.top50.length} in Spotify`}
      </button>
    ) : null;
  const list = w ? cards(w, playlist) : [];

  const start = () => {
    setAt(0);
    try {
      audio.current = new Audio(JINGLE);
      audio.current.volume = 0.8;
      void audio.current.play().catch(() => undefined);
    } catch {
      /* geen geluid, ook goed */
    }
  };

  if (at >= 0 && list.length) {
    const c = list[Math.min(at, list.length - 1)];
    return (
      <div
        className={`wrapped wr-card wr-${c.tone}`}
        onClick={(e) => {
          const left = e.clientX < window.innerWidth / 3;
          setAt((i) => (left ? Math.max(0, i - 1) : i + 1 >= list.length ? -1 : i + 1));
        }}
      >
        <div className="wr-bars">
          {list.map((_, i) => (
            <span key={i} className={i < at ? 'done' : i === at ? 'now' : ''} />
          ))}
        </div>
        <button className="quiz-close" onClick={(e) => (e.stopPropagation(), setAt(-1))} aria-label="Terug">
          ×
        </button>
        <div className="wr-body" key={at}>
          {c.body}
        </div>
      </div>
    );
  }

  const empty = w && !w.hasSpotify && !w.hasRadio;
  return (
    <div className="wrapped wr-intro">
      <button className="quiz-close" onClick={onClose} aria-label="Sluiten">
        ×
      </button>
      <p className="wr-kicker">BitterFM</p>
      <h1 className="wr-huge">Wrapped {year}</h1>
      <p>Je radio en je Spotify samen in één jaaroverzicht.</p>
      {w && (
        <p className="wr-small">
          Spotify: {w.hasSpotify ? `${hrs(w.spotifyMin)} ingeladen` : 'nog niets ingeladen'}
          <br />
          Radio: {w.hasRadio ? `${hrs(w.radioMin)} bijgehouden` : 'nog niets bijgehouden (de app houdt het vanaf nu bij)'}
        </p>
      )}
      <button className="wr-btn" onClick={start} disabled={!w || !!empty}>
        Bekijk je jaar
      </button>
      <button className="wr-btn wr-ghost" onClick={() => fileRef.current?.click()} disabled={busy}>
        Spotify-export inladen
      </button>
      <input ref={fileRef} type="file" accept=".zip,.json,application/zip,application/json" multiple hidden onChange={(e) => void onFiles(e.target.files)} />
      {msg && <p className="wr-small">{msg}</p>}
      <p className="wr-small wr-help">
        Spotify-export: spotify.com/account/privacy → Uitgebreide streaminggeschiedenis aanvragen. Kies daarna hier het zip-bestand uit de mail.
        Vraag hem in december opnieuw aan voor de laatste weken.
      </p>
    </div>
  );
}
