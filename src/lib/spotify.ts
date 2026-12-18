import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { isNative } from './native';
import { store } from './store';

/**
 * Spotify Web API met PKCE-login (geen client secret nodig).
 * Afspelen gaat via Spotify Connect: Spotify stuurt de muziek rechtstreeks
 * naar de WiiM, de telefoon is alleen de afstandsbediening.
 *
 * Gebruikt de endpoints van na de wijzigingen van februari 2026:
 * POST /me/playlists, /playlists/{id}/items, /me/library (uris als query),
 * search-limit max 10. Browse-endpoints (genres, nieuwe releases,
 * top-tracks van artiesten) bestaan niet meer voor eigen apps.
 */

const NATIVE_REDIRECT = 'nl.gijsbitter.wiimhub://callback';
const SCOPE_LIST = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-top-read',
  'user-follow-read',
  'user-library-read',
  'user-library-modify',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
];
const SCOPES = SCOPE_LIST.join(' ');

const API = 'https://api.spotify.com/v1';
/** Alle hartjes in de BitterFM-app (radio, mix en Spotify) komen in deze eigen playlist. */
export const HEARD_PLAYLIST_NAME = 'BitterFM';

interface Tokens {
  access: string;
  refresh: string;
  expires: number; // epoch ms
  scope?: string;
}

export function redirectUri() {
  return isNative ? NATIVE_REDIRECT : `${window.location.origin}/`;
}

function tokens(): Tokens | null {
  try {
    const raw = localStorage.getItem('spotifyTokens');
    return raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    return null;
  }
}

function saveTokens(t: Tokens | null, mirror = true) {
  try {
    if (t) localStorage.setItem('spotifyTokens', JSON.stringify(t));
    else localStorage.removeItem('spotifyTokens');
  } catch {
    /* negeren */
  }
  if (mirror) toNative(t);
}

/**
 * BitterFM-mix op de telefoon (Android, NATIVE_API 70): het Android-deel praat zelf met Spotify, ook met het
 * scherm uit. App en Android-deel delen één set sleutels; wie ververst, geeft de nieuwe door, zodat niemand
 * uitlogt omdat de ander de verversingssleutel al gebruikt had. Oudere APK: de aanroepen falen stil.
 */
export interface BitterMixPlugin {
  setTokens(o: { json: string | null }): Promise<void>;
  getTokens(): Promise<{ json: string | null }>;
  start(o: { uris: string[]; jingles: { url: string; ms: number }[]; news: boolean; deviceId?: string; wiimHost?: string }): Promise<void>;
  /** Vanaf NATIVE_API 71. */
  running(): Promise<{ running: boolean }>;
  exactAlarm(): Promise<{ granted: boolean }>;
  openExactAlarm(): Promise<void>;
  stop(): Promise<void>;
  state(): Promise<{ running: boolean; played: [string, number][] }>;
}
export const BitterMix = registerPlugin<BitterMixPlugin>('BitterMix');

function toNative(t: Tokens | null) {
  if (!isNative) return;
  const json = t ? JSON.stringify({ ...t, clientId: store.settings().spotifyClientId.trim() }) : null;
  BitterMix.setTokens({ json }).catch(() => undefined);
}

async function fromNative(): Promise<Tokens | null> {
  if (!isNative) return null;
  try {
    const { json } = await BitterMix.getTokens();
    if (!json) return null;
    const n = JSON.parse(json) as Tokens & { clientId?: string };
    return { access: n.access, refresh: n.refresh, expires: n.expires, scope: n.scope };
  } catch {
    return null;
  }
}

/** Heeft het Android-deel nieuwere sleutels? Dan die overnemen; anders de onze doorgeven. */
export async function syncTokens(): Promise<void> {
  if (!isNative) return;
  const t = tokens();
  const n = await fromNative();
  if (t && n && n.expires > t.expires) saveTokens(n, false);
  else if (t) toNative(t);
}

export function isLoggedIn() {
  return tokens() !== null;
}

/** Ingelogd met een oudere versie die minder rechten vroeg? Dan opnieuw inloggen. */
export function needsReauth() {
  const t = tokens();
  if (!t) return false;
  const granted = new Set((t.scope ?? '').split(' '));
  return SCOPE_LIST.some((s) => !granted.has(s));
}

export function logout() {
  saveTokens(null);
}

function b64url(bytes: ArrayBuffer | Uint8Array) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  arr.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Inloggen voor de muurknop: een eigen, losse koppeling. Spotify geeft bij elk verversen een nieuwe
 * verversingssleutel en de oude vervalt; deelden app en knop er één, dan logde de ander steeds uit.
 */
export const loginForKnop = () => login(true);

export async function login(forKnop = false) {
  const clientId = store.settings().spotifyClientId.trim();
  if (!clientId) throw new Error('Vul eerst je Spotify Client ID in bij Instellingen.');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.setItem('pkceVerifier', verifier);

  const url = new URL('https://accounts.spotify.com/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state: `${forKnop ? 'knop.' : ''}${verifier}.${clientId}`,
  }).toString();

  if (isNative) await Browser.open({ url: url.toString() });
  else window.location.href = url.toString();
}

