import { useCallback, useEffect, useRef, useState } from 'react';
import * as sp from '../lib/spotify';
import { DiscIcon, HeartIcon, PersonIcon, PlusIcon, RemoveIcon } from './Icons';
import type { Item, Kind } from '../lib/spotify';
import type { Station } from '../lib/store';
import { addRecent } from '../lib/recent';

/*
 * Bladeren door Spotify: je bibliotheek, zoeken, en doorklikken naar
 * artiesten, albums, playlists en podcasts. Alles speelt af op de WiiM.
 */

interface Props {
  active: boolean;
  loggedIn: boolean;
  hasClientId: boolean;
  dest: sp.Dest;
  stations: Station[];
  onTogglePin: (item: Item) => void;
  onGoSettings: () => void;
  onPlayed: () => void;
  say: (text: string, tone?: 'ok' | 'err') => void;
  /** Laat de Android-terugknop eerst binnen Spotify teruggaan. */
  registerBack: (fn: (() => boolean) | null) => void;
  /** Zoekterm van buitenaf (zoekscherm); dan geen eigen zoekveld en geen bibliotheek. */
  query?: string;
  /** Extra blok boven de bibliotheek (verder luisteren, favorieten). */
  header?: React.ReactNode;
  /** Meldt hoe diep je bent doorgeklikt (0 = zoekresultaten/bibliotheek). */
  onDepth?: (depth: number) => void;
  /** Open meteen dit item (artiest vanuit de grote speler, of iets uit 'Recent gezocht'). */
  openItem?: Item | null;
  onItemOpened?: () => void;
}

type Page = { kind: Kind | 'liked' | 'list'; id: string; title: string; items?: Item[]; scrollY?: number };

const PINNABLE: Kind[] = ['album', 'playlist', 'artist', 'show'];

