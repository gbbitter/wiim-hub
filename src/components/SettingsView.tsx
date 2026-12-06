import { useEffect, useState } from 'react';
import { findWiims, isNative, nativeTitleLag, wiimLog } from '../lib/native';
import * as sp from '../lib/spotify';
import * as mix from '../lib/mix';
import * as knop from '../lib/knop';
import * as upd from '../lib/update';
import { levels } from '../lib/levels';
import { nowPlaying } from '../lib/nowplaying';
import { DEFAULT_STATIONS, type Settings, type Station } from '../lib/store';
import { Wiim } from '../lib/wiim';
import { Quiz } from './Quiz';
import { Wrapped } from './Wrapped';
import { isVriend, setVriend } from '../lib/native';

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
  const [wrapped, setWrapped] = useState(false);
  const [banned, setBanned] = useState(() => mix.blockedNames());
  const [log, setLog] = useState('');
  const [vriend, setVriendState] = useState(() => isVriend());
  const [reminder, setReminder] = useState('');
  // Mag de mix precies op tijd wekken? Opnieuw kijken als je terugkomt uit de Android-instellingen.
  const [exact, setExact] = useState<boolean | null>(null);
  useEffect(() => {
    if (!isNative) return;
    const check = () => void sp.BitterMix.exactAlarm().then((r) => setExact(r.granted)).catch(() => setExact(null));
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  const toggleVriend = async (on: boolean) => {
    setVriendState(on);
    const ok = await setVriend(on);
    setReminder(on ? (ok ? 'Herinnering staat aan: werkdagen om 7:30.' : 'Herinnering kan pas na Update installeren.') : '');
  };

  // Muurknop (ESP32 aan de muur): zenders, Spotify en de mix ernaartoe sturen.
  const [knopMsg, setKnopMsg] = useState('');
  const [knopBusy, setKnopBusy] = useState(false);
  const toKnop = async () => {
    setKnopBusy(true);
    try {
      const r = await knop.sendToKnop(setKnopMsg);
      const sp1 = r.knop.spotify ? '' : ' Tik nu bij Spotify op de muurknop op Koppelen, dan kan de knop ook Spotify en de mix starten.';
      setKnopMsg(`${r.count} keuzes staan op de muurknop.${r.mixError ? ` Mix lukte niet: ${r.mixError}` : ''}${sp1}`);
    } catch (e) {
      setKnopMsg((e as Error).message);
    } finally {
      setKnopBusy(false);
    }
  };
  const knopUpdate = async () => {
    setKnopBusy(true);
    try {
      setKnopMsg('Muurknop zoeken…');
      const r = await knop.updateKnop();
      setKnopMsg(r.from >= r.to ? `De muurknop is al bij (versie ${r.from}).` : `Bijwerken van versie ${r.from} naar ${r.to}: het scherm toont BIJWERKEN en start zo opnieuw.`);
    } catch (e) {
      setKnopMsg((e as Error).message);
    } finally {
      setKnopBusy(false);
    }
  };
  const knopSpotify = async () => {
    try {
      setKnopMsg('Muurknop zoeken…');
      await knop.findKnop();
      setKnopMsg('Log in bij Spotify; daarna stuurt de app de koppeling naar de knop.');
      await sp.loginForKnop();
    } catch (e) {
      setKnopMsg((e as Error).message);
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
    const found = await findWiims(true);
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

  const sub = (title: string, text: string) => (
    <summary>
      <span className="set-title">{title}</span>
      <span className="set-sub">{text}</span>
    </summary>
  );

  return (
    <section className="panel-section settings">
      <h2 className="engraved set-head">Luisteren</h2>
      <div className="set-group">
        <details className="set-item">
          {sub('Zenders op de knop', `${stations.length} ${stations.length === 1 ? 'zender' : 'zenders'} · volgorde en verwijderen (ook Spotify-favorieten)`)}
          <ul className="rows compact">
            {stations.map((s, i) => (
              <li key={s.id} className="row">
                <span className="row-text">
                  <span className="row-title">{s.name}</span>
                  <span className="row-sub">{s.kind === 'spotify' ? 'Spotify' : 'Radio'}</span>
                </span>
                <span className="row-actions">
                  <button className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${s.name} omhoog`}>
                    ↑
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => move(i, 1)}
                    disabled={i === stations.length - 1}
                    aria-label={`${s.name} omlaag`}
                  >
                    ↓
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
        </details>
        <details className="set-item">
          {sub(
            'Volume per zender',
            levelCount > 0 ? `Leert vanzelf · ${levelCount} ${levelCount === 1 ? 'zender' : 'zenders'} aangepast` : 'Leert vanzelf',
          )}
          <p className="hint">
            Zenders zenden niet even hard uit. Draai je vlak na het wisselen van zender aan het volume, dan onthoudt BitterFM dat
            voor die zender en zet hij het volume de volgende keer zelf goed.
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
        </details>
      </div>

      <h2 className="engraved set-head">Spotify</h2>
      <div className="set-group">
        <div className="set-line">
          <span className="set-text">
            <span className="set-title">{loggedIn ? 'Ingelogd' : 'Niet ingelogd'}</span>
            {!settings.spotifyClientId && <span className="set-sub">Vul eerst de Client ID in bij Geavanceerd</span>}
          </span>
          {loggedIn ? (
            <button
              className="btn ghost"
              onClick={() => {
                sp.logout();
                onLoggedOut();
              }}
            >
              Uitloggen
            </button>
          ) : (
            <button
              className="btn"
              disabled={!settings.spotifyClientId}
              onClick={() => sp.login().catch((e: Error) => setError(e.message))}
            >
              Inloggen
            </button>
          )}
        </div>
        {error && <p className="error">{error}</p>}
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
      </div>

      <h2 className="engraved set-head">Extra</h2>
      <div className="set-group">
        <div className="set-line">
          <span className="set-text">
            <span className="set-title">BitterFM Wrapped</span>
            <span className="set-sub">Je jaar in radio en Spotify</span>
          </span>
          <button className="btn" onClick={() => setWrapped(true)}>
            Bekijken
          </button>
        </div>
        <div className="set-line">
          <span className="set-text">
            <span className="set-title">Muziekquiz</span>
            <span className="set-sub">{loggedIn ? 'Buzzerspel voor 2 tot 4 spelers' : 'Log eerst in bij Spotify'}</span>
          </span>
          <button className="btn" onClick={() => setQuiz(true)} disabled={!loggedIn || !dest}>
            Starten
          </button>
        </div>
        {isNative && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Muurknop</span>
              <span className="set-sub">Zenders, Spotify-favorieten en de BitterFM-mix naar de knop aan de muur sturen</span>
            </span>
            <button className="btn" onClick={() => void toKnop()} disabled={knopBusy}>
              Versturen
            </button>
          </div>
        )}
        {isNative && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Muurknop bijwerken</span>
              <span className="set-sub">Nieuwste versie nu installeren (anders doet hij het zelf als er niets speelt)</span>
            </span>
            <button className="btn ghost" onClick={() => void knopUpdate()} disabled={knopBusy}>
              Bijwerken
            </button>
          </div>
        )}
        {isNative && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Spotify op de muurknop</span>
              <span className="set-sub">Eenmalig: eigen koppeling, zodat de knop Spotify en de mix op de WiiM kan starten</span>
            </span>
            <button className="btn ghost" onClick={() => void knopSpotify()} disabled={knopBusy || !settings.spotifyClientId}>
              Koppelen
            </button>
          </div>
        )}
        {knopMsg && <p className="hint">{knopMsg}</p>}
        <label className="set-line">
          <span className="set-text">
            <span className="set-title">Vriend van Pinguin</span>
            <span className="set-sub">Vondsten op Home en herinnering op werkdagen om 7:30</span>
          </span>
          <input className="set-switch" type="checkbox" checked={vriend} onChange={(e) => void toggleVriend(e.target.checked)} />
        </label>
        {reminder && <p className="hint">{reminder}</p>}
        {isNative && (
          <label className="set-line">
            <span className="set-text">
              <span className="set-title">Nieuws in de BitterFM-mix</span>
              <span className="set-sub">Na het hele uur, zodra een nummer klaar is: NOS-nieuws live via NPO Radio 1 (je mist soms het begin)</span>
            </span>
            <input className="set-switch" type="checkbox" checked={!!settings.mixNews} onChange={(e) => onSettings({ mixNews: e.target.checked })} />
          </label>
        )}
        {isNative && exact === false && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Zuiniger mixen via de WiiM</span>
              <span className="set-sub">Sta 'Wekkers en herinneringen' toe: dan slaapt je telefoon tussen de jingles door</span>
            </span>
            <button className="btn" onClick={() => void sp.BitterMix.openExactAlarm()}>Toestaan</button>
          </div>
        )}
        {banned.length > 0 && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Nooit in de BitterFM-mix</span>
              <span className="set-sub">
                {banned.map((b) => (
                  <button key={b} className="link-btn" onClick={() => { mix.unblockArtist(b); setBanned(mix.blockedNames()); }} aria-label={`${b} weer toestaan`}>
                    {b} ×{' '}
                  </button>
                ))}
              </span>
            </span>
          </div>
        )}
        {np.available && !np.granted && (
          <div className="set-line">
            <span className="set-text">
              <span className="set-title">Nu speelt (Pixel)</span>
              <span className="set-sub">
                Toon op Home wat je Pixel om je heen herkent. Zet eerst Nu speelt aan: Instellingen → Scherm → Vergrendelscherm → Nu
                speelt.
              </span>
            </span>
            <button className="btn" onClick={() => void nowPlaying.openSettings()}>
              Toegang
            </button>
          </div>
        )}
      </div>
      {quiz && dest && <Quiz dest={dest} onClose={() => setQuiz(false)} />}
      {wrapped && <Wrapped loggedIn={loggedIn} onClose={() => setWrapped(false)} />}

      <h2 className="engraved set-head">App</h2>
      <div className="set-group">
        <div className="set-line">
          <span className="set-text">
            <span className="set-title">Versie {upd.WEB_VERSION}</span>
            <span className="set-sub">
              {upState?.state === 'current'
                ? 'Je hebt de nieuwste versie'
                : `Gebouwd op ${new Date(upd.BUILT_AT).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}`}
            </span>
          </span>
          <button className="btn ghost" onClick={checkUpdate} disabled={!!upBusy}>
            {upBusy || 'Zoeken naar update'}
          </button>
        </div>
        {upError && <p className="error">{upError}</p>}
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
      </div>

      <div className="set-group set-advanced">
        <details className="set-item" open={!!upError || undefined}>
          {sub('Geavanceerd en diagnose', `${isNative ? 'WiiM-adres en logboek, ' : ''}update-adres, Spotify Client ID`)}

          {isNative && (
            <>
              <h3 className="set-title">WiiM</h3>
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
              {test && <p className="hint" role="status">{test}</p>}
              <details className="more" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && void wiimLog().then(setLog)}>
                <summary>Logboek (haperingen)</summary>
                <p className="hint">Hapert de WiiM? Kopieer dit en stuur het door: dan is te zien of het van de WiiM zelf komt of van de app.</p>
                <div className="field-row">
                  <button className="btn ghost" onClick={() => void wiimLog().then(setLog)}>Vernieuwen</button>
                  <button className="btn ghost" onClick={() => void navigator.clipboard?.writeText(log).catch(() => undefined)}>Kopiëren</button>
                </div>
                <pre className="hint" style={{ whiteSpace: 'pre-wrap', fontSize: '0.75rem', maxHeight: '18rem', overflow: 'auto' }}>{log}</pre>
              </details>
            </>
          )}

          <h3 className="set-title">Update-adres</h3>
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

          <h3 className="set-title">Spotify</h3>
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
        </details>
      </div>
      {test && <p className="hint">{test}</p>}
    </section>
  );
}