/** Geeft true als het een koppeling voor de muurknop was (die sleutels bewaart de app niet zelf). */
async function exchange(code: string, state: string | null): Promise<boolean> {
  const forKnop = (state ?? '').startsWith('knop.');
  if (forKnop) state = state!.slice(5);
  // iPhone: de terugkeer kan in een venster zonder onze opslag landen.
  const [stateVerifier, stateClient] = (state ?? '').split('.');
  if (stateClient && !store.settings().spotifyClientId) store.saveSettings({ spotifyClientId: stateClient });
  const verifier = localStorage.getItem('pkceVerifier') || stateVerifier || '';
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: store.settings().spotifyClientId.trim(),
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`Inloggen bij Spotify mislukt (${res.status})`);
  const j = await res.json();
  localStorage.removeItem('pkceVerifier');
  if (forKnop) {
    localStorage.setItem('knopSpotify', JSON.stringify({ r: j.refresh_token, c: store.settings().spotifyClientId.trim() }));
    return true;
  }
  saveTokens({
    access: j.access_token,
    refresh: j.refresh_token,
    expires: Date.now() + j.expires_in * 1000,
    scope: j.scope,
  });
  return false;
}

/** Vangt de terugkeer na het inloggen op (deep link of ?code= in de browser). */
export function listenForLogin(onDone: (err?: Error, forKnop?: boolean) => void) {
  const handle = async (raw: string) => {
    const u = new URL(raw);
    const code = u.searchParams.get('code');
    const err = u.searchParams.get('error');
    if (!code && !err) return;
    try {
        if (err) throw new Error(err === 'access_denied' ? 'Spotify-koppeling geweigerd.' : `Spotify: ${err}`);
      const forKnop = await exchange(code!, u.searchParams.get('state'));
      onDone(undefined, forKnop);
    } catch (e) {
      onDone(e as Error);
    }
  };

  if (isNative) {
    const sub = App.addListener('appUrlOpen', async ({ url }) => {
      if (!url.startsWith(NATIVE_REDIRECT)) return;
      await Browser.close().catch(() => undefined);
      await handle(url);
    });
    return () => void sub.then((s) => s.remove());
  }

  if (window.location.search.includes('code=') || window.location.search.includes('error=')) {
    const current = window.location.href;
    window.history.replaceState({}, '', window.location.pathname);
    void handle(current);
  }
  return () => undefined;
}

/** Eén verversing tegelijk: twee tegelijk gebruikten dezelfde verversingssleutel en logden je dan uit. */
let refreshing: Promise<string> | null = null;

async function accessToken(): Promise<string> {
  const t = tokens();
  if (!t) throw new Error('Niet ingelogd bij Spotify');
  if (Date.now() < t.expires - 60_000) return t.access;
  if (!refreshing) refreshing = refreshAccess(t).finally(() => (refreshing = null));
  return refreshing;
}

async function refreshAccess(t: Tokens): Promise<string> {
  const n = await fromNative();
  if (n && n.expires > t.expires && Date.now() < n.expires - 60_000) {
    saveTokens(n, false);
    return n.access;
  }
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: t.refresh,
      client_id: store.settings().spotifyClientId.trim(),
    }),
  });
  if (!res.ok) {
    // Net ververst door het Android-deel (BitterFM-mix met scherm uit)? Dan die sleutels, niet uitloggen.
    await new Promise((r) => setTimeout(r, 1500));
    const n2 = await fromNative();
    if (n2 && n2.refresh !== t.refresh) {
      saveTokens(n2, false);
      return n2.access;
    }
    saveTokens(null);
    throw new Error('Spotify-sessie verlopen, log opnieuw in.');
  }
  const j = await res.json();
  const next: Tokens = {
    access: j.access_token,
    refresh: j.refresh_token ?? t.refresh,
    expires: Date.now() + j.expires_in * 1000,
    scope: j.scope ?? t.scope,
  };
  saveTokens(next);
  return next.access;
}

/** Spotify-foutmeldingen in gewoon Nederlands (status en reason blijven op de fout staan). */
function dutchError(status: number, reason?: string, message?: string): string {
  const m = (message ?? '').toLowerCase();
  if (status === 429) return 'Spotify vraagt even rustig aan te doen. Probeer het zo opnieuw.';
  if (reason === 'NO_ACTIVE_DEVICE' || m.includes('no active device')) return 'Geen actief Spotify-apparaat. Probeer het zo nog eens.';
  if (reason === 'PREMIUM_REQUIRED' || m.includes('premium')) return 'Hiervoor is Spotify Premium nodig.';
  if (m.includes('device not found')) return 'Spotify vindt het apparaat even niet. Probeer het zo nog eens.';
  if (m.includes('restriction violated') || (reason === 'UNKNOWN' && status === 403)) return 'Dat kan nu niet in Spotify.';
  if (status === 401) return 'Spotify-sessie verlopen, log opnieuw in.';
  if (status === 403) return 'Spotify staat dit niet toe.';
  if (status === 404) return 'Niet gevonden op Spotify.';
  if (status >= 500) return 'Spotify heeft even een storing. Probeer het zo opnieuw.';
  return message || `Spotify gaf foutcode ${status}`;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (init.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    ...init,
    headers: { ...headers, ...((init.headers as Record<string, string>) ?? {}) },
  });
  if (res.status === 204 || res.status === 202) return undefined as T;
  const text = await res.text();
  let body: { error?: { message?: string; reason?: string } } | undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    // Spotify verlaagde in 2026 voor eigen apps de maximale 'limit' van diverse
    // lijsten. Is onze limit te hoog, dan opnieuw proberen met 10 (de pagina's
    // lopen daarna gewoon door via 'next').
    if (res.status === 400 && /invalid limit/i.test(body?.error?.message ?? '') && /[?&]limit=(?!10\b)\d+/.test(path)) {
      return api<T>(path.replace(/([?&]limit=)\d+/, (_m, p1: string) => `${p1}10`), init);
    }
    const msg = dutchError(res.status, body?.error?.reason, body?.error?.message);
    const err = new Error(msg) as Error & { status?: number; reason?: string };
    err.status = res.status;
    err.reason = body?.error?.reason;
    throw err;
  }
  return body as T;
}