export function SpotifyView(props: Props) {
  const { active, loggedIn, hasClientId, dest, stations, onTogglePin, onGoSettings, onPlayed, say, registerBack } = props;
  const [stack, setStack] = useState<Page[]>([]);
  const { onDepth } = props;

  const push = (p: Page) => {
    setStack((s) => [...s, { ...p, scrollY: window.scrollY }]);
    window.scrollTo({ top: 0 });
  };
  // Terug = waar je was, ook in de lijst met zoekresultaten.
  const pop = useCallback(() => {
    setStack((s) => {
      const y = s[s.length - 1]?.scrollY ?? 0;
      requestAnimationFrame(() => window.scrollTo({ top: y }));
      return s.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    registerBack(
      active && stack.length
        ? () => {
            pop();
            return true;
          }
        : null,
    );
  }, [active, stack.length, registerBack, pop]);

  useEffect(() => onDepth?.(stack.length), [stack.length, onDepth]);

  const { openItem, onItemOpened } = props;
  useEffect(() => {
    if (!openItem) return;
    onItemOpened?.();
    if (props.query !== undefined) addRecent(openItem);
    if (openItem.kind === 'track' || openItem.kind === 'episode') return open(openItem);
    setStack([{ kind: openItem.kind, id: openItem.id, title: openItem.name, scrollY: 0 }]);
    window.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openItem]);
  useEffect(() => () => onDepth?.(0), [onDepth]);

  const isPinned = (uri: string) => stations.some((s) => s.kind === 'spotify' && s.uri === uri);

  const run = useCallback(
    async (fn: () => Promise<unknown>, done?: string, played = true) => {
      try {
        await fn();
        if (done) say(done);
        // Alleen na echt afspelen: anders stopt bijv. de radio op de telefoon.
        if (played) onPlayed();
        return true;
      } catch (e) {
        say((e as Error).message, 'err');
        return false;
      }
    },
    [say, onPlayed],
  );

  const open = (item: Item) => {
    // Vanuit de zoekresultaten: onthouden voor 'Recent gezocht'.
    if (props.query !== undefined && stack.length === 0) addRecent(item);
    if (item.kind === 'track' || item.kind === 'episode') {
      void run(() =>
        sp.play(item.kind === 'track' && item.albumUri ? { contextUri: item.albumUri, offsetUri: item.uri } : { uris: [item.uri] }, dest),
      );
    } else push({ kind: item.kind, id: item.id, title: item.name });
  };

  const ctx: Ctx = { dest, open, run, isPinned, onTogglePin };

  if (!loggedIn) {
    return (
      <section className="panel-section empty">
        <p>Koppel Spotify om alles uit je Spotify op de WiiM af te spelen.</p>
        {hasClientId ? (
          <button className="btn" onClick={() => sp.login().catch((e: Error) => say(e.message, 'err'))}>
            Inloggen bij Spotify
          </button>
        ) : (
          <button className="btn" onClick={onGoSettings}>
            Spotify instellen
          </button>
        )}
      </section>
    );
  }

  const top = stack[stack.length - 1];

  return (
    <section className="panel-section spotify">
      {sp.needsReauth() && (
        <div className="notice">
          <p>Log opnieuw in bij Spotify om je bibliotheek, toppers en podcasts te zien.</p>
          <button className="btn" onClick={() => sp.login().catch((e: Error) => say(e.message, 'err'))}>
            Opnieuw inloggen
          </button>
        </div>
      )}

      {top && (
        <button className="back" onClick={pop}>
          ‹ {stack.length > 1 ? stack[stack.length - 2].title : props.query !== undefined ? 'Zoeken' : 'Spotify'}
        </button>
      )}

      {/* Startpagina blijft gemount, zodat zoekterm en scrollpositie bewaard blijven. */}
      <div hidden={!!top}>
        <Home ctx={ctx} active={active && !top} onOpenList={(p) => push(p)} query={props.query} header={props.header} />
      </div>

      {top && (top.kind === 'liked' ? (
        <LikedPage key="liked" ctx={ctx} />
      ) : top.kind === 'list' ? (
        <ListPage key={top.id} ctx={ctx} page={top} />
      ) : top.kind === 'artist' ? (
        <ArtistPage key={`artist:${top.id}`} ctx={ctx} id={top.id} onOpenList={push} />
      ) : (
        <DetailPage key={`${top.kind}:${top.id}`} ctx={ctx} kind={top.kind} id={top.id} />
      ))}
    </section>
  );
}

interface Ctx {
  dest: sp.Dest;
  open: (item: Item) => void;
  run: (fn: () => Promise<unknown>, done?: string, played?: boolean) => Promise<boolean>;
  isPinned: (uri: string) => boolean;
  onTogglePin: (item: Item) => void;
}

/* ---------------- Startpagina: zoeken + bibliotheek ---------------- */

const cache = new Map<string, Item[]>();

function useLoad(key: string, enabled: boolean, load: () => Promise<Item[]>) {
  const [items, setItems] = useState<Item[] | null>(cache.get(key) ?? null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled || cache.has(key)) return;
    let alive = true;
    load()
      .then((r) => {
        cache.set(key, r);
        if (alive) setItems(r);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return { items, error };
}

function Home({
  ctx,
  active,
  onOpenList,
  query,
  header,
}: {
  ctx: Ctx;
  active: boolean;
  onOpenList: (p: Page) => void;
  query?: string;
  header?: React.ReactNode;
}) {
  const [ownQ, setQ] = useState('');
  const external = query !== undefined;
  const q = external ? query : ownQ;
  const [results, setResults] = useState<sp.SearchResults | null>(null);
  /** De zoekterm waar 'results' bij hoort (kan even achterlopen op wat je typt). */
  const [resQ, setResQ] = useState('');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    // Alleen het antwoord op de laatste zoekterm tonen, niet een trager eerder antwoord.
    let alive = true;
    const t = setTimeout(() => {
      setSearching(true);
      setError('');
      const term = q.trim();
      sp.search(term)
        .then((r) => {
          if (!alive) return;
          setResults(r);
          setResQ(term);
        })
        .catch((e: Error) => alive && setError(e.message))
        .finally(() => alive && setSearching(false));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <>
      {!external && (
        <input
          className="field"
          type="search"
          enterKeyHint="search"
          placeholder="Zoek in je Spotify"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      {error && <p className="error">{error}</p>}
      {q.trim() ? (
        searching && !results ? (
          <Skeleton rows={6} />
        ) : results ? (
          <SearchResultsView ctx={ctx} r={results} q={resQ} />
        ) : null
      ) : external ? null : (
        <>
          {header}
          <Library ctx={ctx} active={active} onOpenList={onOpenList} />
        </>
      )}
    </>
  );
}

type Chip = 'all' | sp.SearchType;
const CHIPS: [Chip, string, keyof sp.SearchResults | null][] = [
  ['all', 'Alles', null],
  ['artist', 'Artiesten', 'artists'],
  ['track', 'Nummers', 'tracks'],
  ['album', 'Albums', 'albums'],
  ['playlist', 'Playlists', 'playlists'],
  ['show', 'Podcasts', 'shows'],
  ['episode', 'Afleveringen', 'episodes'],
];

const norm = (x: string) =>
  x
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]/g, '');

/** Zoals Spotify: één 'beste resultaat'. Artiest als de naam klopt, anders nummer of album. */
function topResult(r: sp.SearchResults, q: string): Item | undefined {
  const n = norm(q);
  const exact = (it?: Item) => !!it && norm(it.name) === n;
  const [ar, tr, al, pl, sh] = [r.artists[0], r.tracks[0], r.albums[0], r.playlists[0], r.shows[0]];
  if (exact(ar)) return ar;
  if (exact(tr)) return tr;
  if (exact(al)) return al;
  if (ar && n.length >= 3 && norm(ar.name).startsWith(n)) return ar;
  if (exact(pl) || exact(sh)) return exact(pl) ? pl : sh;
  return ar ?? tr ?? al ?? pl ?? sh;
}

const KIND_LABEL: Record<Kind, string> = {
  artist: 'Artiest',
  track: 'Nummer',
  album: 'Album',
  playlist: 'Playlist',
  show: 'Podcast',
  episode: 'Aflevering',
};

function SearchResultsView({ ctx, r, q }: { ctx: Ctx; r: sp.SearchResults; q: string }) {
  const [chip, setChip] = useState<Chip>('all');
  const chips = CHIPS.filter(([, , key]) => !key || r[key].length > 0);
  const empty = chips.length === 1;
  if (empty) return <p className="hint">Niets gevonden voor “{q}”. Controleer de spelling of probeer minder woorden.</p>;
  const current = chips.some(([c]) => c === chip) ? chip : 'all';
  const top = topResult(r, q);
  const tracks = r.tracks.filter((t) => t.uri !== top?.uri).slice(0, 4);
  const shelf = (title: string, items: Item[], c: Chip) =>
    items.length > 0 && <Shelf ctx={ctx} title={title} items={items.filter((i) => i.uri !== top?.uri)} onMore={() => setChip(c)} />;

  return (
    <>
      <div className="chips" role="tablist" aria-label="Soort resultaat">
        {chips.map(([c, label]) => (
          <button
            key={c}
            role="tab"
            aria-selected={current === c}
            className={current === c ? 'on' : ''}
            onClick={() => {
              setChip(c);
              window.scrollTo({ top: 0 });
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {current === 'all' ? (
        <>
          {top && (
            <Block title="Beste resultaat">
              <TopCard ctx={ctx} item={top} />
            </Block>
          )}
          {tracks.length > 0 && (
            <Block title="Nummers" onMore={r.tracks.length > 4 ? () => setChip('track') : undefined}>
              <TrackList ctx={ctx} items={tracks} play={(t) => ctx.open(t)} showArt />
            </Block>
          )}
          {shelf('Artiesten', r.artists, 'artist')}
          {shelf('Albums', r.albums, 'album')}
          {shelf('Playlists', r.playlists, 'playlist')}
          {shelf('Podcasts', r.shows, 'show')}
          {r.episodes.length > 0 && (
            <Block title="Afleveringen" onMore={r.episodes.length > 3 ? () => setChip('episode') : undefined}>
              <TrackList ctx={ctx} items={r.episodes.slice(0, 3)} play={(t) => ctx.open(t)} showArt />
            </Block>
          )}
        </>
      ) : (
        <TypeResults key={`${current}:${q}`} ctx={ctx} q={q} type={current} first={r[CHIPS.find(([c]) => c === current)![2]!]} />
      )}
    </>
  );
}

/** Groot vak bovenaan, zoals Spotify's 'Beste resultaat', met een afspeelknop. */
function TopCard({ ctx, item }: { ctx: Ctx; item: Item }) {
  const playIt = () =>
    item.kind === 'track' || item.kind === 'episode'
      ? ctx.open(item)
      : ctx.run(() => sp.play({ contextUri: item.uri }, ctx.dest));
  return (
    <div className={`top-card top-${item.kind}`}>
      <button className="top-main" onClick={() => ctx.open(item)}>
        {item.image ? <img className="top-art" src={item.image} alt="" /> : <span className="top-art blank" />}
        <span className="top-name">{item.name}</span>
        <span className="row-sub">
          <span className="top-kind">{KIND_LABEL[item.kind]}</span>
          {item.kind !== 'artist' && item.subtitle ? ` · ${item.subtitle}` : ''}
        </span>
      </button>
      <button className="play-fab" onClick={() => void playIt()} aria-label={`${item.name} afspelen`}>
        ▶
      </button>
    </div>
  );
}

/** Alle resultaten van één soort, met doorladen zodra je onderaan komt. */
function TypeResults({ ctx, q, type, first }: { ctx: Ctx; q: string; type: sp.SearchType; first: Item[] }) {
  const [items, setItems] = useState<Item[]>(first);
  const [done, setDone] = useState(first.length < 10);
  const [busy, setBusy] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  const more = useCallback(async () => {
    if (busy || done) return;
    setBusy(true);
    try {
      const next = await sp.searchType(q, type, items.length);
      setItems((prev) => {
        const have = new Set(prev.map((x) => x.uri));
        return [...prev, ...next.filter((x) => !have.has(x.uri))];
      });
      if (next.length < 10 || items.length + next.length >= 100) setDone(true);
    } catch {
      setDone(true);
    } finally {
      setBusy(false);
    }
  }, [busy, done, q, type, items.length]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || done) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && void more(), { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [more, done]);

  return (
    <>
      {type === 'track' || type === 'episode' ? (
        <TrackList ctx={ctx} items={items} play={(t) => ctx.open(t)} showArt />
      ) : (
        <ul className="rows">
          {items.map((it) => (
            <li key={it.uri} className="row">
              <button className="row-main" onClick={() => ctx.open(it)}>
                {it.image ? (
                  <img className={`row-art ${it.kind === 'artist' ? 'round' : ''}`} src={it.image} alt="" loading="lazy" />
                ) : (
                  <span className={`row-art blank ${it.kind === 'artist' ? 'round' : ''}`} />
                )}
                <span className="row-text">
                  <span className="row-title">{it.name}</span>
                  <span className="row-sub">{it.kind === 'artist' ? 'Artiest' : it.subtitle}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!done && (
        <div ref={sentinel} className="hint">
          {busy ? 'Meer laden…' : ''}
        </div>
      )}
    </>
  );
}

function Library({ ctx, active, onOpenList }: { ctx: Ctx; active: boolean; onOpenList: (p: Page) => void }) {
  const recent = useLoad('recent', active, sp.recentlyPlayed);
  const playlists = useLoad('playlists', active, sp.myPlaylists);
  const topArtists = useLoad('topArtists', active, sp.topArtists);
  const albums = useLoad('albums', active, sp.savedAlbums);
  const artists = useLoad('artists', active, sp.followedArtists);
  const topTracks = useLoad('topTracks', active, sp.topTracks);
  const shows = useLoad('shows', active, sp.savedShows);

  return (
    <>
      <button className="liked-entry" onClick={() => onOpenList({ kind: 'liked', id: 'liked', title: 'Nummers die je leuk vindt' })}>
        <span className="liked-art" aria-hidden>
          ♥
        </span>
        <span className="row-text">
          <span className="row-title">Nummers die je leuk vindt</span>
          <span className="row-sub">Je opgeslagen nummers</span>
        </span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>

      <LoadShelf ctx={ctx} title="Recent afgespeeld" load={recent} />
      <LoadShelf ctx={ctx} title="Jouw playlists" load={playlists} />
      <LoadShelf ctx={ctx} title="Je meest beluisterde artiesten" load={topArtists} />
      <LoadShelf ctx={ctx} title="Opgeslagen albums" load={albums} />
      <LoadShelf ctx={ctx} title="Artiesten die je volgt" load={artists} />
      {topTracks.items && topTracks.items.length > 0 && (
        <Block
          title="Veel gedraaid de laatste weken"
          onMore={() => onOpenList({ kind: 'list', id: 'topTracks', title: 'Veel gedraaid', items: topTracks.items! })}
        >
          <TrackList ctx={ctx} items={topTracks.items.slice(0, 5)} play={(t) => ctx.open(t)} showArt />
        </Block>
      )}
      <LoadShelf ctx={ctx} title="Je podcasts" load={shows} />
    </>
  );
}

function LoadShelf({ ctx, title, load }: { ctx: Ctx; title: string; load: { items: Item[] | null; error: string } }) {
  if (load.error) {
    return (
      <Block title={title}>
        <p className="hint">Niet beschikbaar: {load.error}</p>
      </Block>
    );
  }
  if (!load.items) {
    return (
      <Block title={title}>
        <div className="shelf loading" aria-hidden>
          {[0, 1, 2].map((i) => (
            <span key={i} className="tile-art" />
          ))}
        </div>
      </Block>
    );
  }
  if (!load.items.length) return null;
  return <Shelf ctx={ctx} title={title} items={load.items} />;
}

/* ---------------- Bouwstenen ---------------- */

/** Grijze vlakken op de plek van wat er komt, zodat het scherm niet verspringt. */
function Skeleton({ rows, head }: { rows: number; head?: boolean }) {
  return (
    <div className="skel" aria-label="Laden" role="status">
      {head && <span className="skel-head" />}
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="skel-row">
          <span className="skel-art" />
          <span className="skel-lines">
            <span style={{ width: `${70 - ((i * 13) % 30)}%` }} />
            <span style={{ width: `${45 - ((i * 7) % 20)}%` }} />
          </span>
        </span>
      ))}
    </div>
  );
}

function Block({ title, children, onMore, moreLabel }: { title: string; children: React.ReactNode; onMore?: () => void; moreLabel?: string }) {
  return (
    <div className="block">
      <div className="block-head">
        <h2 className="engraved">{title}</h2>
        {onMore && (
          <button className="link" onClick={onMore}>
            {moreLabel ?? 'Alles tonen'}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** Horizontale plank met hoesjes, zoals een rij platen in de kast. */
function Shelf({ ctx, title, items, onMore }: { ctx: Ctx; title: string; items: Item[]; onMore?: () => void }) {
  if (!items.length) return null;
  return (
    <Block title={title} onMore={onMore}>
      <div className="shelf">
        {items.map((it) => (
          <button key={it.uri} className={`tile tile-${it.kind}`} onClick={() => ctx.open(it)}>
            {it.image ? <img className="tile-art" src={it.image} alt="" loading="lazy" /> : <span className="tile-art blank" />}
            <span className="tile-name">{it.name}</span>
            <span className="tile-sub">{it.subtitle}</span>
          </button>
        ))}
      </div>
    </Block>
  );
}

const fmt = (ms?: number) => {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} u` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function TrackList({
  ctx,
  items,
  play,
  showArt,
  numbered,
  onRemove,
  albumId,
}: {
  ctx: Ctx;
  items: Item[];
  play: (t: Item, index: number) => void;
  showArt?: boolean;
  numbered?: boolean;
  /** Alleen bij eigen playlists: nummer eruit halen. */
  onRemove?: (t: Item) => void;
  /** Op een albumpagina: geen 'Ga naar album' naar hetzelfde album. */
  albumId?: string;
}) {
  const [menu, setMenu] = useState<Item | null>(null);

  return (
    <>
      <ol className="tracks">
        {items.map((t, i) => (
          <li key={`${t.uri}-${i}`} className="track">
            <button className="track-main" onClick={() => play(t, i)}>
              {numbered && <span className="track-no">{i + 1}</span>}
              {showArt && (t.image ? <img className="track-art" src={t.image} alt="" loading="lazy" /> : <span className="track-art blank" />)}
              <span className="row-text">
                <span className="row-title">
                  {t.name}
                  {t.explicit && <span className="explicit" title="Expliciet">E</span>}
                </span>
                <span className="row-sub">{[t.subtitle, fmt(t.durationMs)].filter(Boolean).join(', ')}</span>
              </span>
            </button>
            <button className="track-act track-more" onClick={() => setMenu(t)} aria-label={`Meer opties voor ${t.name}`}>
              ⋯
            </button>
          </li>
        ))}
      </ol>
      {menu && (
        <TrackMenu
          ctx={ctx}
          t={menu}
          albumId={albumId}
          onRemove={onRemove}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/** Zoals Spotify's ⋯-menu: opslaan, wachtrij, naar artiest of album. */
function TrackMenu({
  ctx,
  t,
  albumId,
  onRemove,
  onClose,
}: {
  ctx: Ctx;
  t: Item;
  albumId?: string;
  onRemove?: (t: Item) => void;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<boolean | null>(null);
  useEffect(() => {
    if (t.kind !== 'track') return;
    let alive = true;
    sp.savedState([t.uri])
      .then((r) => alive && setSaved(!!r[t.uri]))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [t]);

  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const go = (item: Item) => act(() => ctx.open(item));

  return (
    <div className="scrim" onClick={onClose}>
      <div className="action-sheet" role="dialog" aria-label={`Opties voor ${t.name}`} onClick={(e) => e.stopPropagation()}>
        <div className="action-head">
          {t.image ? <img className="track-art" src={t.image} alt="" /> : <span className="track-art blank" />}
          <span className="row-text">
            <span className="row-title">{t.name}</span>
            <span className="row-sub">{t.subtitle}</span>
          </span>
        </div>
        {t.kind === 'track' && (
          <button
            className="action"
            disabled={saved === null}
            onClick={act(() => {
              const next = !saved;
              void ctx.run(
                () => sp.setSaved(t.uri, next),
                next ? `“${t.name}” opgeslagen en in ${sp.heardName()}` : `“${t.name}” verwijderd uit je opgeslagen nummers`,
                false,
              );
            })}
          >
            <HeartIcon filled={!!saved} />
            {saved ? 'Niet meer opslaan' : 'Opslaan bij Nummers die je leuk vindt'}
          </button>
        )}
        <button className="action" onClick={act(() => void ctx.run(() => sp.addToQueue(t.uri, ctx.dest), `“${t.name}” staat in de wachtrij`, false))}>
          <PlusIcon />
          In de wachtrij
        </button>
        {t.artistId && t.artistName && (
          <button className="action" onClick={go({ kind: 'artist', id: t.artistId, uri: `spotify:artist:${t.artistId}`, name: t.artistName, subtitle: '' })}>
            <PersonIcon />
            Ga naar artiest
          </button>
        )}
        {t.albumId && t.albumId !== albumId && (
          <button className="action" onClick={go({ kind: 'album', id: t.albumId, uri: t.albumUri ?? `spotify:album:${t.albumId}`, name: t.albumName ?? 'Album', subtitle: '' })}>
            <DiscIcon />
            Ga naar album
          </button>
        )}
        {onRemove && (
          <button className="action" onClick={act(() => onRemove(t))}>
            <RemoveIcon />
            Uit deze playlist halen
          </button>
        )}
        <button className="action cancel" onClick={onClose}>
          Sluiten
        </button>
      </div>
    </div>
  );
}

/* ---------------- Detailpagina's ---------------- */

function DetailPage({ ctx, kind, id }: { ctx: Ctx; kind: Kind; id: string }) {
  const [d, setD] = useState<sp.Detail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    sp.openDetail(kind, id)
      .then(setD)
      .catch((e: Error) => setError(e.message));
  }, [kind, id]);

  if (error) return <p className="error">{error}</p>;
  if (!d) return <Skeleton head rows={6} />;

  const h = d.head;
  const remove = async (t: Item) => {
    if (!window.confirm(`“${t.name}” uit ${h.name} halen?`)) return;
    const ok = await ctx.run(() => sp.removeFromPlaylist(id, t.uri), `“${t.name}” uit ${h.name} gehaald`, false);
    if (ok) setD((x) => (x ? { ...x, tracks: x.tracks.filter((y) => y.uri !== t.uri) } : x));
  };
  const playAll = () => ctx.run(() => sp.play({ contextUri: h.uri }, ctx.dest));
  const shuffleLabel = kind === 'artist' ? 'Afspelen' : kind === 'show' ? 'Nieuwste aflevering' : 'Afspelen';

  return (
    <div className="detail">
      <div className={`detail-head ${kind}`}>
        {h.image ? <img className="detail-art" src={h.image} alt="" /> : <span className="detail-art blank" />}
        <div className="detail-text">
          <h1 className="detail-title">{h.name}</h1>
          {kind === 'album' && h.artistId && h.artistName ? (
            <p className="row-sub">
              <button
                className="artist-link"
                onClick={() => ctx.open({ kind: 'artist', id: h.artistId!, uri: `spotify:artist:${h.artistId}`, name: h.artistName!, subtitle: '' })}
              >
                {h.artistName}
              </button>
              {h.subtitle.slice(h.subtitle.indexOf(h.artistName) + h.artistName.length).replace(/^[^,]*?,\s*/, ' · ')}
            </p>
          ) : (
            <p className="row-sub">{h.subtitle}</p>
          )}
          {d.meta && <p className="row-sub">{d.meta}</p>}
        </div>
      </div>
      <div className="detail-actions">
        <button
          className="btn"
          onClick={() =>
            kind === 'show' && d.tracks[0] ? ctx.run(() => sp.play({ uris: [d.tracks[0].uri] }, ctx.dest)) : playAll()
          }
        >
          ▶ {shuffleLabel}
        </button>
        {PINNABLE.includes(kind) && (
          <button className={`pin ${ctx.isPinned(h.uri) ? 'on' : ''}`} onClick={() => ctx.onTogglePin(h)} aria-pressed={ctx.isPinned(h.uri)}>
            {ctx.isPinned(h.uri) ? 'Op de knop ✓' : 'Zet op knop'}
          </button>
        )}
      </div>

      {d.tracksHidden && (
        <p className="hint">
          Spotify laat eigen apps de nummers van playlists van anderen niet meer zien. Afspelen werkt wel.
        </p>
      )}

      {d.tracks.length > 0 && (
        <TrackList
          ctx={ctx}
          items={d.tracks}
          numbered={kind === 'album'}
          albumId={kind === 'album' ? id : undefined}
          showArt={kind === 'playlist'}
          onRemove={kind === 'playlist' && d.editable ? remove : undefined}
          play={(t) =>
            ctx.run(() =>
              kind === 'show' ? sp.play({ uris: [t.uri] }, ctx.dest) : sp.play({ contextUri: h.uri, offsetUri: t.uri }, ctx.dest),
            )
          }
        />
      )}

      {d.albums && d.albums.length > 0 && (
        <>
          <Shelf ctx={ctx} title="Albums" items={d.albums.filter((a) => a.group !== 'single')} />
          <Shelf ctx={ctx} title="Singles en ep's" items={d.albums.filter((a) => a.group === 'single')} />
        </>
      )}
    </div>
  );
}

/* ---------------- Artiestpagina, zoals in Spotify ---------------- */

const TYPE_NL: Record<string, string> = { album: 'Album', single: 'Single', compilation: 'Verzamelalbum' };
/** '2026 · Album' (zoals Spotify onder een hoesje). */
const releaseSub = (it: Item) =>
  it.kind === 'album' ? [(it.released ?? '').slice(0, 4), TYPE_NL[it.group ?? ''] ?? 'Album'].filter(Boolean).join(' · ') : it.subtitle;
const longDate = (d?: string) => {
  if (!d) return '';
  if (d.length < 10) return d.slice(0, 4);
  return new Date(`${d}T12:00:00`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
};

type Disc = 'albums' | 'singles' | 'compilations';

const artistCache = new Map<string, sp.ArtistDetail>();

function ArtistPage({ ctx, id, onOpenList }: { ctx: Ctx; id: string; onOpenList: (p: Page) => void }) {
  const [d, setD] = useState<sp.ArtistDetail | null>(artistCache.get(id) ?? null);
  const [error, setError] = useState('');
  const [allPopular, setAllPopular] = useState(false);
  const [disc, setDisc] = useState<Disc | null>(null);

  useEffect(() => {
    if (artistCache.has(id)) return;
    let alive = true;
    sp.artistPage(id)
      .then((r) => {
        artistCache.set(id, r);
        if (alive) setD(r);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id]);

  if (error) return <p className="error">{error}</p>;
  if (!d) return <Skeleton head rows={6} />;

  const h = d.head;
  const popular = d.popular.slice(0, allPopular ? 10 : 5);
  const discs = (
    [
      ['albums', 'Albums', d.albums],
      ['singles', "Singles en ep's", d.singles],
      ['compilations', 'Verzamelalbums', d.compilations],
    ] as [Disc, string, Item[]][]
  ).filter(([, , list]) => list.length > 0);
  const shown = discs.find(([k]) => k === disc) ?? discs[0];
  const l = d.latest;

  return (
    <div className="detail artist-page">
      <div className="artist-hero">
        {h.image ? <img src={h.image} alt="" /> : <span className="blank" />}
        <h1 className="artist-name">{h.name}</h1>
      </div>
      {d.meta && <p className="row-sub artist-genres">{d.meta}</p>}
      <div className="detail-actions">
        <button className="btn" onClick={() => ctx.run(() => sp.play({ contextUri: h.uri }, ctx.dest))}>
          ▶ Afspelen
        </button>
        <button className={`pin ${ctx.isPinned(h.uri) ? 'on' : ''}`} onClick={() => ctx.onTogglePin(h)} aria-pressed={ctx.isPinned(h.uri)}>
          {ctx.isPinned(h.uri) ? 'Op de knop ✓' : 'Zet op knop'}
        </button>
      </div>

      {popular.length > 0 && (
        <Block title="Populair">
          <TrackList
            ctx={ctx}
            items={popular}
            numbered
            showArt
            play={(_, i) => ctx.run(() => sp.play({ uris: d.popular.slice(i).map((x) => x.uri) }, ctx.dest))}
          />
          {d.popular.length > 5 && (
            <button className="link-btn" onClick={() => setAllPopular((v) => !v)}>
              {allPopular ? 'Minder tonen' : 'Meer tonen'}
            </button>
          )}
        </Block>
      )}

      {l && (
        <Block title="Nieuwste release">
          <button className="latest" onClick={() => ctx.open(l)}>
            {l.image ? <img className="latest-art" src={l.image} alt="" /> : <span className="latest-art blank" />}
            <span className="row-text">
              <span className="row-title">{l.name}</span>
              <span className="row-sub">{longDate(l.released)}</span>
              <span className="row-sub">{TYPE_NL[l.group ?? ''] ?? 'Album'}</span>
            </span>
          </button>
        </Block>
      )}

      {shown && (
        <Block
          title="Discografie"
          onMore={shown[2].length > 6 ? () => onOpenList({ kind: 'list', id: `disc-${id}-${shown[0]}`, title: `${h.name}: ${shown[1]}`, items: shown[2] }) : undefined}
        >
          {discs.length > 1 && (
            <div className="chips">
              {discs.map(([k, label]) => (
                <button key={k} className={shown[0] === k ? 'on' : ''} onClick={() => setDisc(k)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="shelf">
            {shown[2].map((it) => (
              <button key={it.uri} className="tile tile-album" onClick={() => ctx.open(it)}>
                {it.image ? <img className="tile-art" src={it.image} alt="" loading="lazy" /> : <span className="tile-art blank" />}
                <span className="tile-name">{it.name}</span>
                <span className="tile-sub">{releaseSub(it)}</span>
              </button>
            ))}
          </div>
        </Block>
      )}

      {d.appearsOn.length > 0 && <Shelf ctx={ctx} title="Verschijnt op" items={d.appearsOn} />}
    </div>
  );
}

/** Een eerder geladen lijst nummers, op volledige lengte. */
function ListPage({ ctx, page }: { ctx: Ctx; page: Page }) {
  const items = page.items ?? [];
  if (items[0] && items[0].kind !== 'track' && items[0].kind !== 'episode') {
    return (
      <div className="detail">
        <h1 className="detail-title">{page.title}</h1>
        <div className="grid">
          {items.map((it) => (
            <button key={it.uri} className={`tile tile-${it.kind}`} onClick={() => ctx.open(it)}>
              {it.image ? <img className="tile-art" src={it.image} alt="" loading="lazy" /> : <span className="tile-art blank" />}
              <span className="tile-name">{it.name}</span>
              <span className="tile-sub">{releaseSub(it)}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="detail">
      <h1 className="detail-title">{page.title}</h1>
      <TrackList
        ctx={ctx}
        items={items}
        showArt
        play={(t, i) =>
          ctx.run(() =>
            t.kind === 'episode' ? sp.play({ uris: [t.uri] }, ctx.dest) : sp.play({ uris: items.slice(i, i + 100).map((x) => x.uri) }, ctx.dest),
          )
        }
      />
    </div>
  );
}

function LikedPage({ ctx }: { ctx: Ctx }) {
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const more = useCallback(async () => {
    setBusy(true);
    try {
      const r = await sp.likedTracks(items.length);
      setItems((prev) => [...prev, ...r.items]);
      setTotal(r.total);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [items.length]);

  useEffect(() => {
    void more();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const playFrom = (i: number) => ctx.run(() => sp.play({ uris: items.slice(i, i + 100).map((x) => x.uri) }, ctx.dest));

  return (
    <div className="detail">
      <div className="detail-head">
        <span className="detail-art liked-art big" aria-hidden>
          ♥
        </span>
        <div className="detail-text">
          <h1 className="detail-title">Nummers die je leuk vindt</h1>
          {total != null && <p className="row-sub">{total} nummers</p>}
        </div>
      </div>
      {items.length > 0 && (
        <div className="detail-actions">
          <button className="btn" onClick={() => playFrom(0)}>
            ▶ Afspelen
          </button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <TrackList ctx={ctx} items={items} showArt play={(_, i) => playFrom(i)} />
      {total != null && items.length < total && (
        <button className="btn ghost" onClick={more} disabled={busy}>
          {busy ? 'Laden…' : 'Meer laden'}
        </button>
      )}
    </div>
  );
}
