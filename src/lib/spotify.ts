import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { isNative } from './native';
import { store } from './store';

/**
 * Spotify Web API met PKCE-login (geen client secret nodig).
 * Afspelen gaat via Spotify Connect: Spotify stuurt de muziek rechtstreeks
 * naar de WiiM, de telefoon is alleen de afstandsbediening.
 *
 * Let op: gebruikt de endpoints van na de wijzigingen van februari 2026
 * (POST /me/playlists, /playlists/{id}/items, search-limit max 10).
 */

const NATIVE_REDIRECT = 'nl.gijsbitter.wiimhub://callback';
const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
].join(' ');

const API = 'https://api.spotify.com/v1';
export const HEARD_PLAYLIST_NAME = 'Gehoord op de radio';

interface Tokens {
  access: string;
  refresh: string;
  expires: number; // epoch ms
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

function saveTokens(t: Tokens | null) {
  try {
    if (t) localStorage.setItem('spotifyTokens', JSON.stringify(t));
    else localStorage.removeItem('spotifyTokens');
  } catch {
    /* negeren */
  }
}

export function isLoggedIn() {
  return tokens() !== null;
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

export async function login() {
  const clientId = store.settings().spotifyClientId.trim();
  if (!clientId) throw new Error('Vul eerst je Spotify Client ID in bij Instellingen.');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('pkceVerifier', verifier);
  localStorage.setItem('pkceVerifier', verifier);

  const url = new URL('https://accounts.spotify.com/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
  }).toString();

  if (isNative) await Browser.open({ url: url.toString() });
  else window.location.href = url.toString();
}

async function exchange(code: string) {
  const verifier = localStorage.getItem('pkceVerifier') ?? sessionStorage.getItem('pkceVerifier') ?? '';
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
  saveTokens({ access: j.access_token, refresh: j.refresh_token, expires: Date.now() + j.expires_in * 1000 });
  localStorage.removeItem('pkceVerifier');
}

/** Vangt de terugkeer na het inloggen op (deep link of ?code= in de browser). */
export function listenForLogin(onDone: (err?: Error) => void) {
  const handle = async (raw: string) => {
    const u = new URL(raw);
    const code = u.searchParams.get('code');
    const err = u.searchParams.get('error');
    if (!code && !err) return false;
    try {
      if (err) throw new Error(`Spotify: ${err}`);
      await exchange(code!);
      onDone();
    } catch (e) {
      onDone(e as Error);
    }
    return true;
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

async function accessToken(): Promise<string> {
  const t = tokens();
  if (!t) throw new Error('Niet ingelogd bij Spotify');
  if (Date.now() < t.expires - 60_000) return t.access;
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
    saveTokens(null);
    throw new Error('Spotify-sessie verlopen, log opnieuw in.');
  }
  const j = await res.json();
  const next = { access: j.access_token, refresh: j.refresh_token ?? t.refresh, expires: Date.now() + j.expires_in * 1000 };
  saveTokens(next);
  return next.access;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken();
  const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  if (res.status === 204 || res.status === 202) return undefined as T;
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const msg = body?.error?.message ?? `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; reason?: string };
    err.status = res.status;
    err.reason = body?.error?.reason;
    throw err;
  }
  return body as T;
}

export interface SpotifyItem {
  id: string;
  name: string;
  uri: string;
  image?: string;
  subtitle: string;
}

interface RawPlaylist {
  id: string;
  name: string;
  uri: string;
  images?: { url: string }[] | null;
  owner?: { display_name?: string };
  items?: { total?: number };
  tracks?: { total?: number };
}

export async function myPlaylists(): Promise<SpotifyItem[]> {
  const out: SpotifyItem[] = [];
  let next: string | null = '/me/playlists?limit=50';
  while (next && out.length < 200) {
    const page: { items: (RawPlaylist | null)[]; next: string | null } = await api(next);
    for (const p of page.items) {
      if (!p) continue;
      const total = p.items?.total ?? p.tracks?.total;
      out.push({
        id: p.id,
        name: p.name,
        uri: p.uri,
        image: p.images?.[0]?.url,
        subtitle: [p.owner?.display_name, total != null ? `${total} nummers` : null].filter(Boolean).join(' · '),
      });
    }
    next = page.next;
  }
  return out;
}

export async function search(q: string): Promise<SpotifyItem[]> {
  if (!q.trim()) return [];
  const r = await api<{
    playlists?: { items: (RawPlaylist | null)[] };
    albums?: { items: { id: string; name: string; uri: string; images?: { url: string }[]; artists: { name: string }[] }[] };
  }>(`/search?type=album,playlist&limit=8&q=${encodeURIComponent(q)}`);
  const albums: SpotifyItem[] = (r.albums?.items ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    uri: a.uri,
    image: a.images?.[0]?.url,
    subtitle: `Album · ${a.artists.map((x) => x.name).join(', ')}`,
  }));
  const playlists: SpotifyItem[] = (r.playlists?.items ?? [])
    .filter((p): p is RawPlaylist => !!p)
    .map((p) => ({ id: p.id, name: p.name, uri: p.uri, image: p.images?.[0]?.url, subtitle: `Playlist · ${p.owner?.display_name ?? ''}` }));
  return [...albums, ...playlists];
}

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

export class WiimNotInSpotifyError extends Error {}

export async function playOnWiim(contextUri: string, wiimName?: string) {
  const device = await findWiim(wiimName);
  if (!device) {
    throw new WiimNotInSpotifyError(
      'Spotify ziet je WiiM nog niet. Open Spotify één keer, kies de WiiM als speaker, en probeer het opnieuw.',
    );
  }
  store.saveSettings({ spotifyDeviceId: device.id });
  await api(`/me/player/play?device_id=${encodeURIComponent(device.id)}`, {
    method: 'PUT',
    body: JSON.stringify({ context_uri: contextUri }),
  });
}

/* ---------- Het hartje: radionummer bewaren in Spotify ---------- */

export interface FoundTrack {
  uri: string;
  name: string;
  artist: string;
  image?: string;
}

export async function findTrack(title: string, artist: string): Promise<FoundTrack | null> {
  const tries = [
    artist ? `track:${title} artist:${artist}` : `track:${title}`,
    `${artist} ${title}`.trim(),
  ];
  for (const q of tries) {
    const r = await api<{
      tracks: { items: { uri: string; name: string; artists: { name: string }[]; album: { images?: { url: string }[] } }[] };
    }>(`/search?type=track&limit=3&q=${encodeURIComponent(q)}`);
    const t = r.tracks?.items?.[0];
    if (t) return { uri: t.uri, name: t.name, artist: t.artists.map((a) => a.name).join(', '), image: t.album.images?.[0]?.url };
  }
  return null;
}

async function heardPlaylistId(): Promise<string> {
  const saved = store.settings().heardPlaylistId;
  if (saved) return saved;
  const mine = await myPlaylists();
  const existing = mine.find((p) => p.name === HEARD_PLAYLIST_NAME);
  if (existing) {
    store.saveSettings({ heardPlaylistId: existing.id });
    return existing.id;
  }
  const created = await api<{ id: string }>('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({
      name: HEARD_PLAYLIST_NAME,
      public: false,
      description: 'Nummers die ik op de radio hoorde, bewaard met Draaiknop.',
    }),
  });
  store.saveSettings({ heardPlaylistId: created.id });
  return created.id;
}

export async function saveHeard(title: string, artist: string): Promise<FoundTrack> {
  const track = await findTrack(title, artist);
  if (!track) throw new Error(`“${title}” niet gevonden op Spotify`);
  let id = await heardPlaylistId();
  try {
    await api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: [track.uri], position: 0 }) });
  } catch (e) {
    // Playlist verwijderd? Opnieuw aanmaken en nog één keer proberen.
    if ((e as { status?: number }).status === 404) {
      store.saveSettings({ heardPlaylistId: undefined });
      id = await heardPlaylistId();
      await api(`/playlists/${id}/items`, { method: 'POST', body: JSON.stringify({ uris: [track.uri], position: 0 }) });
    } else throw e;
  }
  return track;
}