/* ---------- Eén vorm voor alles wat je kunt tonen en afspelen ---------- */

export type Kind = 'track' | 'album' | 'artist' | 'playlist' | 'show' | 'episode';

export interface Item {
  kind: Kind;
  id: string;
  uri: string;
  name: string;
  subtitle: string;
  image?: string;
  durationMs?: number;
  /** Voor nummers: het album, zodat afspelen daarna doorloopt. */
  albumUri?: string;
  albumId?: string;
  albumName?: string;
  artistId?: string;
  artistName?: string;
  explicit?: boolean;
  /** Voor nummers: releasedatum van het album ('2026-10-03', soms alleen '2026'). */
  released?: string;
  /** Voor albums: 'album', 'single' of 'compilation'. */
  group?: string;
}

type Img = { url: string; width?: number | null }[] | null | undefined;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>;

/** Kies een afbeelding van ongeveer de gewenste breedte (scheelt data). */
function pick(images: Img, want = 300): string | undefined {
  if (!images?.length) return undefined;
  const sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (sorted.find((i) => (i.width ?? 0) >= want) ?? sorted[sorted.length - 1]).url;
}

const names = (a: Raw[] | undefined) => (a ?? []).map((x) => x.name).join(', ');

export function toTrack(t: Raw): Item {
  return {
    kind: 'track',
    id: t.id,
    uri: t.uri,
    name: t.name,
    subtitle: names(t.artists),
    image: pick(t.album?.images, 120),
    durationMs: t.duration_ms,
    albumUri: t.album?.uri,
    albumId: t.album?.id,
    albumName: t.album?.name,
    artistId: t.artists?.[0]?.id,
    artistName: t.artists?.[0]?.name,
    explicit: t.explicit,
    released: t.album?.release_date,
  };
}

function toAlbum(a: Raw): Item {
  const year = (a.release_date ?? '').slice(0, 4);
  const type = a.album_type === 'single' ? 'Single' : a.album_type === 'compilation' ? 'Verzamelalbum' : 'Album';
  return {
    kind: 'album',
    id: a.id,
    uri: a.uri,
    name: a.name,
    subtitle: [names(a.artists), year, type].filter(Boolean).join(', '),
    image: pick(a.images),
    group: a.album_type,
    released: a.release_date,
    artistId: a.artists?.[0]?.id,
    artistName: a.artists?.[0]?.name,
  };
}

function toArtist(a: Raw): Item {
  return { kind: 'artist', id: a.id, uri: a.uri, name: a.name, subtitle: 'Artiest', image: pick(a.images) };
}

function toPlaylist(p: Raw): Item {
  const total = p.items?.total ?? p.tracks?.total;
  return {
    kind: 'playlist',
    id: p.id,
    uri: p.uri,
    name: p.name,
    subtitle: [p.owner?.display_name, total != null ? `${total} nummers` : null].filter(Boolean).join(', '),
    image: pick(p.images),
  };
}

function toShow(s: Raw): Item {
  return { kind: 'show', id: s.id, uri: s.uri, name: s.name, subtitle: s.publisher ?? 'Podcast', image: pick(s.images) };
}

function toEpisode(e: Raw, showName?: string): Item {
  const date = e.release_date ? new Date(e.release_date).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  return {
    kind: 'episode',
    id: e.id,
    uri: e.uri,
    name: e.name,
    subtitle: [showName ?? e.show?.name, date].filter(Boolean).join(', '),
    image: pick(e.images, 120),
    durationMs: e.duration_ms,
  };
}

const compact = <T,>(a: (T | null | undefined)[] | undefined) => (a ?? []).filter((x): x is T => !!x);

/* ---------- Zoeken ---------- */

export interface SearchResults {
  tracks: Item[];
  artists: Item[];
  albums: Item[];
  playlists: Item[];
  shows: Item[];
  episodes: Item[];
}

export async function search(q: string): Promise<SearchResults> {
  const r = await api<Raw>(
    `/search?type=track,artist,album,playlist,show,episode&limit=10&q=${encodeURIComponent(q)}`,
  );
  return {
    tracks: compact<Raw>(r.tracks?.items).map(toTrack),
    artists: compact<Raw>(r.artists?.items).map(toArtist),
    albums: compact<Raw>(r.albums?.items).map(toAlbum),
    playlists: compact<Raw>(r.playlists?.items).map(toPlaylist),
    shows: compact<Raw>(r.shows?.items).map(toShow),
    episodes: compact<Raw>(r.episodes?.items).map((e) => toEpisode(e)),
  };
}

export type SearchType = 'artist' | 'track' | 'album' | 'playlist' | 'show' | 'episode';
const MAPPERS: Record<SearchType, (x: Raw) => Item> = {
  artist: toArtist,
  track: toTrack,
  album: toAlbum,
  playlist: toPlaylist,
  show: toShow,
  episode: (e) => toEpisode(e),
};

/** Eén soort resultaat, per 10 (meer staat Spotify niet toe), voor 'meer laden'. */
export async function searchType(q: string, type: SearchType, offset = 0): Promise<Item[]> {
  const r = await api<Raw>(`/search?type=${type}&limit=10&offset=${offset}&q=${encodeURIComponent(q)}`);
  return compact<Raw>(r[`${type}s`]?.items).map(MAPPERS[type]);
}

