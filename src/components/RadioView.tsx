import { useEffect, useState } from 'react';
import { qualityLabel, searchStations, type RadioResult } from '../lib/radio';
import type { Station } from '../lib/store';

interface Props {
  pinned: Station[];
  onPlay: (r: RadioResult) => void;
  onTogglePin: (r: RadioResult) => void;
}

export function RadioView({ pinned, onPlay, onTogglePin }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<RadioResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      setBusy(true);
      setError('');
      searchStations(q)
        .then(setResults)
        .catch((e: Error) => setError(`Zoeken lukt niet: ${e.message}`))
        .finally(() => setBusy(false));
    }, 400);
    return () => clearTimeout(t);
  }, [q]);

  const isPinned = (url: string) => pinned.some((s) => s.kind === 'radio' && s.url === url);

  return (
    <section className="panel-section">
      <input
        className="field"
        type="search"
        placeholder="Zoek een zender, bijvoorbeeld Radio 2 of jazz"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {!q && (
        <p className="hint">
          De WiiM speelt radio zelf af, rechtstreeks van de zender. Je telefoon kan dus gewoon uit. Kies bij voorkeur een
          stream met hoge bitrate.
        </p>
      )}
      {busy && <p className="hint">Zoeken…</p>}
      {error && <p className="error">{error}</p>}
      <ul className="rows">
        {results?.map((r) => (
          <li key={r.id} className="row">
            <button className="row-main" onClick={() => onPlay(r)}>
              {r.logo ? (
                <img src={r.logo} alt="" className="row-art" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
              ) : (
                <span className="row-art blank" />
              )}
              <span className="row-text">
                <span className="row-title">{r.name}</span>
                <span className="row-sub">{[r.country, qualityLabel(r)].filter(Boolean).join(', ')}</span>
              </span>
            </button>
            <button
              className={`pin ${isPinned(r.url) ? 'on' : ''}`}
              onClick={() => onTogglePin(r)}
              aria-pressed={isPinned(r.url)}
            >
              {isPinned(r.url) ? 'Op de knop ✓' : 'Zet op knop'}
            </button>
          </li>
        ))}
      </ul>
      {results && results.length === 0 && <p className="hint">Geen zenders gevonden voor “{q}”.</p>}
    </section>
  );
}
