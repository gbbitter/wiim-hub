import { useState } from 'react';
import * as sp from '../lib/spotify';
import { DEFAULT_STATIONS, type Settings, type Station } from '../lib/store';
import { Wiim } from '../lib/wiim';

interface Props {
  settings: Settings;
  stations: Station[];
  loggedIn: boolean;
  onSettings: (patch: Partial<Settings>) => void;
  onStations: (list: Station[]) => void;
  onLoggedOut: () => void;
}

export function SettingsView({ settings, stations, loggedIn, onSettings, onStations, onLoggedOut }: Props) {
  const [host, setHost] = useState(settings.wiimHost);
  const [clientId, setClientId] = useState(settings.spotifyClientId);
  const [test, setTest] = useState('');
  const [error, setError] = useState('');

  const testWiim = async () => {
    setTest('Verbinden…');
    try {
      const info = await new Wiim(host.trim()).info();
      setTest(`Gevonden: ${info.name}, firmware ${info.firmware}`);
      onSettings({ wiimHost: host.trim() });
    } catch (e) {
      setTest(`Geen WiiM op ${host}. Zit je telefoon op de wifi thuis? (${(e as Error).message})`);
    }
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
      <h2 className="engraved">WiiM</h2>
      <label className="field-label" htmlFor="host">
        IP-adres
      </label>
      <div className="field-row">
        <input id="host" className="field" inputMode="decimal" value={host} onChange={(e) => setHost(e.target.value)} />
        <button className="btn" onClick={testWiim}>
          Testen
        </button>
      </div>
      {test && <p className="hint">{test}</p>}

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
    </section>
  );
}
