import { useCallback, useEffect, useState } from 'react';
import * as sp from '../lib/spotify';
import { HeartIcon, RemoveIcon } from './Icons';
import type { Item, Kind } from '../lib/spotify';
import type { Station } from '../lib/store';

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
}

type Page = { kind: Kind | 'liked' | 'list'; id: string; title: string; items?: Item[] };

const PINNABLE: Kind[] = ['album', 'playlist', 'artist', 'show'];

export function SpotifyView(props: Props) {
  const { active, loggedIn, hasClientId, dest, stations, onTogglePin, onGoSettings, onPlayed, say, registerBack } = props;
  const [stack, setStack] = useState<Page[]>([]);

  const push = (p: Page) => {
    setStack((s) => [...s, p]);
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    registerBack(
      active && stack.length
        ? () => {
            setStack((s) => s.slice(0, -1));
            return true;
          }
        : null,
    );
  }, [active, stack.length, registerBack]);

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
        <button className="back" onClick={() => setStack((s) => s.slice(0, -1))}>
          ‹ {stack.length > 1 ? stack[stack.length - 2].title : 'Spotify'}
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
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      setSearching(true);
      setError('');
      sp.search(q)
        .then(setResults)
        .catch((e: Error) => setError(e.message))
        .finally(() => setSearching(false));
    }, 400);
    return () => clearTimeout(t);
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
          <p className="hint">Zoeken…</p>
        ) : results ? (
          <SearchResultsView ctx={ctx} r={results} q={q} onOpenList={onOpenList} />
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

function SearchResultsView({ ctx, r, q, onOpenList }: { ctx: Ctx; r: sp.SearchResults; q: string; onOpenList: (p: Page) => void }) {
  const empty = Object.values(r).every((list) => list.length === 0);
  if (empty) return <p className="hint">Niets gevonden voor “{q}”.</p>;
  return (
    <>
      {r.artists.length > 0 && <Shelf ctx={ctx} title="Artiesten" items={r.artists} />}
      {r.tracks.length > 0 && (
        <Block title="Nummers" onMore={r.tracks.length > 5 ? () => onOpenList({ kind: 'list', id: `s-tracks-${q}`, title: 'Nummers', items: r.tracks }) : undefined}>
          <TrackList ctx={ctx} items={r.tracks.slice(0, 5)} play={(t) => ctx.open(t)} showArt />
        </Block>
      )}
      {r.albums.length > 0 && <Shelf ctx={ctx} title="Albums" items={r.albums} />}
      {r.playlists.length > 0 && <Shelf ctx={ctx} title="Playlists" items={r.playlists} />}
      {r.shows.length > 0 && <Shelf ctx={ctx} title="Podcasts" items={r.shows} />}
      {r.episodes.length > 0 && (
        <Block title="Afleveringen">
          <TrackList ctx={ctx} items={r.episodes.slice(0, 5)} play={(t) => ctx.open(t)} showArt />
        </Block>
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

function Block({ title, children, onMore }: { title: string; children: React.ReactNode; onMore?: () => void }) {
  return (
    <div className="block">
      <div className="block-head">
        <h2 className="engraved">{title}</h2>
        {onMore && (
          <button className="link" onClick={onMore}>
            Alles tonen
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** Horizontale plank met hoesjes, zoals een rij platen in de kast. */
function Shelf({ ctx, title, items }: { ctx: Ctx; title: string; items: Item[] }) {
  return (
    <Block title={title}>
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
}: {
  ctx: Ctx;
  items: Item[];
  play: (t: Item, index: number) => void;
  showArt?: boolean;
  numbered?: boolean;
  /** Alleen bij eigen playlists: nummer eruit halen. */
  onRemove?: (t: Item) => void;
}) {
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const key = items.map((i) => i.uri).join();

  useEffect(() => {
    const uris = items.filter((i) => i.kind === 'track').map((i) => i.uri).slice(0, 120);
    if (!uris.length) return;
    let alive = true;
    sp.savedState(uris)
      .then((r) => alive && setSaved((s) => ({ ...s, ...r })))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const toggle = async (t: Item) => {
    const next = !saved[t.uri];
    setSaved((s) => ({ ...s, [t.uri]: next }));
    const ok = await ctx.run(
      () => sp.setSaved(t.uri, next),
      next ? `“${t.name}” opgeslagen` : `“${t.name}” verwijderd uit je opgeslagen nummers`,
      false,
    );
    if (!ok) setSaved((s) => ({ ...s, [t.uri]: !next }));
  };

  return (
    <ol className="tracks">
      {items.map((t, i) => (
        <li key={`${t.uri}-${i}`} className="track">
          <button className="track-main" onClick={() => play(t, i)}>
            {showArt ? (
              t.image ? <img className="track-art" src={t.image} alt="" loading="lazy" /> : <span className="track-art blank" />
            ) : numbered ? (
              <span className="track-no">{i + 1}</span>
            ) : null}
            <span className="row-text">
              <span className="row-title">
                {t.name}
                {t.explicit && <span className="explicit" title="Expliciet">E</span>}
              </span>
              <span className="row-sub">{[t.subtitle, fmt(t.durationMs)].filter(Boolean).join(', ')}</span>
            </span>
          </button>
          {t.kind === 'track' && (
            <button
              className={`track-act heart-sm ${saved[t.uri] ? 'on' : ''}`}
              onClick={() => toggle(t)}
              aria-pressed={!!saved[t.uri]}
              aria-label={saved[t.uri] ? `${t.name} niet meer opslaan` : `${t.name} opslaan`}
            >
              <HeartIcon filled={!!saved[t.uri]} />
            </button>
          )}
          {onRemove && (
            <button className="track-act" onClick={() => onRemove(t)} aria-label={`${t.name} uit deze playlist halen`}>
              <RemoveIcon />
            </button>
          )}
          <button
            className="track-act"
            onClick={() => ctx.run(() => sp.addToQueue(t.uri, ctx.dest), `“${t.name}” staat in de wachtrij`)}
            aria-label={`${t.name} in de wachtrij zetten`}
          >
            +
          </button>
        </li>
      ))}
    </ol>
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
  if (!d) return <p className="hint">Laden…</p>;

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
          <p className="row-sub">{h.subtitle}</p>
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

/** Een eerder geladen lijst nummers, op volledige lengte. */
function ListPage({ ctx, page }: { ctx: Ctx; page: Page }) {
  const items = page.items ?? [];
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
