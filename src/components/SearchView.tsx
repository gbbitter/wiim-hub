import { useEffect, useState } from 'react';
import { qualityLabel, searchStations, type RadioResult } from '../lib/radio';
import type { Station } from '../lib/store';
import { Img, logoSources } from './Logo';
import type { Item, Kind } from '../lib/spotify';
import { clearRecent, recentItems, removeRecent } from '../lib/recent';

const RECENT_KIND: Record<Kind, string> = {
  artist: 'Artiest',
  track: 'Nummer',
  album: 'Album',
  playlist: 'Playlist',
  show: 'Podcast',
  episode: 'Aflevering',
};

/** Eén zoekbalk voor radio én Spotify. Amber lampje = radio, groen = Spotify. */

export type Filter = 'all' | 'radio' | 'spotify';

interface Props {
  filter: Filter;
  onFilter: (f: Filter) => void;
  query: string;
  onQuery: (q: string) => void;
  stations: Station[];
  onPlayRadio: (r: RadioResult) => void;
  onToggleRadioPin: (r: RadioResult) => void;
  /** De Spotify-resultaten (met doorklikken), gerenderd door de ouder. */
  spotify: React.ReactNode;
  /** Doorgeklikt in Spotify: alleen die pagina tonen (blijft gemount, zodat terug werkt). */
  hideBar?: boolean;
  /** Schermvullend zoeken (zoekveld aangetikt), met 'Annuleren' ernaast. */
  full?: boolean;
  onFull?: (on: boolean) => void;
  /** 'Recent gezocht' tonen (alleen met Spotify gekoppeld). */
  canRecent?: boolean;
  onPickRecent?: (it: Item) => void;
}

export function SearchView({ filter, onFilter, query, onQuery, stations, onPlayRadio, onToggleRadioPin, spotify, hideBar, full, onFull, canRecent, onPickRecent }: Props) {
  const [recent, setRecent] = useState<Item[]>(() => recentItems());
  // Opnieuw lezen als je terugkomt in een leeg zoekveld.
  useEffect(() => {
    if (!query.trim()) setRecent(recentItems());
  }, [query, hideBar]);
  const showRecent = canRecent && !query.trim() && filter !== 'radio' && recent.length > 0;
  const [radio, setRadio] = useState<RadioResult[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!query.trim() || filter === 'spotify') {
      setRadio(null);
      return;
    }
    // Alleen het antwoord op de laatste zoekopdracht tonen, niet een trager eerder antwoord.
    let alive = true;
    const t = setTimeout(() => {
      setError('');
      setBusy(true);
      searchStations(query)
        .then((r) => alive && setRadio(r))
        .catch((e: Error) => alive && setError(`Zoeken naar zenders lukt niet (${e.name === 'AbortError' ? 'geen antwoord' : e.message}). Probeer het zo nog eens.`))
        .finally(() => alive && setBusy(false));
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, filter]);

  const pinned = (url: string) => stations.some((s) => s.kind === 'radio' && s.url === url);
  const radioList = filter === 'all' ? radio?.slice(0, 5) : radio;

  return (
    <section className="panel-section search">
      <div style={{ display: hideBar ? 'none' : 'contents' }}>
      <div className={`search-bar ${full ? 'full' : ''}`}>
        <input
          className="field"
          type="search"
          enterKeyHint="search"
          placeholder={filter === 'radio' ? 'Zoek een zender' : filter === 'spotify' ? 'Wat wil je horen?' : 'Zenders, artiesten, nummers'}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onFocus={() => onFull?.(true)}
          // Enter = klaar met typen: toetsenbord weg, resultaten in beeld.
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {full && (
          <button className="search-cancel" onClick={() => onFull?.(false)}>
            Annuleren
          </button>
        )}
      </div>
      <div className="sw" role="radiogroup" aria-label="Zoeken in">
        {(
          [
            ['all', 'Alles', ''],
            ['radio', 'Radio', ''],
            ['spotify', 'Spotify', 'g'],
          ] as [Filter, string, string][]
        ).map(([id, label, cls]) => (
          <button key={id} role="radio" aria-checked={filter === id} className={`${filter === id ? 'on' : ''} ${cls}`} onClick={() => onFilter(id)}>
            <i aria-hidden />
            {label}
          </button>
        ))}
      </div>

      {showRecent && (
        <div className="block">
          <div className="block-head">
            <h2 className="engraved">Recent gezocht</h2>
            <button
              className="link"
              onClick={() => {
                clearRecent();
                setRecent([]);
              }}
            >
              Wissen
            </button>
          </div>
          <ul className="rows">
            {recent.map((it) => (
              <li key={it.uri} className="row">
                <button className="row-main" onClick={() => onPickRecent?.(it)}>
                  {it.image ? (
                    <img className={`row-art ${it.kind === 'artist' ? 'round' : ''}`} src={it.image} alt="" loading="lazy" />
                  ) : (
                    <span className={`row-art blank ${it.kind === 'artist' ? 'round' : ''}`} />
                  )}
                  <span className="row-text">
                    <span className="row-title">{it.name}</span>
                    <span className="row-sub">{it.kind === 'album' ? it.subtitle : `${RECENT_KIND[it.kind]}${it.kind !== 'artist' && it.subtitle ? ` · ${it.subtitle}` : ''}`}</span>
                  </span>
                </button>
                <button
                  className="track-act"
                  onClick={() => {
                    removeRecent(it.uri);
                    setRecent(recentItems());
                  }}
                  aria-label={`${it.name} uit Recent gezocht halen`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!query.trim() && !showRecent && (
        <p className="hint">
          {filter === 'radio'
            ? 'Zoek een zender en zet hem met ☆ op je voorkeuzetoetsen.'
            : 'Zoek iets en tik om het af te spelen. Met ☆ zet je het bij je favorieten.'}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {busy && filter !== 'spotify' && <p className="hint">Zenders zoeken…</p>}
      {!busy && radio && radio.length === 0 && filter === 'radio' && <p className="hint">Geen zenders gevonden voor “{query}”.</p>}

      {radioList && radioList.length > 0 && (
        <div className="block">
          {filter === 'all' && <h2 className="engraved">Radiozenders</h2>}
          <ul className="rows">
            {radioList.map((r) => (
              <li key={r.id} className="row">
                <button className="row-main" onClick={() => onPlayRadio(r)}>
                  <Img srcs={logoSources(r)} name={r.name} className="row-art" />
                  <span className="row-text">
                    <span className="row-title">{r.name}</span>
                    <span className="row-sub">
                      <span className="lamp radio" aria-hidden />
                      {['Radio', r.country, qualityLabel(r)].filter(Boolean).join(', ')}
                    </span>
                  </span>
                </button>
                <button
                  className={`star ${pinned(r.url) ? 'on' : ''}`}
                  onClick={() => onToggleRadioPin(r)}
                  aria-pressed={pinned(r.url)}
                  aria-label={pinned(r.url) ? `${r.name} van je voorkeuzes halen` : `${r.name} op je voorkeuzes zetten`}
                >
                  {pinned(r.url) ? '★' : '☆'}
                </button>
              </li>
            ))}
          </ul>
          {filter === 'all' && radio && radio.length > 5 && (
            <button className="link-btn" onClick={() => onFilter('radio')}>
              Alle {radio.length} zenders
            </button>
          )}
        </div>
      )}
      </div>

      {filter !== 'radio' && query.trim() && (
        <div className="block">
          {filter === 'all' && !hideBar && <h2 className="engraved">Spotify</h2>}
          {spotify}
        </div>
      )}
    </section>
  );
}