/** Losse nummers zoeken (max 10 per keer), bijv. 'genre:punk year:2026'. */
export async function searchTracks(q: string, offset = 0): Promise<Item[]> {
  const r = await api<Raw>(`/search?type=track&limit=10&offset=${offset}&q=${encodeURIComponent(q)}`);
  return compact<Raw>(r.tracks?.items).map(toTrack);
}

/* ---------- Je bibliotheek ---------- */

async function paged<T>(first: string, map: (x: Raw) => T | null, max = 200): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = first;
  while (next && out.length < max) {
    const page: { items: Raw[]; next: string | null } = await api(next);
    for (const x of page.items ?? []) {
      const m = x ? map(x) : null;
      if (m) out.push(m);
    }
    next = page.next;
  }
  return out;
}

export const myPlaylists = () => paged('/me/playlists?limit=50', toPlaylist);
export const savedAlbums = () => paged('/me/albums?limit=50', (x) => (x.album ? toAlbum(x.album) : null), 100);
export const savedShows = () => paged('/me/shows?limit=50', (x) => (x.show ? toShow(x.show) : null), 100);

export async function followedArtists(): Promise<Item[]> {
  const r = await api<Raw>('/me/following?type=artist&limit=50');
  return compact<Raw>(r.artists?.items).map(toArtist);
}

export async function topArtists(): Promise<Item[]> {
  const r = await api<Raw>('/me/top/artists?limit=20&time_range=medium_term');
  return compact<Raw>(r.items).map(toArtist);
}

export async function topTracks(): Promise<Item[]> {
  const r = await api<Raw>('/me/top/tracks?limit=20&time_range=short_term');
  return compact<Raw>(r.items).map(toTrack);
}

export async function recentlyPlayed(): Promise<Item[]> {
  const r = await api<Raw>('/me/player/recently-played?limit=30');
  const seen = new Set<string>();
  return compact<Raw>(r.items)
    .map((x) => x.track && toTrack(x.track))
    .filter((t): t is Item => !!t && !seen.has(t.uri) && !!seen.add(t.uri));
}

/** Laatst gespeelde nummers (max 50) met tijdstip, ook wat via de WiiM speelde. */
export async function recentPlays(): Promise<{ uri: string; artist: string; at: number }[]> {
  const r = await api<Raw>('/me/player/recently-played?limit=50');
  return compact<Raw>(r.items)
    .filter((x) => x.track?.uri)
    .map((x) => ({ uri: x.track.uri, artist: names(x.track.artists), at: Date.parse(x.played_at) || Date.now() }));
}

/** Genres per artiest (voor de BitterFM-mix). Eerst in één keer; lukt dat niet, dan los (max 30). */
export async function artistGenres(ids: string[]): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const r = await api<Raw>(`/artists?ids=${ids.slice(i, i + 50).join(',')}`);
      for (const a of compact<Raw>(r.artists)) out[a.id] = a.genres ?? [];
    }
  } catch {
    for (let i = 0; i < Math.min(ids.length, 30); i += 5) {
      await Promise.all(
        ids.slice(i, i + 5).map(async (id) => {
          const a = await api<Raw>(`/artists/${id}`).catch(() => null);
          if (a) out[id] = a.genres ?? [];
        }),
      );
    }
  }
  return out;
}

export async function likedTracks(offset = 0): Promise<{ items: Item[]; total: number }> {
  const r = await api<Raw>(`/me/tracks?limit=50&offset=${offset}`);
  return { items: compact<Raw>(r.items).map((x) => x.track && toTrack(x.track)).filter(Boolean) as Item[], total: r.total ?? 0 };
}

/* ---------- Detailpagina's ---------- */

export interface Detail {
  head: Item;
  /** Extra regel onder de titel, bijv. "12 nummers, 48 min". */
  meta?: string;
  tracks: Item[];
  albums?: Item[];
  /** Spotify geeft de nummers van playlists van anderen niet meer vrij. */
  tracksHidden?: boolean;
  /** Eigen playlist: nummers mogen eruit. */
  editable?: boolean;
}

const totalMinutes = (items: Item[]) => Math.round(items.reduce((s, t) => s + (t.durationMs ?? 0), 0) / 60000);

export async function album(id: string): Promise<Detail> {
  const a = await api<Raw>(`/albums/${id}`);
  const head = toAlbum(a);
  const tracks: Item[] = compact<Raw>(a.tracks?.items).map((t) => toTrack({ ...t, album: a }));
  let next: string | null = a.tracks?.next ?? null;
  while (next) {
    const page: Raw = await api(next);
    tracks.push(...compact<Raw>(page.items).map((t) => toTrack({ ...t, album: a })));
    next = page.next;
  }
  return { head, tracks, meta: `${tracks.length} nummers, ${totalMinutes(tracks)} min` };
}

export async function artist(id: string): Promise<Detail> {
  const a = await artistPage(id);
  return { head: a.head, tracks: a.popular, albums: [...a.albums, ...a.singles, ...a.compilations], meta: a.meta };
}

export interface ArtistDetail {
  head: Item;
  meta?: string;
  /** Benadering van 'Populair': Spotify's top-tracks-endpoint bestaat niet meer, zoeken sorteert op populariteit. */
  popular: Item[];
  latest?: Item;
  albums: Item[];
  singles: Item[];
  compilations: Item[];
  appearsOn: Item[];
}

