import * as sp from './spotify';
import { radioLog, type Played } from './history';
import { store } from './store';
import { isNative, webJson } from './native';

/**
 * De BitterFM-zender: een eigen 'radio' van hele nummers via Spotify.
 * De app kiest zelf de nummers uit wat je op de radio hoorde, wat je bewaarde en mooi vindt,
 * en leert van wat je overslaat of uitluistert. Alles blijft op dit toestel.
 */

const FB = 'bitterfm.mix.fb';
const CACHE = 'bitterfm.mix.found';
const NOW = 'bitterfm.mix.now';
const SIZE = 50;
/** Zoveel nieuwe radionummers per keer opzoeken in Spotify (zoeken kost tijd). */
const LOOKUPS = 60;
/** Gespeeld in de mix (blijft bewaard): uri -> tijdstip + artiest. */
const PLAYED = 'bitterfm.mix.played';
type PlayedMap = Record<string, { at: number; a: string }>;
const DAY = 24 * 3600_000;

/** Onthoud dat dit nummer in de mix speelde (ook na opnieuw starten). */
export function markPlayed(uri: string, a: string) {
  const m = read<PlayedMap>(PLAYED, {});
  m[uri] = { at: Date.now(), a };
  // Alleen de laatste 30 dagen bewaren.
  for (const [k, v] of Object.entries(m)) if (Date.now() - v.at > 30 * DAY) delete m[k];
  write(PLAYED, m);
}

type Fb = { s: number; f: number; at: number; a: string };

function read<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* negeren */
  }
}

/** Vergelijkbare titel: kleine letters, zonder '(Remastered)', '- Live' en leestekens. */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s*[([].*?[)\]]/g, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/[^a-z0-9]/g, '');
const firstArtist = (a: string) => norm(a.split(/,|&| feat\.? | ft\.? | x /i)[0] ?? a);

interface Cand {
  uri: string;
  title: string;
  artist: string;
  score: number;
  /** Releasedatum, als bekend. */
  d?: string;
  /** Waar het nummer vandaan komt (zichtbaar in de speler). */
  src: string;
  /** Eerste artiest (Spotify-id), om de genres te controleren. */
  aid?: string;
  /** Uit een bron die Gijs zelf vertrouwt (Gehoord, Pinguin): geen genrecontrole. */
  trusted: boolean;
}

/* Alleen muziek die past: genres van de artiest volgens Spotify. */
const GENRE_CACHE = 'bitterfm.mix.genres';
const GOOD = /indie|garage|alt|punk|americana|country|folk|rock|grunge|shoegaze|emo|new wave|post-|psych|lo-fi|singer-songwriter|britpop|surf|stoner|noise|slowcore|jangle|dream pop|power pop|kraut/i;
const BAD = /hip hop|rap|trap|drill|dutch|nederpop|levenslied|schlager|edm|dance|house|techno|k-pop|reggaeton|latin|r&b|eurovision|pop dance|teen pop|hardstyle|hard style|rawstyle|gabber|frenchcore|uptempo|happy hardcore|speedcore|terrorcore|jumpstyle|hands up|big room|dubstep|drum and bass|dnb|trance|hyperpop|phonk|bubblegum bass|nightcore/i;
const fits = (g: string[]) => g.some((x) => GOOD.test(x)) && !g.some((x) => BAD.test(x));
/** Voor Gehoord/Pinguin: alleen de harde dance eruit (Nederlandse indie e.d. mag daar wel). */
const HARD = /hardstyle|hard style|rawstyle|gabber|frenchcore|uptempo|happy hardcore|hardcore techno|speedcore|terrorcore|jumpstyle|hands up|big room|edm|hard dance|nightcore/i;
/** Hardstyle/gabber en aanverwanten herken je vaak ook aan de titel (remix-versies van gewone nummers). */
/** Gijs 3 dec: DB Gang heeft ook EDM en andere elektronische muziek; die eruit (ook 'indie electronica' e.d.). */
const ELECTRO = /electro|edm|dance|house|techno|trance|dubstep|drum and bass|\bdnb\b|idm|ambient|downtempo|synthwave|future bass|uk garage|bass music|breakbeat|jungle|footwork|hyperpop|club|\brave|big beat|chillwave|lo-fi beats|melodic bass/i;
const ELECTRO_TITLE = /remix|extended mix|club mix|vip mix|dub mix|\bmixed\b/i;
const BAD_TITLE = /hardstyle|hard style|rawstyle|gabber|frenchcore|uptempo|hardcore (remix|edit|mix)|nightcore|sped up|hypertechno|techno (remix|edit|mix)|bootleg/i;

/** Hoe nieuw: maanden sinds de release (onbekend = oud). */
function months(d?: string): number {
  if (!d) return 999;
  const t = Date.parse(d.length === 4 ? `${d}-07-01` : d.length === 7 ? `${d}-15` : d);
  return Number.isNaN(t) ? 999 : (Date.now() - t) / (30 * 24 * 3600_000);
}
const isNew = (d?: string) => months(d) <= 12;
/** Extra punten voor nieuwe releases: hoe verser, hoe meer. */
const fresh = (d?: string) => {
  const m = months(d);
  return m <= 3 ? 4 : m <= 6 ? 3 : m <= 12 ? 1.5 : 0;
};

type Found = { u: string; d?: string; a?: string } | string | null;
const foundUri = (f: Found | undefined) => (typeof f === 'string' ? f : f?.u ?? null);
const foundDate = (f: Found | undefined) => (typeof f === 'string' ? undefined : f?.d);

