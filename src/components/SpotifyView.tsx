import { useEffect, useState } from 'react';
import * as sp from '../lib/spotify';
import type { Station } from '../lib/store';

interface Props {
  loggedIn: boolean;
  hasClientId: boolean;
  pinned: Station[];
  onPlay: (item: sp.SpotifyItem) => void;
  onTogglePin: (item: sp.SpotifyItem) => void;
  onGoSettings: () => void;
}

export function SpotifyView({ loggedIn, hasClientId, pinned, onPlay, onTogglePin, onGoSettings }: Props) {
  const [playlists, setPlaylists] = useState<sp.SpotifyItem[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<sp.SpotifyItem[] | null>(null);

  useEffect(() => {
    if (!loggedIn) return;
    sp.myPlaylists()
      .then(setPlaylists)
      .catch((e: Error) => setError(e.message));
  }, [loggedIn]);

  useEffect(() => {
    if (!loggedIn || !q.trim()) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      sp.search(q)
        .then(setResults)
        .catch((e: Error) => setError(e.message));
    }, 350);
    return () => clearTimeout(t);
  }, [q, loggedIn]);

  if (!loggedIn) {
    return (
      <section className="panel-section empty">
        <p>Koppel Spotify om je playlists op de WiiM te starten.</p>
        {hasClientId ? (
          <button className="btn" onClick={() => sp.login().catch((e: Error) => setError(e.message))}>
            Inloggen bij Spotify
          </button>
        ) : (
          <button className="btn" onClick={onGoSettings}>
            Spotify instellen
          </button>
        )}
        {error && <p className="error">{error}</p>}
      </section>
    );
  }

  const list = results ?? playlists;
  const isPinned = (uri: string) => pinned.some((s) => s.kind === 'spotify' && s.uri === uri);

  return (
    <section className="panel-section">
      <input
        className="field"
        type="search"
        placeholder="Zoek een album of playlist"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {error && <p className="error">{error}</p>}
      {!list && !error && <p className="hint">Playlists ophalen…</p>}
      <ul className="rows">
        {list?.map((item) => (
          <li key={item.uri} className="row">
            <button className="row-main" onClick={() => onPlay(item)}>
              {item.image ? <img src={item.image} alt="" className="row-art" /> : <span className="row-art blank" />}
              <span className="row-text">
                <span className="row-title">{item.name}</span>
                <span className="row-sub">{item.subtitle}</span>
              </span>
            </button>
            <button
              className={`pin ${isPinned(item.uri) ? 'on' : ''}`}
              onClick={() => onTogglePin(item)}
              aria-pressed={isPinned(item.uri)}
              aria-label={isPinned(item.uri) ? `${item.name} van de knop halen` : `${item.name} op de knop zetten`}
            >
              {isPinned(item.uri) ? 'Op de knop ✓' : 'Zet op knop'}
            </button>
          </li>
        ))}
      </ul>
      {results && results.length === 0 && <p className="hint">Niets gevonden voor “{q}”.</p>}
    </section>
  );
}