/** Zelfde plaat in een andere uitvoering (deluxe, remaster) telt als één. */
const releaseKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/\s*[([][^)\]]*(deluxe|remaster|expanded|edition|anniversary|version|versie)[^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*(deluxe|remaster|edition).*$/, '')
    .trim();
const byNewest = (a: Item, b: Item) => (b.released ?? '').localeCompare(a.released ?? '');

export async function artistPage(id: string): Promise<ArtistDetail> {
  const a = await api<Raw>(`/artists/${id}`);
  const quoted = `artist:"${String(a.name).replace(/"/g, '')}"`;
  const [own, appears, s1, s2] = await Promise.all([
    paged(`/artists/${id}/albums?include_groups=album,single,compilation&limit=50`, (x) => x, 150),
    api<Raw>(`/artists/${id}/albums?include_groups=appears_on&limit=10`).catch(() => null),
    api<Raw>(`/search?type=track&limit=10&q=${encodeURIComponent(quoted)}`).catch(() => null),
    api<Raw>(`/search?type=track&limit=10&offset=10&q=${encodeURIComponent(quoted)}`).catch(() => null),
  ]);

  // Populair: alleen nummers waar deze artiest echt op staat, elk nummer één keer.
  const seenT = new Set<string>();
  const popular = [...compact<Raw>(s1?.tracks?.items), ...compact<Raw>(s2?.tracks?.items)]
    .filter((t) => (t.artists ?? []).some((x: Raw) => x.id === id))
    .map(toTrack)
    .filter((t) => {
      const k = releaseKey(t.name.replace(/\s+-\s+.*$/, ''));
      if (seenT.has(k)) return false;
      seenT.add(k);
      return true;
    })
    .slice(0, 10);

  // Oudste uitvoering houden, zodat een remaster niet als 'nieuwste release' telt.
  const all = own
    .filter((x) => (x.artists ?? []).some((y: Raw) => y.id === id))
    .map(toAlbum)
    .sort((x, y) => (x.released ?? '').localeCompare(y.released ?? ''));
  const seen = new Set<string>();
  const unique = all.filter((x) => {
    const k = `${x.group}|${releaseKey(x.name)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  unique.sort(byNewest);
  const albums = unique.filter((x) => x.group === 'album');
  const singles = unique.filter((x) => x.group === 'single');
  const compilations = unique.filter((x) => x.group === 'compilation');
  const latest = [...albums, ...singles].sort(byNewest)[0];
  const appearsOn = compact<Raw>(appears?.items)
    .filter((x) => !(x.artists ?? []).some((y: Raw) => y.id === id))
    .map(toAlbum);

  const genres = (a.genres ?? []).slice(0, 3).join(', ');
  return { head: { ...toArtist(a), image: pick(a.images, 640) }, meta: genres || undefined, popular, latest, albums, singles, compilations, appearsOn };
}

export async function playlist(id: string): Promise<Detail> {
  const p = await api<Raw>(`/playlists/${id}`);
  const head = toPlaylist(p);
  const declaredTotal: number = p.items?.total ?? p.tracks?.total ?? 0;
  let tracks: Item[] = [];
  let hidden = false;
  try {
    tracks = await paged(
      `/playlists/${id}/items?limit=100`,
      (x) => {
        // Na feb 2026 heet het nummer 'item'; oudere antwoorden gebruiken 'track'.
        const t = x.item ?? (typeof x.track === 'object' ? x.track : null);
        if (!t || !t.id) return null;
        return t.type === 'episode' ? toEpisode(t) : toTrack(t);
      },
      500,
    );
  } catch (e) {
    if ((e as { status?: number }).status === 403 || (e as { status?: number }).status === 404) hidden = true;
    else throw e;
  }
  if (!tracks.length && declaredTotal > 0) hidden = true;
  const desc = (p.description ?? '').replace(/<[^>]+>/g, '').trim();
  return {
    head,
    tracks,
    tracksHidden: hidden,
    editable: !!p.owner?.id && p.owner.id === (await myId().catch(() => '')),
    meta: tracks.length ? `${tracks.length} nummers, ${totalMinutes(tracks)} min` : desc || undefined,
  };
}

let meId: Promise<string> | null = null;
function myId(): Promise<string> {
  meId ??= api<Raw>('/me').then((m) => m.id as string);
  meId.catch(() => (meId = null));
  return meId;
}

/** Eén nummer uit een eigen playlist halen (alle keren dat het erin staat). */
export async function removeFromPlaylist(playlistId: string, uri: string) {
  const del = (key: 'items' | 'tracks') =>
    api(`/playlists/${playlistId}/items`, { method: 'DELETE', body: JSON.stringify({ [key]: [{ uri }] }) });
  try {
    await del('items');
  } catch (e) {
    // Oudere vorm van het verzoek als Spotify 'items' (nog) niet kent.
    if ((e as { status?: number }).status === 400) await del('tracks');
    else throw e;
  }
  if (heard?.id === playlistId) {
    heard.uris.delete(uri);
    heardChanged();
  }
}

export async function show(id: string): Promise<Detail> {
  const s = await api<Raw>(`/shows/${id}`);
  const head = toShow(s);
  const episodes = await paged(`/shows/${id}/episodes?limit=50`, (e) => toEpisode(e, s.name), 100);
  return { head, tracks: episodes, meta: `${s.total_episodes ?? episodes.length} afleveringen` };
}

export function openDetail(kind: Kind, id: string): Promise<Detail> {
  switch (kind) {
    case 'album':
      return album(id);
    case 'artist':
      return artist(id);
    case 'playlist':
      return playlist(id);
    case 'show':
      return show(id);
    default:
      throw new Error('Geen detailpagina voor dit type');
  }
}

/* ---------- Afspelen op de WiiM ---------- */

interface Device {
  id: string;
  name: string;
  type: string;
  is_active: boolean;
}

export async function devices(): Promise<Device[]> {
  const r = await api<{ devices: Device[] }>('/me/player/devices');
  return r.devices ?? [];
}

/** Zoekt de WiiM in de lijst Spotify Connect-apparaten. */
export async function findWiim(wiimName?: string): Promise<Device | null> {
  const list = await devices();
  const saved = store.settings().spotifyDeviceId;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    list.find((d) => d.id === saved) ??
    (wiimName ? list.find((d) => norm(d.name) === norm(wiimName)) : undefined) ??
    list.find((d) => norm(d.name).includes('wiim')) ??
    null
  );
}

export class DeviceNotFoundError extends Error {}

/** Waar Spotify moet spelen: op de WiiM thuis, of in de Spotify-app op deze telefoon. */
export interface Dest {
  output: 'wiim' | 'phone';
  wiimName?: string;
}

/** Zoekt de Spotify-app op deze telefoon in de lijst Connect-apparaten. */
export async function findPhone(): Promise<Device | null> {
  const list = await devices();
  const phones = list.filter((d) => d.type.toLowerCase() === 'smartphone');
  return phones.find((d) => d.is_active) ?? phones[0] ?? null;
}

async function deviceFor(dest: Dest): Promise<string> {
  if (dest.output === 'phone') {
    const d = await findPhone();
    if (!d) {
      throw new DeviceNotFoundError(
        'Spotify ziet je telefoon nog niet. Open de Spotify-app even, ga terug naar BitterFM en probeer het opnieuw.',
      );
    }
    return d.id;
  }
  const device = await findWiim(dest.wiimName);
  if (!device) {
    throw new DeviceNotFoundError(
      'Spotify ziet je WiiM nog niet. Open Spotify één keer, kies de WiiM als speaker, en probeer het opnieuw.',
    );
  }
  store.saveSettings({ spotifyDeviceId: device.id });
  return device.id;
}

export interface PlayRequest {
  /** Album, playlist, artiest of podcast. */
  contextUri?: string;
  /** Losse lijst nummers (bijv. 'Nummers die je leuk vindt'). */
  uris?: string[];
  /** Begin bij dit nummer. */
  offsetUri?: string;
  /** Begin op deze positie in het nummer (verder luisteren). */
  positionMs?: number;
}

export async function play(req: PlayRequest, dest: Dest) {
  // Thuis: meteen naar de bekende WiiM sturen (scheelt een rondje 'welke apparaten zijn er' per tik).
  // Kent Spotify dat apparaat (nu) niet, dan alsnog opzoeken en opnieuw.
  const known = dest.output === 'wiim' ? store.settings().spotifyDeviceId : '';
  if (known) {
    try {
      return await playOn(known, req);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
  await playOn(await deviceFor(dest), req);
}

async function playOn(id: string, req: PlayRequest) {
  const body: Raw = {};
  if (req.contextUri) body.context_uri = req.contextUri;
  if (req.uris) body.uris = req.uris;
  // Een artiest-context accepteert geen offset.
  if (req.offsetUri && !req.contextUri?.startsWith('spotify:artist:')) body.offset = { uri: req.offsetUri };
  if (req.positionMs) body.position_ms = Math.max(0, Math.round(req.positionMs));
  await api(`/me/player/play?device_id=${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
}

/** Een zender op de knop (album, playlist, artiest, podcast of los nummer) afspelen. */
export const playUri = (uri: string, dest: Dest) =>
  play(uri.startsWith('spotify:track:') || uri.startsWith('spotify:episode:') ? { uris: [uri] } : { contextUri: uri }, dest);

export async function addToQueue(uri: string, dest: Dest) {
  const id = await deviceFor(dest);
  await api(`/me/player/queue?uri=${encodeURIComponent(uri)}&device_id=${encodeURIComponent(id)}`, { method: 'POST' });
}

/** Wat Spotify hierna afspeelt. */
export async function upNext(): Promise<Item[]> {
  const r = await api<Raw>('/me/player/queue');
  return compact<Raw>(r?.queue)
    .slice(0, 10)
    .map((it) => (it.type === 'episode' ? toEpisode(it) : toTrack(it)));
}

/* ---------- Bediening van wat Spotify nu afspeelt (waar dan ook) ---------- */

export interface PlayerState {
  playing: boolean;
  item: Item | null;
  album: string;
  progressMs: number;
  durationMs: number;
  volume: number | null;
  deviceName: string;
  deviceType: string;
  /** Album/playlist waaruit het speelt, om later verder te kunnen. */
  contextUri: string | null;
}

export async function playerState(): Promise<PlayerState | null> {
  const r = await api<Raw | undefined>('/me/player?additional_types=episode');
  if (!r || !r.device) return null;
  const it = r.item;
  const item = it ? (it.type === 'episode' ? toEpisode(it) : toTrack(it)) : null;
  if (item && it.album?.images) item.image = pick(it.album.images, 600);
  return {
    playing: !!r.is_playing,
    item,
    album: it?.album?.name ?? it?.show?.name ?? '',
    progressMs: r.progress_ms ?? 0,
    durationMs: it?.duration_ms ?? 0,
    volume: r.device.supports_volume === false ? null : r.device.volume_percent ?? null,
    deviceName: r.device.name ?? '',
    deviceType: (r.device.type ?? '').toLowerCase(),
    contextUri: r.context?.uri ?? null,
  };
}

export const control = {
  pause: () => api('/me/player/pause', { method: 'PUT' }),
  resume: () => api('/me/player/play', { method: 'PUT' }),
  next: () => api('/me/player/next', { method: 'POST' }),
  prev: () => api('/me/player/previous', { method: 'POST' }),
  seek: (ms: number) => api(`/me/player/seek?position_ms=${Math.max(0, Math.round(ms))}`, { method: 'PUT' }),
  volume: (v: number) => api(`/me/player/volume?volume_percent=${Math.max(0, Math.min(100, Math.round(v)))}`, { method: 'PUT' }),
};

/** Het afspelen overzetten naar de WiiM of de telefoon. */
export async function transfer(dest: Dest) {
  const id = await deviceFor(dest);
  await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [id], play: true }) });
}