/** Radionummers: uit de lange lijst plus 'Eerder gedraaid' per zender (die bestond al eerder). */
function radioPlays(): Played[] {
  const per = read<Record<string, Played[]>>('bitterfm.played', {});
  const seen = new Set<string>();
  const old = Object.entries(per).flatMap(([station, l]) => l.map((p) => ({ ...p, station })));
  return [...radioLog(), ...old].filter((p) => {
    const k = `${norm(p.title)}|${p.at}`;
    return !!p.title && !!p.artist && !seen.has(k) && !!seen.add(k);
  });
}

/**
 * Spotify Wrapped van Gijs. Spotify laat apps zijn eigen lijsten (37i9...) vaak niet lezen; dan een eigen kopie
 * zoeken op naam ('Wrapped', 'favoriete nummers van', 'Your Top Songs').
 */
async function wrappedTracks(): Promise<sp.Item[]> {
  try {
    const t = (await sp.playlist('37i9dQZEVXgIO0W3Xo9RHO')).tracks;
    if (t.length) return t;
  } catch {
    /* niet leesbaar: eigen kopie zoeken */
  }
  const mine = (await sp.myPlaylists()).filter((p) => /wrapped|favoriete nummers van|top songs 20/i.test(p.name));
  const lists = await Promise.all(mine.map((p) => sp.playlist(p.id).then((d) => d.tracks).catch(() => [] as sp.Item[])));
  return lists.flat();
}

/** Bronnen uit 'andere zenders' (zie 2b' in buildMix). */
const STATION_SRC = new Set(['KINK', 'KEXP', 'Double J', 'Radio BOB']);

/**
 * Gijs 6 dec: 'slimmer, binnen mijn genres en verrast worden', zonder betaalde API. Elke ochtend kiest een geplande
 * Claude-taak (met Gijs' abonnement) nieuwe nummers en zet ze in ontdek.json op de branch 'ontdek' van deze repo.
 */
const ONTDEK = 'https://raw.githubusercontent.com/gbbitter/wiim-hub/ontdek/ontdek.json';
export const ONTDEK_SRC = 'Ontdekt door Claude';
type OntdekTrack = { u: string; t: string; a: string; aid?: string; d?: string; dag?: string };
async function ontdekTracks(): Promise<OntdekTrack[]> {
  const r = await fetch(`${ONTDEK}?${Math.floor(Date.now() / 600_000)}`, { cache: 'no-store' });
  if (!r.ok) return [];
  const j = (await r.json()) as { datum?: string; nummers?: OntdekTrack[] };
  // Gijs 16 dec: ontdek.json is een lopende pool van meerdere dagen (veld 'dag' per nummer), zodat je na een tijdje
  // niet luisteren nog niet-gehoorde ontdekkingen krijgt. Ouder dan 21 dagen telt niet meer.
  return (j.nummers ?? []).filter(
    (t) => t.u?.startsWith('spotify:track:') && t.t && t.a && Date.now() - Date.parse(t.dag ?? j.datum ?? '') <= 21 * DAY,
  );
}

/** Gijs 16 dec: ontdekkingen ook in Spotify-playlist 'ClaudeFM' (aanvullen), 1x per dag, bij openen app en bij mix. */
export async function syncOntdekPlaylist(list?: OntdekTrack[]) {
  const dag = new Date().toISOString().slice(0, 10);
  if (localStorage.getItem('bitterfm.ontdek.synced') === dag) return;
  localStorage.setItem('bitterfm.ontdek.synced', dag);
  try {
    const ontdek = list ?? (await ontdekTracks());
    if (!ontdek.length) throw new Error('leeg');
    await sp.appendToOwnPlaylist('bitterfm.ontdek.playlist', 'ClaudeFM', 'Elke dag nieuwe ontdekkingen door Claude voor BitterFM.', ontdek.map((t) => t.u));
  } catch {
    localStorage.removeItem('bitterfm.ontdek.synced');
  }
}

