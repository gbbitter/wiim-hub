import { useEffect, useState } from 'react';
import { findWiims, isNative, nativeTitleLag } from '../lib/native';
import * as sp from '../lib/spotify';
import * as upd from '../lib/update';
import { levels } from '../lib/levels';
import { nowPlaying } from '../lib/nowplaying';
import { DEFAULT_STATIONS, type Settings, type Station } from '../lib/store';
import { Wiim } from '../lib/wiim';
import { Quiz } from './Quiz';
import { Vondsten } from './Vondsten';
import * as pg from '../lib/pinguin';

interface Props {
  settings: Settings;
  stations: Station[];
  loggedIn: boolean;
  onSettings: (patch: Partial<Settings>) => void;
  onStations: (list: Station[]) => void;
  onLoggedOut: () => void;
  say?: (text: string, tone?: "ok" | "err") => void;
  dest?: sp.Dest;
}

export function SettingsView({ settings, stations, loggedIn, onSettings, onStations, onLoggedOut, dest }: Props) {
  const [quiz, setQuiz] = useState(false);
  const [pgAccount, setPgAccount] = useState(() => pg.account());
  const [pgEmail, setPgEmail] = useState('');
  const [pgPass, setPgPass] = useState('');
  const [pgError, setPgError] = useState('');
  const [pgBusy, setPgBusy] = useState(false);
  const [vondsten, setVondsten] = useState(false);
  const pgLogin = async () => {
    setPgBusy(true);
    setPgError('');
    try {
      await pg.login(pgEmail, pgPass);
      setPgPass('');
      setPgAccount(pg.account());
    } catch (e) {
      setPgError((e as Error).message);
    } finally {
      setPgBusy(false);
    }
  };
  const [host, setHost] = useState(settings.wiimHost);
  const [clientId, setClientId] = useState(settings.spotifyClientId);
  const [test, setTest] = useState('');
  const [error, setError] = useState('');
  const [levelCount, setLevelCount] = useState(() => levels.count());
  const [np, setNp] = useState({ available: false, granted: false });
  useEffect(() => {
    const check = () => void nowPlaying.status().then((s) => setNp({ available: s.available, granted: s.granted }));
    check();
    // Na terugkomen uit Android-instellingen opnieuw kijken.
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  const [updateUrl, setUpdateUrl] = useState(settings.updateUrl);
  const [upState, setUpState] = useState<upd.Check | null>(null);
  const [upBusy, setUpBusy] = useState('');
  const [upError, setUpError] = useState('');

  const checkUpdate = async () => {
    setUpBusy('Zoeken…');
    setUpState(null);
    setUpError('');
    try {
      onSettings({ updateUrl: updateUrl.trim() });
      setUpState(await upd.check(updateUrl));
    } catch (e) {
      setUpError((e as Error).message);
    } finally {
      setUpBusy('');
    }
  };

  const installUpdate = async (m: upd.Manifest) => {
    try {
      await upd.install(updateUrl, m, (d, t) => setUpBusy(`Downloaden ${d} van ${t}…`));
    } catch (e) {
      setUpError(`Bijwerken mislukt: ${(e as Error).message}`);
      setUpBusy('');
    }
  };

  const installApp = async () => {
    setUpError('');
    setUpBusy('Downloaden…');
    try {
      const r = isNative ? await upd.installApp() : (window.open(upd.APK_PAGE, '_blank'), 'browser');
      if (r === 'current') setUpError('De nieuwe versie wordt nog gebouwd. Probeer het over een paar minuten opnieuw.');
    } catch (e) {
      setUpError((e as Error).message);
    } finally {
      setUpBusy('');
    }
  };

  const testWiim = async () => {
    setTest('Verbinden…');
    try {
      const info = await new Wiim(host.trim()).info();
      // Hoeveel de radio op de WiiM achterloopt op live (gemeten uit zijn eigen teller), zonder vaste 8 s buffer.
      const lag = ((await nativeTitleLag('', false)) ?? 0) - 8000;
      const behind = lag >= 5000 ? `, radio loopt ${lag >= 90_000 ? `${Math.round(lag / 60_000)} min` : `${Math.round(lag / 1000)} s`} achter op live` : '';
      setTest(`Gevonden: ${info.name}, firmware ${info.firmware}${info.rssi ? `, wifi-signaal ${info.rssi} dBm (${Number(info.rssi) >= -60 ? 'goed' : Number(info.rssi) >= -70 ? 'matig' : 'zwak: kans op haperen'})` : ''}${behind}`);
      onSettings({ wiimHost: host.trim() });
    } catch (e) {
      setTest(`Geen WiiM op ${host}. Zit je telefoon op de wifi thuis? (${(e as Error).message})`);
    }
  };

  const findWiim = async () => {
    setTest('Zoeken in het thuisnetwerk…');
    const found = await findWiims();
    if (!found.length) {
      setTest('Geen WiiM gevonden. Zit je telefoon op dezelfde wifi als de WiiM?');
      return;
    }
    setHost(found[0].host);
    onSettings({ wiimHost: found[0].host });
    setTest(
      found.length === 1
        ? `Gevonden: ${found[0].name} op ${found[0].host}`
        : `Gevonden: ${found.map((d) => `${d.name} (${d.host})`).join(', ')}. ${found[0].name} gekozen; vul een ander adres in om te wisselen.`,
    );
  };

  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= stations.length) return;
    const next = [...stations];
    [next[i], next[j]] = [next[j], next[i]];
    onStations(next);
  };

  return (
    <section className="panel-section settings">
      <h2 className="engraved">App bijwerken</h2>
      <p className="hint">
        Versie {upd.WEB_VERSION}, gebouwd op {new Date(upd.BUILT_AT).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}.
      </p>
      <div className="field-row">
        <button className="btn" onClick={checkUpdate} disabled={!!upBusy}>
          {upBusy || 'Zoeken naar update'}
        </button>
      </div>
      {upError && <p className="error">{upError}</p>}
      {upState?.state === 'current' && <p className="hint">Je hebt de nieuwste versie.</p>}
      {upState?.state === 'available' && (
        <div className="notice">
          <p>Versie {upState.manifest.version} staat klaar. De app start daarna opnieuw op; je instellingen blijven bewaard.</p>
          <button className="btn" onClick={() => installUpdate(upState.manifest)} disabled={!!upBusy}>
            {upBusy || 'Bijwerken'}
          </button>
        </div>
      )}
      {upState?.state === 'needs-app' && (
        <div className="notice">
          <p>Er is een nieuwe app-versie. Je instellingen en zenders blijven bewaard.</p>
          <button className="btn" onClick={installApp} disabled={!!upBusy}>
            {upBusy || 'Update installeren'}
          </button>
        </div>
      )}
      <details className="more" open={!!upError || undefined}>
        <summary>Update-adres</summary>
        <label className="field-label" htmlFor="upurl">
          Adres van de webversie op Vercel
        </label>
        <input
          id="upurl"
          className="field"
          inputMode="url"
          autoCapitalize="off"
          value={updateUrl}
          onChange={(e) => setUpdateUrl(e.target.value)}
          onBlur={() => onSettings({ updateUrl: updateUrl.trim() })}
        />
      </details>

      {isNative && (
        <>
      <h2 className="engraved">WiiM</h2>
      <label className="field-label" htmlFor="host">
        IP-adres
      </label>
      <div className="field-row">
        <input id="host" className="field" inputMode="decimal" value={host} onChange={(e) => setHost(e.target.value)} />
        <button className="btn" onClick={testWiim}>
          Testen
        </button>
        <button className="btn ghost" onClick={findWiim}>
          Zoeken
        </button>
      </div>
      {test && <p className="hint">{test}</p>}

        </>
      )}

      {np.available && (
        <>
          <h2 className="engraved">Nu speelt (Pixel)</h2>
          <p className="hint">
            {np.granted
              ? 'BitterFM ziet welke nummers je Pixel om je heen herkent. Ze staan op Home, met een hartje om ze in Spotify te bewaren.'
              : 'Laat op Home zien welk nummer je Pixel om je heen herkent. Zet eerst Nu speelt aan: Instellingen → Scherm → Vergrendelscherm → Nu speelt. Geef BitterFM daarna toegang tot meldingen; de app kijkt alleen naar de meldingen van Nu speelt.'}
          </p>
          {!np.granted && (
            <button className="btn" onClick={() => void nowPlaying.openSettings()}>
              Toegang geven
            </button>
          )}
        </>
      )}

      <h2 className="engraved">Volume per zender</h2>
      <p className="hint">
        Zenders zenden niet even hard uit. Draai je vlak na het wisselen van zender aan het volume, dan onthoudt BitterFM dat
        voor die zender en zet hij het volume de volgende keer zelf goed.
        {levelCount > 0 && ` Nu aangepast voor ${levelCount} ${levelCount === 1 ? 'zender' : 'zenders'}.`}
      </p>
      {levelCount > 0 && (
        <button
          className="btn ghost"
          onClick={() => {
            levels.reset();
            setLevelCount(0);
          }}
        >
          Opnieuw laten leren
        </button>
      )}

      <h2 className="engraved">Spotify</h2>
      <label className="field-label" htmlFor="cid">
        Client ID
      </label>
      <div className="field-row">
        <input
          id="cid"
          className="field"
          value={clientId}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setClientId(e.target.value)}
        />
        <button className="btn" onClick={() => onSettings({ spotifyClientId: clientId.trim() })}>
          Bewaren
        </button>
      </div>
      <p className="hint">
        Redirect URI voor je Spotify-app: <code className="code">{sp.redirectUri()}</code>
      </p>
      {settings.spotifyClientId && (
        <button
          className="btn ghost"
          onClick={async () => {
            const link = `${(settings.updateUrl || 'https://radio.gijsbitter.nl').replace(/\/+$/, '')}/?cid=${settings.spotifyClientId}`;
            try {
              if (navigator.share) await navigator.share({ title: 'BitterFM', text: 'Open BitterFM met deze link', url: link });
              else {
                await navigator.clipboard.writeText(link);
                setTest('Link gekopieerd. Open hem op de iPhone in Safari.');
              }
            } catch {
              setTest(link);
            }
          }}
        >
          Deel BitterFM met iPhone
        </button>
      )}
      {loggedIn ? (
        <button
          className="btn ghost"
          onClick={() => {
            sp.logout();
            onLoggedOut();
          }}
        >
          Uitloggen bij Spotify
        </button>
      ) : (
        <button
          className="btn"
          disabled={!settings.spotifyClientId}
          onClick={() => sp.login().catch((e: Error) => setError(e.message))}
        >
          Inloggen bij Spotify
        </button>
      )}
      {error && <p className="error">{error}</p>}

      <h2 className="engraved">Zenders op de knop</h2>
      <ul className="rows compact">
        {stations.map((s, i) => (
          <li key={s.id} className="row">
            <span className="row-text">
              <span className="row-title">{s.name}</span>
              <span className="row-sub">{s.kind === 'spotify' ? 'Spotify' : 'Radio'}</span>
            </span>
            <span className="row-actions">
              <button className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${s.name} naar links`}>
                ‹
              </button>
              <button
                className="icon-btn"
                onClick={() => move(i, 1)}
                disabled={i === stations.length - 1}
                aria-label={`${s.name} naar rechts`}
              >
                ›
              </button>
              <button
                className="icon-btn"
                onClick={() => onStations(stations.filter((x) => x.id !== s.id))}
                aria-label={`${s.name} van de knop halen`}
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ul>
      <button className="btn ghost" onClick={() => onStations(DEFAULT_STATIONS)}>
        Standaardzenders terugzetten
      </button>

      <h2 className="engraved">Muziekquiz</h2>
      <p className="hint">Buzzerspel voor 2 tot 4 spelers met een Spotify-playlist. Speelt waar je nu luistert: thuis of op je telefoon.</p>
      <button className="btn" onClick={() => setQuiz(true)} disabled={!loggedIn || !dest}>
        Quiz starten
      </button>
      {!loggedIn && <p className="hint">Log eerst in bij Spotify.</p>}
      {quiz && dest && <Quiz dest={dest} onClose={() => setQuiz(false)} />}

      <h2 className="engraved">Pinguin Radio</h2>
      {pgAccount ? (
        <>
          <p className="hint">Ingelogd als {pgAccount}.</p>
          <button className="btn" onClick={() => setVondsten(true)}>
            Vondsten van vandaag
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              pg.logout();
              setPgAccount(null);
            }}
          >
            Uitloggen bij Pinguin
          </button>
        </>
      ) : (
        <>
          <p className="hint">Voor Vrienden van Pinguin: log in met je Pinguin-account (e-mail en wachtwoord) voor de dagelijkse pitches.</p>
          <input className="field" type="email" autoComplete="username" placeholder="E-mail" value={pgEmail} onChange={(e) => setPgEmail(e.target.value)} />
          <input
            className="field"
            type="password"
            autoComplete="current-password"
            placeholder="Wachtwoord"
            value={pgPass}
            onChange={(e) => setPgPass(e.target.value)}
          />
          <button className="btn" onClick={() => void pgLogin()} disabled={pgBusy || !pgEmail || !pgPass}>
            {pgBusy ? 'Inloggen…' : 'Inloggen bij Pinguin'}
          </button>
        </>
      )}
      {pgError && <p className="hint">{pgError}</p>}
      {vondsten && <Vondsten onClose={() => setVondsten(false)} />}
    </section>
  );
}