export async function currentItem(): Promise<Item | null> {
  const r = await api<Raw | undefined>('/me/player/currently-playing?additional_types=episode');
  const it = r?.item;
  if (!it) return null;
  return it.type === 'episode' ? toEpisode(it) : toTrack(it);
}

/* ---------- Bibliotheek: opslaan ('liken') ---------- */

export async function savedState(uris: string[]): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (let i = 0; i < uris.length; i += 40) {
    const chunk = uris.slice(i, i + 40);
    const r = await api<boolean[]>(`/me/library/contains?uris=${chunk.map(encodeURIComponent).join(',')}`);
    chunk.forEach((u, j) => (out[u] = !!r?.[j]));
  }
  return out;
}

export async function setSaved(uri: string, saved: boolean) {
  await api(`/me/library?uris=${encodeURIComponent(uri)}`, { method: saved ? 'PUT' : 'DELETE' });
  // Hartje in de app: ook in (of uit) de eigen BitterFM-playlist.
  try {
    if (saved && !(await heardHas(uri))) await addHeardUri(uri);
    else if (!saved && (await heardHas(uri))) await unsaveHeard(uri);
  } catch {
    /* playlist lukt niet: het opslaan zelf is wel gelukt */
  }
}

/* ---------- Het hartje bij radio: nummer bewaren in Spotify ---------- */