/** Stelt een nieuwe reeks nummers samen: veel nieuwe releases, aangevuld met wat je al kent. */
export async function buildMix(size = SIZE, into?: string[][]): Promise<string[]> {
  await takeNativePlayed();
  const fb = read<Record<string, Fb>>(FB, {});
  const cache = read<Record<string, Found>>(CACHE, {});
  const cands = new Map<string, Cand>();
  const add = (
    t: { uri: string; name: string; subtitle: string; released?: string; artistId?: string },
    pts: number,
    src: string,
    trusted = false,
  ) => {
    if (!t.uri?.startsWith('spotify:track:') || isBlocked(t.subtitle) || BAD_TITLE.test(t.name)) return;
    const c = cands.get(t.uri);
    if (c) {
      c.score += pts;
      if (trusted && !c.trusted) Object.assign(c, { trusted, src });
      // Ook gedraaid op Pinguin? Dan telt hij als Pinguin, niet als 'Gehoord' (hartjes op Pinguin belanden in Gehoord).
      else if ((src.startsWith('Pinguin') || src === ONTDEK_SRC || STATION_SRC.has(src) || src === 'DB Gang' || src === 'Wrapped') && c.src === 'Gehoord op de radio') c.src = src;
    } else {
      // Remasters, jubileum- en live-uitgaven hebben een nieuwe datum maar zijn oude nummers.
      const d = /remaster|anniversary|deluxe|\blive\b|re-?issue|edition/i.test(t.name) ? undefined : t.released;
      cands.set(t.uri, { uri: t.uri, title: t.name, artist: t.subtitle, score: pts + fresh(d), d, src, aid: t.artistId, trusted });
    }
  };

  // 1. Spotify. Wat mislukt, slaan we over.
  const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  // Gijs 28 nov: 'Pinguin Radio op mijn eigen zender, aangevuld met wat ik leuk vind en nieuwe muziek'.
  // Openbare Pinguin-lijsten op Spotify (wat ze draaien, gisteren, hun Radar met nieuwe muziek). Spotify laat lijsten van
  // anderen soms niet lezen: dan gewoon zonder, en blijft wat je zelf op Pinguin hoorde de bron.
  const PINGUIN_LISTS = ['7yYY5cEXypTP1UdmOiOgLe', '2JEZsH7GidmBW0Tjs8gglv', '6zWdcqysR2auQWqZANUgWM'];
  // Gijs 29 nov: 'DB Gang' van Dansende Beren (gedeelde lijst, veel nieuwe releases) als eigen bron, ruim 20%.
  const DB_GANG = '0jwBJF1IazZUqNbxz5AgIm';
  const [ontdek, heard, recent, dbGang, wrapped, ...pinLists] = await Promise.all([
    safe(ontdekTracks(), [] as OntdekTrack[]),
    safe(sp.heardTracks(), []),
    safe(sp.recentPlays(), []),
    safe(sp.playlist(DB_GANG).then((d) => d.tracks), [] as sp.Item[]),
    safe(wrappedTracks(), [] as sp.Item[]),
    ...PINGUIN_LISTS.map((id) => safe(sp.playlist(id).then((d) => d.tracks), [] as sp.Item[])),
  ]);
  // Je radioplaylist ('Gehoord') telt zwaar; likes en toptracks maar een beetje.
  // Gijs 28 nov: wel langs laten komen, maar niet de hoogste voorrang (anders 'kan ik net zo goed de playlist opzetten').
  heard.forEach((t) => add(t, 0.5, 'Gehoord op de radio', true));
  // Gijs 29 nov: Pinguin en DB Gang wegen even zwaar.
  dbGang.forEach((t) => add(t, 2 + fresh(t.released) * 0.5, 'DB Gang', true));
  pinLists.forEach((l) => l.forEach((t) => add(t, 2, 'Pinguin (gedraaid)', true)));
  // Gijs 2 dec: zijn Spotify Wrapped ('Jouw favoriete nummers van 2026') ook in de mix.
  wrapped.forEach((t) => add(t, 2, 'Wrapped', true));
  // Door Claude gekozen (al op genre en nieuwheid gecontroleerd): telt als vertrouwd.
  void syncOntdekPlaylist(ontdek);
  // Gijs 16 dec: al gehoorde ontdekkingen (laatste 30 dagen, in de mix of op Spotify) nooit opnieuw; verse van vandaag
  // iets voorrang, oudere die je nog niet hoorde komen daarna.
  const heardBefore = read<PlayedMap>(PLAYED, {});
  for (const r of recent) heardBefore[r.uri] = { at: r.at, a: firstArtist(r.artist) };
  ontdek
    .filter((t) => !heardBefore[t.u])
    .forEach((t) => {
      const age = Math.max(0, (Date.now() - Date.parse(t.dag ?? '')) / DAY) || 0;
      add({ uri: t.u, name: t.t, subtitle: t.a, released: t.d, artistId: t.aid }, 3 - Math.min(age, 7) * 0.15, ONTDEK_SRC, true);
    });

  // 2. Radio: alleen Pinguin (vertrouwd) en KINK (genres gecontroleerd); andere zenders niet (Gijs: te veel meuk).
  // Pinguin telt extra, vaker gehoord ook. Tijdstip telt niet mee (Gijs).
  const ids = (re: RegExp) => new Set(store.stations().filter((s) => re.test(s.name) || re.test(s.id)).map((s) => s.id));
  const pinguin = ids(/pinguin/i);
  const byKey = new Map<string, { p: Played; n: number; pin: boolean }>();
  for (const p of radioPlays()) {
    const k = `${norm(p.title)}|${firstArtist(p.artist)}`;
    const pin = !!p.station && (pinguin.has(p.station) || /pinguin/i.test(p.station));
    if (!pin) continue;
    const e = byKey.get(k);
    if (e) {
      e.n++;
      if (p.at > e.p.at) e.p = p;
    } else byKey.set(k, { p, n: 1, pin });
  }
  // Nog niet opgezochte nummers (of van voor de releasedatum): Pinguin en de vaakst gehoorde eerst.
  const todo = [...byKey.entries()]
    .filter(([k]) => !(k in cache) || typeof cache[k] === 'string' || (cache[k] && !(cache[k] as { a?: string }).a))
    .sort((a, b) => Number(b[1].pin) - Number(a[1].pin) || b[1].n - a[1].n)
    .slice(0, LOOKUPS);
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async ([k, { p }]) => {
        const t = await sp.findTrack(p.title, p.artist).catch(() => undefined);
        if (t !== undefined) cache[k] = t && firstArtist(t.subtitle) === firstArtist(p.artist) ? { u: t.uri, d: t.released, a: t.artistId } : null;
      }),
    );
  }
  write(CACHE, cache);
  for (const [k, { p, n, pin }] of byKey) {
    const uri = foundUri(cache[k]);
    const d = foundDate(cache[k]);
    const aid = typeof cache[k] === 'object' ? (cache[k] as { a?: string } | null)?.a : undefined;
    // Pinguin draait veel nieuwe releases: die krijgen de meeste voorrang.
    // Andere zenders (bijv. KINK DNA) draaien veel klassiekers: daarvan alleen de nieuwe nummers.
    if (uri && (pin || isNew(d)))
      add({ uri, name: p.title, subtitle: p.artist, released: d, artistId: aid }, 1.5 + Math.min(n - 1, 4) * 0.5 + (Date.now() - p.at < 3 * DAY ? 2 : Date.now() - p.at < 7 * DAY ? 1 : 0), 'Pinguin', true);
  }

  // 2b'. Andere zenders (Gijs 28 nov: 'meer zenders als bron, binnen mijn genres'): wat KINK, KEXP (Seattle), Double J
  // (Australië) en Radio BOB Alternative de afgelopen dagen draaiden, van hun eigen websites. Alleen nummers van het
  // afgelopen jaar, en de genres worden gecontroleerd (zie 2b). Per zender 15 nieuwe opzoekingen per start; de rest staat in de cache.
  type Play = { title: string; artist: string; at: number };
  const amsDay = (n: number) => new Date(Date.now() - n * DAY).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  const all = async <T,>(urls: string[], map: (r: T) => Play[]) =>
    (await Promise.all(urls.map((u) => safe(webJson<T>(u).then(map), [] as Play[])))).flat();
  type KinkPlay = { start_datetime: string; track?: { data?: { title?: string; artist?: string } } };
  type KexpPlay = { play_type?: string; airdate: string; song?: string; artist?: string };
  type AbcPlay = { played_time: string; recording?: { title?: string; artists?: { name: string }[] } };
  type BobPlay = { airtime: string; song?: { entry?: { title?: string; artist?: { entry?: { name?: string }[] } }[] } };
  const STATIONS: { src: string; get: () => Promise<Play[]> }[] = [
    {
      src: 'KINK',
      get: () =>
        all<{ data?: KinkPlay[] }>([0, 1, 2].map((n) => `https://api.kink.nl/v2/played-tracks?stream=1&date=${amsDay(n)}&limit=400`), (r) =>
          (r.data ?? []).map((k) => ({ title: k.track?.data?.title ?? '', artist: k.track?.data?.artist ?? '', at: Date.parse(k.start_datetime) || 0 })),
        ),
    },
    {
      src: 'KEXP',
      get: () =>
        all<{ results?: KexpPlay[] }>([0, 200, 400].map((o) => `https://api.kexp.org/v2/plays/?format=json&limit=200&offset=${o}`), (r) =>
          (r.results ?? []).filter((k) => k.play_type === 'trackplay').map((k) => ({ title: k.song ?? '', artist: k.artist ?? '', at: Date.parse(k.airdate) || 0 })),
        ),
    },
    {
      src: 'Double J',
      get: () =>
        all<{ items?: AbcPlay[] }>(
          [0, 1, 2].map((n) => `https://music.abcradio.net.au/api/v1/plays/search.json?station=doublej&limit=100&order=desc&to=${new Date(Date.now() - n * 8 * 3600_000).toISOString().slice(0, 19)}Z`),
          (r) => (r.items ?? []).map((k) => ({ title: k.recording?.title ?? '', artist: (k.recording?.artists ?? []).map((x) => x.name).join(', '), at: Date.parse(k.played_time) || 0 })),
        ),
    },
    {
      src: 'Radio BOB',
      get: () =>
        all<{ result?: { entry?: BobPlay[] } }>(
          [1, 2].map((n) => `https://iris-bob.loverad.io/search.json?station=15&start=${amsDay(n)}T00:00:00&end=${amsDay(n - 1)}T00:00:00`),
          (r) =>
            (r.result?.entry ?? []).map((k) => {
              const t = k.song?.entry?.[0];
              return { title: t?.title ?? '', artist: t?.artist?.entry?.[0]?.name ?? '', at: Date.parse(k.airtime) || 0 };
            }),
        ),
    },
  ];
  const stationPlays = await Promise.all(STATIONS.map((st) => st.get().catch(() => [] as Play[])));
  for (let si = 0; si < STATIONS.length; si++) {
    const plays = new Map<string, { title: string; artist: string; n: number; at: number }>();
    for (const k of stationPlays[si]) {
      if (!k.title || !k.artist || isBlocked(k.artist)) continue;
      const key = `${norm(k.title)}|${firstArtist(k.artist)}`;
      const e = plays.get(key);
      if (e) {
        e.n++;
        e.at = Math.max(e.at, k.at);
      } else plays.set(key, { ...k, n: 1 });
    }
    const todoS = [...plays.entries()].filter(([k]) => !(k in cache)).sort((a, b) => b[1].at - a[1].at).slice(0, 15);
    for (let i = 0; i < todoS.length; i += 4) {
      await Promise.all(
        todoS.slice(i, i + 4).map(async ([k, p]) => {
          const t = await sp.findTrack(p.title, p.artist).catch(() => undefined);
          if (t !== undefined) cache[k] = t && firstArtist(t.subtitle) === firstArtist(p.artist) ? { u: t.uri, d: t.released, a: t.artistId } : null;
        }),
      );
    }
    for (const [k, p] of plays) {
      const uri = foundUri(cache[k]);
      const d = foundDate(cache[k]);
      const aid = typeof cache[k] === 'object' ? (cache[k] as { a?: string } | null)?.a : undefined;
      if (uri && isNew(d)) add({ uri, name: p.title, subtitle: p.artist, released: d, artistId: aid }, 1.5 + Math.min(p.n - 1, 3) * 0.5, STATIONS[si].src);
    }
  }
  write(CACHE, cache);

  // Gijs 29 nov: de losse 'nieuwe muziek' (genre-zoeken en 'Nieuw van ...') is eruit: 'heel veel meuk'.

  // 2b. Genres controleren. Alles buiten Gehoord/Pinguin moet bekende, passende genres hebben (Gijs: geen meuk,
  // geen hardstyle/gabber). Ook Gehoord/Pinguin gaat eruit bij een duidelijk verkeerd genre.
  const gcache = read<Record<string, string[]>>(GENRE_CACHE, {});
  const need = [...new Set([...cands.values()].filter((c) => c.aid && !(c.aid in gcache)).map((c) => c.aid!))];
  if (need.length) Object.assign(gcache, await sp.artistGenres(need).catch(() => ({})));
  write(GENRE_CACHE, gcache);
  for (const [uri, c] of cands) {
    const g = c.aid ? gcache[c.aid] : undefined;
    // Genres niet op te vragen (Spotify even onbereikbaar): dan alleen wat uit de genre-zoekopdracht kwam.
    const bad = c.src === 'DB Gang'
      ? ELECTRO_TITLE.test(c.title) || !!g?.some((x) => HARD.test(x) || ELECTRO.test(x)) || (!!g?.length && !fits(g) && g.some((x) => BAD.test(x)))
      : c.trusted ? g?.some((x) => HARD.test(x)) : !g?.length ? c.src !== 'Double J' : !fits(g);
    // (Spotify kent van veel kleine en nieuwe bands geen genre: die van Double J mogen dan wel;
    // KEXP en Radio BOB draaien ook hiphop/wereld resp. metal, daar moet het genre bekend zijn en passen.)
    if (bad) cands.delete(uri);
  }

  // 3. Wat al gespeeld is (in eerdere mixen en volgens Spotify): een week niet terug. Artiesten even niet.
  const played = read<PlayedMap>(PLAYED, {});
  for (const r of recent) if (!played[r.uri] || played[r.uri].at < r.at) played[r.uri] = { at: r.at, a: firstArtist(r.artist) };
  write(PLAYED, played);
  const lastArtist = new Map<string, number>();
  const artistCount = new Map<string, number>();
  for (const p of Object.values(played)) {
    lastArtist.set(p.a, Math.max(lastArtist.get(p.a) ?? 0, p.at));
    if (Date.now() - p.at < 7 * DAY) artistCount.set(p.a, (artistCount.get(p.a) ?? 0) + 1);
  }

  // 4. Leren: overgeslagen telt zwaar mee, uitgeluisterd licht. Ook per artiest.
  const art = new Map<string, number>();
  for (const f of Object.values(fb)) art.set(f.a, (art.get(f.a) ?? 0) + f.f * 0.3 - f.s * 0.6);
  const list: Cand[] = [];
  const today: Cand[] = [];
  for (const c of cands.values()) {
    const f = fb[c.uri];
    if (f && f.s >= 3 && f.f === 0) continue;
    let s = c.score + (art.get(firstArtist(c.artist)) ?? 0);
    if (f) s += f.f * 0.5 - f.s * 1.5;
    const a = firstArtist(c.artist);
    // Gijs 29 nov: minder streng. Artiest van vandaag of vaak deze week kost een beetje, niet veel.
    if (Date.now() - (lastArtist.get(a) ?? 0) < DAY) s -= 2;
    s -= Math.min(artistCount.get(a) ?? 0, 4) * 0.5;
    if (!lastArtist.has(a)) s += 1.5;
    // Toeval, zodat elke keer anders klinkt.
    const cand = { ...c, score: s + Math.random() * 3 };
    const p = played[c.uri];
    // Gijs 29 nov: 'die regel als ik het al gehoord had mag weg, minder streng maar wel afwisselend'. Alleen wat je de
    // laatste 4 uur hoorde blijft eruit (geen dubbele nummers in één luistersessie); vandaag gehoord kost wat punten.
    // Gijs 1 dec: 'opnieuw aantikken = nummers die ik al hoorde, voelt als playlist'. Daarom weer: laatste 24 uur eruit.
    if (p && Date.now() - p.at < DAY) today.push({ ...cand, score: -p.at });
    else list.push(cand);
  }
  list.sort((a, b) => b.score - a.score);
  // Nog bijna niets (bijv. Spotify gaf even geen antwoord)? Liever iets van vandaag dan helemaal niets.
  if (list.length < 30) list.push(...today.sort((a, b) => b.score - a.score).slice(0, 30 - list.length));

  // 5. Gijs 28 nov: 'Pinguin Radio op mijn zender'. Zo'n 55% Pinguin, 25% je Gehoord-lijst, 20% nieuwe muziek
  // (nieuw werk van artiesten die je hoort, nieuwe releases in je genres). Elke artiest één keer per mix.
  // Gijs 28 nov later: Gehoord is meestal ook Pinguin (dubbel) en meer zenders als bron. 29 nov: DB Gang erbij (ruim 20%).
  // Later op 29 nov: Pinguin en DB Gang even zwaar, daarna 'nieuwe muziek eruit, Pinguin iets meer'.
  // 2 dec: Wrapped erbij. 6 dec: Claude-ontdekkingen erbij (verrassing). Nu: 30% Pinguin, 20% DB Gang,
  // 20% Ontdekt door Claude, 10% andere zenders, 10% Wrapped, 10% Gehoord. Geen ontdek-lijst? Dan vullen de anderen aan.
  // Gijs 16 dec: Ontdekt door Claude 'erg verrassend en goed' -> 40%, Pinguin 20%, DB Gang 15%, zenders 10%,
  // Gehoord 10%, Wrapped 5%.
  const cat = (c: Cand) =>
    c.src.startsWith('Pinguin') ? 0 : c.src === 'Gehoord op de radio' ? 1 : STATION_SRC.has(c.src) ? 3 : c.src === 'DB Gang' ? 4 : c.src === 'Wrapped' ? 5 : c.src === ONTDEK_SRC ? 6 : 2;
  const SHARE = [0.2, 0.1, 0, 0.1, 0.15, 0.05, 0.4];
  const pools: Cand[][] = [[], [], [], [], [], [], []];
  for (const c of list) pools[cat(c)].push(c);
  const out: Cand[] = [];
  const have = [0, 0, 0, 0, 0, 0, 0];
  while (out.length < size && pools.some((p) => p.length)) {
    // De soort die het verst achterloopt op zijn deel eerst; is die op, dan de volgende.
    const order = [0, 1, 2, 3, 4, 5, 6].sort((x, y) => have[x] - SHARE[x] * (out.length + 1) - (have[y] - SHARE[y] * (out.length + 1)));
    const count = (a: string) => out.filter((c) => firstArtist(c.artist) === a).length;
    const recent = new Set(out.slice(-25).map((c) => firstArtist(c.artist)));
    // Per bron eerst een nieuwe artiest, anders een artiest die er pas één keer in zit; pas dan de volgende bron.
    const pick = () => {
      for (const k of order)
        for (const max of [1, 2]) {
          const i = pools[k].findIndex((c) => !recent.has(firstArtist(c.artist)) && count(firstArtist(c.artist)) < max);
          if (i >= 0) return pools[k].splice(i, 1)[0];
        }
      return null;
    };
    const next = pick();
    if (!next) break;
    have[cat(next)]++;
    out.push(next);
  }
  const rows = out.map((c) => [norm(c.title), c.uri, firstArtist(c.artist), c.src]);
  // Klaarzetten voor later (prepareNext): dan niet als 'huidige mix' opslaan.
  if (into) into.push(...rows);
  else {
    write(NOW, rows);
    write(NOW_AT, Date.now());
  }
  return out.map((c) => c.uri);
}

/** Waar dit nummer van de mix vandaan komt ('Pinguin', 'DB Gang', 'KEXP', ...). */
export function sourceOf(title: string): string | null {
  const k = norm(title);
  return read<string[][]>(NOW, []).find(([t]) => t === k)?.[3] ?? null;
}

/** Hoort deze titel bij de BitterFM-zender die nu loopt? Geeft uri + artiest terug. */
export function inMix(title: string): { uri: string; a: string } | null {
  const k = norm(title);
  const hit = read<[string, string, string][]>(NOW, []).find(([t]) => t === k);
  return hit ? { uri: hit[1], a: hit[2] } : null;
}

/** Onthoud of een nummer werd overgeslagen of uitgeluisterd. */
export function learn(uri: string, a: string, skipped: boolean) {
  const fb = read<Record<string, Fb>>(FB, {});
  const f = fb[uri] ?? { s: 0, f: 0, at: 0, a };
  if (skipped) f.s++;
  else f.f++;
  f.at = Date.now();
  fb[uri] = f;
  write(FB, fb);
}

/** De zender starten op de WiiM (of telefoon). */
/**
 * Een klaargezette mix voor de volgende keer (Gijs 1 dec: 'duurt erg lang voordat hij gaat spelen'). Na elke start
 * kiest de app op de achtergrond alvast de volgende reeks; de tegel speelt die dan meteen.
 */