export async function findTrack(title: string, artist: string): Promise<Item | null> {
  const tries = [artist ? `track:${title} artist:${artist}` : `track:${title}`, `${artist} ${title}`.trim()];
  for (const q of tries) {
    const r = await api<Raw>(`/search?type=track&limit=3&q=${encodeURIComponent(q)}`);
    const t = r.tracks?.items?.[0];
    if (t) return toTrack(t);
  }
  return null;
}

/**
 * Is 'left - right' eigenlijk 'Titel - Artiest'? true = omgedraaid, false = gewoon, null = Spotify weet het niet.
 */
export async function artistOrder(left: string, right: string): Promise<boolean | null> {
  const n = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  // Titel zonder '(Remastered 2011)', '- Live' en dergelijke.
  const name = (s: string) => n(s.replace(/\s*[([].*$/, '').replace(/\s+-\s+.*$/, ''));
  const like = (a: string, b: string) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))));
  const L = n(left);
  const R = n(right);
  const r = await api<Raw>(`/search?type=track&limit=10&q=${encodeURIComponent(`${left} ${right}`)}`);
  let normal = 0;
  let swapped = 0;
  for (const t of (r.tracks?.items ?? []) as Raw[]) {
    const artists = ((t.artists ?? []) as Raw[]).map((a) => n(String(a.name ?? '')));
    const title = name(String(t.name ?? ''));
    const isArtist = (x: string) => artists.some((a) => like(a, x)) || like(artists.join(''), x);
    if (isArtist(L) && like(title, name(right))) normal++;
    else if (isArtist(R) && like(title, name(left))) swapped++;
  }
  return normal === swapped ? null : swapped > normal;
}

/**
 * Een eigen playlist vullen met deze nummers (eerste 100), bijv. 'BitterFM-mix' voor de muurknop.
 * Bestaat hij niet meer, dan opnieuw aanmaken. Geeft de Spotify-URI van de playlist.
 */
export async function syncPlaylist(key: string, name: string, uris: string[], description = ''): Promise<string> {
  const body = JSON.stringify({ uris: uris.slice(0, 100) });
  const id = localStorage.getItem(key);
  if (id) {
    try {
      await api(`/playlists/${id}/items`, { method: 'PUT', body });
      return `spotify:playlist:${id}`;
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
  const created = await api<{ id: string }>('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({ name, public: false, description }),
  });
  localStorage.setItem(key, created.id);
  await api(`/playlists/${created.id}/items`, { method: 'PUT', body });
  return `spotify:playlist:${created.id}`;
}

async function heardPlaylistId(): Promise<string> {
  const saved = store.settings().bitterPlaylistId;
  if (saved) return saved;
  const mine = await myPlaylists();
  const existing = mine.find((p) => p.name === HEARD_PLAYLIST_NAME);
  const id =
    existing?.id ??
    (
      await api<{ id: string }>('/me/playlists', {
        method: 'POST',
        body: JSON.stringify({ name: HEARD_PLAYLIST_NAME, public: false, description: 'Alles wat ik in BitterFM een hartje gaf.' }),
      })
    ).id;
  // Eenmalig: hartjes uit de oude radioplaylist overzetten naar BitterFM.
  const old = store.settings().heardPlaylistId;
  if (old && old !== id) {
    try {
      const have = new Set((await playlist(id)).tracks.map((t) => t.uri));
      const move = (await playlist(old)).tracks.map((t) => t.uri).filter((u) => u.startsWith('spotify:track:') && !have.has(u));
      for (let i = 0; i < move.length; i += 100)
        await api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: move.slice(i, i + 100) }) });
    } catch {
      /* oude playlist weg: niets over te zetten */
    }
  }
  store.saveSettings({ bitterPlaylistId: id });
  return id;
}