const READY = 'bitterfm.mix.ready';
type Ready = { at: number; size: number; now: string[][] };
let preparing = false;

function takeReady(size: number): string[] | null {
  const r = read<Ready | null>(READY, null);
  write(READY, null);
  if (!r || r.size !== size || Date.now() - r.at > 12 * 3600_000) return null;
  // Wat je intussen al hoorde (laatste 24 uur) eruit, net als bij een verse mix.
  const played = read<PlayedMap>(PLAYED, {});
  const rows = r.now.filter(([, uri]) => !(played[uri] && Date.now() - played[uri].at < DAY));
  if (rows.length < 30) return null;
  write(NOW, rows);
  write(NOW_AT, Date.now());
  return rows.map(([, uri]) => uri);
}

/**
 * Gijs 1 dec: 'opnieuw aantikken voelt als een playlist die opnieuw begint, niet als een zender'. Een zender loopt
 * gewoon door: dus verder in de mix van vandaag, na het laatste nummer dat je ervan hoorde.
 */
const NOW_AT = 'bitterfm.mix.nowAt';
function continueMix(): string[] | null {
  const at = read<number>(NOW_AT, 0);
  if (Date.now() - at > 12 * 3600_000) return null;
  const played = read<PlayedMap>(PLAYED, {});
  const rows = read<string[][]>(NOW, []);
  let last = -1;
  rows.forEach(([, uri], i) => {
    if (played[uri] && played[uri].at >= at) last = i;
  });
  const rest = rows.slice(last + 1).filter(([, uri]) => !(played[uri] && Date.now() - played[uri].at < DAY));
  return rest.length >= 30 ? rest.map(([, uri]) => uri) : null;
}

function prepareNext(size: number) {
  if (preparing) return;
  preparing = true;
  // Even wachten: eerst rustig laten starten, en niet tegelijk met de start allerlei Spotify-verzoeken.
  setTimeout(async () => {
    try {
      const rows: string[][] = [];
      await buildMix(size, rows);
      if (rows.length >= 30) {
        write(READY, { at: Date.now(), size, now: rows } satisfies Ready);
        // Heeft de muurknop de mix? Dan krijgt die ook de nieuwe reeks.
        if (localStorage.getItem(KNOP_MIX)) await knopMix(rows.map(([, uri]) => uri)).catch(() => undefined);
      }
    } catch {
      /* dan de volgende keer gewoon vers kiezen */
    } finally {
      preparing = false;
    }
  }, 60_000);
}

/**
 * De mix voor de muurknop: een Spotify-playlist 'BitterFM-mix' (zonder jingles en nieuws; die regelt de app).
 * Zonder lijst erbij: een reeks uit de klaargezette of huidige mix, anders een verse.
 */
const KNOP_MIX = 'bitterfm.mix.knopPlaylist';
export async function knopMix(uris?: string[]): Promise<string> {
  if (!uris) {
    const ready = read<Ready | null>(READY, null);
    const rows = ready?.now ?? read<string[][]>(NOW, []);
    uris = rows.length >= 30 ? rows.map(([, uri]) => uri) : await buildMix(100, []);
  }
  if (uris.length < 5) throw new Error('BitterFM weet nog te weinig voor een mix.');
  return sp.syncPlaylist(KNOP_MIX, 'BitterFM-mix', uris, 'De BitterFM-mix voor de muurknop. Wordt vanzelf ververst.');
}