/* De inhoud van de radioplaylist, zodat het hartje weet of een nummer er al in staat. */
type Heard = { id: string; name: string; uris: Set<string> };
let heard: Heard | null = null;
let heardLoading: Promise<Heard> | null = null;
const heardListeners = new Set<() => void>();
const heardChanged = () => heardListeners.forEach((f) => f());

/** Luister naar wijzigingen in de radioplaylist (bewaren, verwijderen, naam). */
export function onHeardChange(f: () => void) {
  heardListeners.add(f);
  return () => void heardListeners.delete(f);
}

/** De naam zoals hij nu in Spotify heet (je kunt hem hernoemen). */
export const heardName = () => heard?.name ?? HEARD_PLAYLIST_NAME;
export const isHeard = (uri: string) => !!heard?.uris.has(uri);

async function loadHeard(fresh = false): Promise<Heard> {
  if (heard && !fresh) return heard;
  heardLoading ??= (async () => {
    const id = await heardPlaylistId();
    const p = await api<Raw>(`/playlists/${id}?fields=name`);
    const uris = await paged(`/playlists/${id}/items?limit=100`, (x) => (x.item ?? x.track)?.uri ?? null, 2000);
    const h: Heard = { id, name: p.name ?? HEARD_PLAYLIST_NAME, uris: new Set(uris) };
    heard = h;
    heardChanged();
    return h;
  })().finally(() => (heardLoading = null));
  return heardLoading;
}

const found = new Map<string, Item | null>();
/** Het Spotify-nummer bij een radiotitel, en of het al in de radioplaylist staat. */
export async function heardTrack(title: string, artist: string): Promise<Item | null> {
  const key = `${title}|${artist}`;
  if (!found.has(key)) found.set(key, await findTrack(title, artist));
  await loadHeard().catch(() => undefined);
  return found.get(key) ?? null;
}

export async function saveHeard(title: string, artist: string): Promise<Item> {
  const track = await heardTrack(title, artist);
  if (!track) throw new Error(`“${title}” staat niet op Spotify`);
  let id = await heardPlaylistId();
  const add = () => api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: [track.uri], position: 0 }) });
  try {
    await add();
  } catch (e) {
    // Playlist verwijderd? Opnieuw aanmaken en nog één keer proberen.
    if ((e as { status?: number }).status === 404) {
      store.saveSettings({ bitterPlaylistId: undefined, heardPlaylistId: undefined });
      id = await heardPlaylistId();
      await add();
      await loadHeard(true);
    } else throw e;
  }
  heard?.uris.add(track.uri);
  heardChanged();
  return track;
}

/** Staat dit Spotify-nummer in de radioplaylist? */
export async function heardHas(uri: string): Promise<boolean> {
  return (await loadHeard()).uris.has(uri);
}

/** Een Spotify-nummer (bijv. uit de BitterFM-mix) in de radioplaylist zetten. */
export async function addHeardUri(uri: string) {
  const id = await heardPlaylistId();
  await api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: [uri], position: 0 }) });
  heard?.uris.add(uri);
  heardChanged();
}

/** Nummer weer uit de radioplaylist halen (nogmaals op het hartje). */
export async function unsaveHeard(uri: string) {
  await removeFromPlaylist(await heardPlaylistId(), uri);
  heard?.uris.delete(uri);
  heardChanged();
}

/** Alle nummers in de radioplaylist (voor de BitterFM-zender). */
export const heardTracks = async () => (await playlist(await heardPlaylistId())).tracks;

/** Nieuwe privé-playlist met deze nummers (bijv. BitterFM Wrapped top 50). Geeft de playlist-id terug. */
export async function createPlaylist(name: string, description: string, uris: string[]): Promise<string> {
  const created = await api<{ id: string }>('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({ name, public: false, description }),
  });
  for (let i = 0; i < uris.length; i += 100) {
    await api(`/playlists/${created.id}/items`, { method: 'POST', body: JSON.stringify({ uris: uris.slice(i, i + 100) }) });
  }
  return created.id;
}

/**
 * Gijs 16 dec: Claude's ontdekkingen ook in een eigen playlist, aangevuld (niet vervangen). Nieuwe nummers bovenaan;
 * boven `max` gaan de oudste eruit. Playlist weg? Dan een nieuwe.
 */
export async function appendToOwnPlaylist(key: string, name: string, description: string, uris: string[], max = 300) {
  let id = localStorage.getItem(key);
  let have: string[] = [];
  if (id) {
    try {
      have = (await playlist(id)).tracks.map((t) => t.uri);
    } catch (e) {
      if ((e as { status?: number }).status === 404) id = null;
      else throw e;
    }
  }
  if (!id) {
    id = await createPlaylist(name, description, []);
    localStorage.setItem(key, id);
  }
  const fresh = [...new Set(uris)].filter((u) => !have.includes(u));
  for (let i = 0; i < fresh.length; i += 100)
    await api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: fresh.slice(i, i + 100), position: 0 }) });
  const all = [...fresh, ...have];
  for (const u of all.slice(max)) await removeFromPlaylist(id, u);
}