export async function playMix(dest: sp.Dest) {
  // Op de telefoon (Android) regelt het Android-deel de jingles en het nieuws, ook met het scherm uit.
  // In de Android-app (telefoon én WiiM) een lange lijst: ~150 nummers is zo'n 9 uur; daarna husselt hij de lijst opnieuw.
  const size = isNative ? 150 : SIZE;
  // Eerst wat de telefoon zelf bijhield (Android-deel) ophalen, zodat net gehoorde nummers niet terugkomen.
  await takeNativePlayed();
  const uris = continueMix() ?? takeReady(size) ?? (await buildMix(size));
  if (uris.length < 5) {
    throw new Error('BitterFM weet nog te weinig. Luister wat radio of bewaar nummers met het hartje, dan vult hij zich vanzelf.');
  }
  await sp.play({ uris }, dest);
  await startEngine(uris, dest);
  prepareNext(size);
  return uris.length;
}

/** De mix verder laten spelen op een ander apparaat (thuis <-> telefoon), vanaf hetzelfde nummer en dezelfde plek. */
export async function moveMix(title: string, positionMs: number, dest: sp.Dest): Promise<boolean> {
  const uris = mixFrom(title, false);
  if (!uris.length) return false;
  // De WiiM duikt soms pas na een paar tellen op in Spotify: dan één keer opnieuw proberen.
  await sp.play({ uris, positionMs }, dest).catch(async () => {
    await new Promise((r) => setTimeout(r, 3000));
    await sp.play({ uris, positionMs: positionMs + 3000 }, dest);
  });
  await startEngine(uris, dest);
  return true;
}

/** Speelt de mix, maar draait het Android-deel niet (bijv. na een update)? Dan weer aanzetten vanaf dit nummer. */
export async function ensureEngine(title: string, dest: sp.Dest) {
  if (!isNative || (await nativeRuns())) return;
  const uris = mixFrom(title, false);
  if (uris.length) await startEngine(uris, dest);
}

async function startEngine(uris: string[], dest: sp.Dest) {
  const onPhone = isNative && dest.output === 'phone';
  // Het Android-deel regelt de jingles en het nieuws, ook met het scherm uit (telefoon: NATIVE_API 70, WiiM: 71).
  if (isNative) {
    try {
      const s = store.settings();
      const deviceId = onPhone ? (await sp.findPhone())?.id : s.spotifyDeviceId;
      const base = s.updateUrl.replace(/\/$/, '');
      const jingles = Object.entries(VOICES).map(([id, ms]) => ({ url: `${base}/jingles/${id}.mp3`, ms }));
      await sp.syncTokens();
      // Oudere APK (70) kent de WiiM nog niet: dan doet de app het daar zelf, zoals voorheen.
      if (!onPhone) await sp.BitterMix.running();
      await sp.BitterMix.start({ uris, jingles, news: !!s.mixNews, deviceId: deviceId ?? '', wiimHost: onPhone ? '' : s.wiimHost });
    } catch {
      /* oudere APK: de mix speelt gewoon */
    }
  }
}

/** Andere zender of playlist gekozen: het Android-deel van de mix stoppen. */
export async function stopEngine() {
  if (!isNative) return;
  try {
    if ((await sp.BitterMix.running()).running) await sp.BitterMix.stop();
  } catch {
    /* oudere APK */
  }
}

/** Regelt het Android-deel de overgangen? Dan doet de app het niet ook nog eens. */
export async function nativeRuns(): Promise<boolean> {
  if (!isNative) return false;
  try {
    return (await sp.BitterMix.running()).running;
  } catch {
    return false;
  }
}

/** Wat de telefoon-mix speelde terwijl de app dicht was, meetellen tegen herhalingen. */
async function takeNativePlayed() {
  if (!isNative) return;
  try {
    const { played } = await sp.BitterMix.state();
    if (!played?.length) return;
    const artist = new Map(read<[string, string, string][]>(NOW, []).map((r) => [r[1], r[2]]));
    const m = read<PlayedMap>(PLAYED, {});
    for (const [uri, at] of played) m[uri] = { at, a: artist.get(uri) ?? m[uri]?.a ?? '' };
    write(PLAYED, m);
  } catch {
    /* oudere APK */
  }
}

/* ---------- Stemmetjes tussen de nummers (zoals een echte zender) ---------- */

/** Lengte van elk stemmetje in public/jingles (ms). Elk bestand begint met 0,3 s stilte (WiiM slikt anders het begin in). */
const VOICES: Record<string, number> = {
  // Roger-jingles eruit (Gijs 2 dec).
  // Eigen opname 'ook voor de kleine rockers' (28 nov) op de punkgitaar, scripts/jingle-kleine-rockers.py.
  rockers1: 9691,
  // Eigen opname 'Dit is BitterFM!' (2 dec) op de gitaar van roger1, scripts/jingle-dit-is-bitterfm.py.
  bitterfm1: 6034,
  // Eigen opname (13 dec) op de rock'n'roll-tune, scripts/jingle-rocknroll.py.
  rocknroll1: 8229,
  // nobs1 ('no bullshit, great music') eruit op wens Gijs (6 dec): 'die is slecht'. Bestand blijft nog even staan
  // zodat een mix die nu loopt (met de oude lijst) geen stilte geeft.
};
const VOICE = 'bitterfm.mix.voice';
const VOICE_RECENT = 'bitterfm.mix.voiceRecent';
type VoiceState = { last: number; hour: string };


/** Een onderbreking tussen twee nummers: een jingle of het nieuws. */
export interface Break {
  url: string;
  ms: number;
  news?: boolean;
}

/**
 * Het nieuws: NOS live op NPO Radio 1 (de NOS biedt geen los uurbulletin aan). Na het eerste nummer dat na het
 * hele uur afloopt (nooit middenin een nummer), tot ongeveer 4,5 minuut na het uur. Loopt het nummer langer dan
 * 3 minuten over het uur door, dan dit uur geen nieuws (anders hoor je alleen het staartje).
 */
const NEWS_URL = 'https://icecast.omroep.nl/radio1-bb-mp3';
const NEWS = 'bitterfm.mix.news';
const hourKey = (t: number) => {
  const d = new Date(t);
  return `${d.toDateString()} ${d.getHours()}`;
};
export function newsBreak(endsAt: number): Break | null {
  const inHour = endsAt % 3600_000;
  if (inHour > 3 * 60_000 || read<string>(NEWS, '') === hourKey(endsAt)) return null;
  return { url: NEWS_URL, ms: 4.5 * 60_000 - inHour, news: true };
}

/** Het halfuur-vak van een tijdstip ('... 13 :30'), zodat er per halfuur hooguit één jingle komt. */
const slotKey = (t: number) => `${hourKey(t)} ${t % 3600_000 >= 1800_000 ? 30 : 0}`;

/**
 * Een jingle zoals op de radio: op de klok, na het eerste nummer dat na :00 of :30 afloopt (binnen een kwartier).
 * Staat het nieuws aan, dan is het hele uur voor het nieuws en komt de jingle alleen rond :30.
 */
export function nextBreak(jingleBase: string, endsAt: number): Break | null {
  // Ook een nummer dat net voor :00/:30 afloopt (2 min) telt al: dan hoor je de jingle 'om 16 uur' (Gijs).
  const t = endsAt + 120_000;
  const inSlot = t % 1800_000;
  const half = t % 3600_000 >= 1800_000;
  if (inSlot > 17 * 60_000 || (store.settings().mixNews && !half)) return null;
  if (read<VoiceState>(VOICE, { last: 0, hour: '' }).hour === slotKey(t)) return null;
  // Om de beurt (Gijs 29 nov): de jingle die het langst niet klonk.
  const recent = read<string[]>(VOICE_RECENT, []);
  const ids = Object.keys(VOICES).sort((x, y) => (recent.indexOf(y) < 0 ? 1e9 : recent.indexOf(y)) - (recent.indexOf(x) < 0 ? 1e9 : recent.indexOf(x)));
  // Alle jingles even vaak (Gijs 2 dec): gewoon om de beurt.
  const id = ids[0];
  return { url: `${jingleBase.replace(/\/$/, '')}/jingles/${id}.mp3`, ms: VOICES[id] };
}

/** Onthoud dat er net een jingle of het nieuws was (per halfuur hooguit één). */
export function breakDone(b: Break) {
  write(VOICE, { last: Date.now(), hour: slotKey(Date.now() + 60_000) });
  const id = b.url.match(/jingles\/([^/]+)\.mp3$/)?.[1];
  if (id && !b.news) write(VOICE_RECENT, [id, ...read<string[]>(VOICE_RECENT, []).filter((x) => x !== id)]);
  if (b.news) write(NEWS, hourKey(Date.now() - 5 * 60_000));
}

/** De nummers van de mix vanaf deze titel (of na deze titel). */
export function mixFrom(title: string, after: boolean): string[] {
  const list = read<[string, string, string][]>(NOW, []);
  const i = list.findIndex(([t]) => t === norm(title));
  return i < 0 ? [] : list.slice(i + (after ? 1 : 0)).filter(([, , a]) => !blocked().has(a)).map(([, u]) => u);
}

/* ---------- Nooit meer deze artiest ---------- */

const BLOCK = 'bitterfm.mix.block';
/** Artiesten die nooit in de mix mogen (Gijs, 27 nov: Kuijpie). Namen zoals je ze ziet. */
export const blockedNames = (): string[] => {
  const l = read<string[]>(BLOCK, ['Kuijpie']);
  // Gijs 28 nov: 'geen Metallica, Volbeat of Oasis, die komen echt te vaak langs' (één keer toevoegen, daarna zelf te beheren).
  if (!read<boolean>('bitterfm.mix.block2', false)) {
    for (const n of ['Metallica', 'Volbeat', 'Oasis']) if (!l.some((x) => norm(x) === norm(n))) l.push(n);
    write(BLOCK, l);
    write('bitterfm.mix.block2', true);
  }
  return l;
};
const blocked = () => new Set(blockedNames().map(norm));
/** Staat een van de artiesten van dit nummer op de lijst? */
export const isBlocked = (artists: string) => artists.split(/,|&| feat\.? | ft\.? | x /i).some((a) => blocked().has(norm(a)));

export function blockArtist(name: string) {
  const n = name.trim();
  if (n && !blocked().has(norm(n))) write(BLOCK, [...blockedNames(), n]);
}
export function unblockArtist(name: string) {
  write(BLOCK, blockedNames().filter((x) => norm(x) !== norm(name)));
}
