/**
 * Pinguin Scouts (alleen voor Vrienden van Pinguin Radio): de 4 pitches van vandaag in je eigen genres.
 * Pinguin heeft geen officiële API; we gebruiken dezelfde Firebase-REST als hun site (pinguinradio.com/vrienden),
 * met je eigen Pinguin-account (e-mail + wachtwoord). Het wachtwoord wordt niet bewaard, alleen het refresh-token.
 */

// Publieke web-sleutel van pinguinradio.com (staat in hun site-code; geen geheim).
const KEY = 'AIzaSyCGmU6rgJAIx7SFDrn7tsvyDWUoVGKPve0';
const DB = 'https://firestore.googleapis.com/v1/projects/pinguin-radio-d46f3/databases/(default)/documents';
const STORE = 'pinguin';

interface Session {
  email: string;
  uid: string;
  refreshToken: string;
  idToken: string;
  exp: number; // ms
}

export interface Pitch {
  id: string;
  trackId: string;
  artistName: string;
  trackName: string;
  imageUrl?: string;
  pitchText?: string;
  genres: string[];
  audioUrl: string | null;
  spotifyUrl: string | null;
}

function load(): Session | null {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

function save(s: Session | null) {
  try {
    if (s) localStorage.setItem(STORE, JSON.stringify(s));
    else localStorage.removeItem(STORE);
  } catch {
    /* negeren */
  }
}

export const account = () => load()?.email ?? null;
export const logout = () => save(null);

async function json(r: Response) {
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg: string = body?.error?.message || `HTTP ${r.status}`;
    throw new Error(friendly(msg));
  }
  return body;
}

function friendly(msg: string) {
  if (/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/.test(msg)) return 'E-mail of wachtwoord klopt niet.';
  if (/RECAPTCHA/.test(msg)) return `Pinguin vraagt een robotcheck (reCAPTCHA) bij inloggen; dat kan de app niet (${msg}).`;
  if (/TOO_MANY_ATTEMPTS/.test(msg)) return 'Te veel pogingen, probeer het later opnieuw.';
  if (/PERMISSION_DENIED|insufficient permissions/i.test(msg)) return `Pinguin staat dit niet toe vanuit de app (${msg}).`;
  if (/referer|API key not valid|API_KEY/i.test(msg)) return `Pinguin blokkeert de app (${msg}).`;
  return msg;
}

export async function login(email: string, password: string) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true, clientType: 'CLIENT_TYPE_WEB' }),
  });
  const b = await json(r);
  save({
    email: b.email,
    uid: b.localId,
    refreshToken: b.refreshToken,
    idToken: b.idToken,
    exp: Date.now() + Number(b.expiresIn) * 1000,
  });
}

async function token(): Promise<Session> {
  const s = load();
  if (!s) throw new Error('Niet ingelogd bij Pinguin.');
  if (Date.now() < s.exp - 60_000) return s;
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(s.refreshToken)}`,
  });
  const b = await json(r);
  const next = { ...s, idToken: b.id_token, refreshToken: b.refresh_token, exp: Date.now() + Number(b.expires_in) * 1000 };
  save(next);
  return next;
}

/** Firestore-REST geeft getypte waarden ({stringValue: …}); omzetten naar gewone JS. */
type FsValue = Record<string, unknown>;
function val(v: FsValue | undefined): unknown {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (((v.arrayValue as { values?: FsValue[] }).values) || []).map(val);
  if ('mapValue' in v) return fields((v.mapValue as { fields?: Record<string, FsValue> }).fields);
  return undefined;
}
function fields(f: Record<string, FsValue> | undefined): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f || {})) o[k] = val(v);
  return o;
}

async function doc(path: string): Promise<Record<string, unknown> | null> {
  const s = await token();
  const r = await fetch(`${DB}/${path}`, { headers: { Authorization: `Bearer ${s.idToken}` } });
  if (r.status === 404) return null;
  return fields((await json(r)).fields);
}

/* Genre-indeling zoals op pinguinradio.com (zelfde trefwoorden, zodat je dezelfde 4 pitches krijgt). */
const GENRES: { label: string; keywords: string[] }[] = [
  { label: 'Pop', keywords: ['pop', 'synthpop', 'electropop', 'schlager', 'chanson'] },
  { label: 'Rock', keywords: ['rock', 'metal', 'punk', 'grunge', 'hardcore', 'emo', 'garage', 'psychedelic', 'stoner', 'prog', 'hard rock', 'classic rock'] },
  { label: 'Indie / Alternative', keywords: ['indie', 'alternative', 'alt', 'shoegaze', 'lo-fi', 'lofi', 'post-punk', 'new wave', 'dream pop'] },
  { label: 'Hip-Hop / Rap', keywords: ['hip-hop', 'hip hop', 'hiphop', 'rap', 'trap', 'grime', 'drill'] },
  { label: 'Electronic / Dance', keywords: ['electronic', 'electronica', 'dance', 'house', 'techno', 'trance', 'edm', 'dnb', 'drum and bass', 'dubstep', 'ambient', 'idm', 'breakbeat', 'downtempo', 'trip-hop', 'trip hop'] },
  { label: 'R&B / Soul', keywords: ['r&b', 'rnb', 'soul', 'funk', 'motown', 'neo-soul', 'gospel', 'rhythm and blues'] },
  { label: 'Jazz / Blues', keywords: ['jazz', 'blues', 'swing', 'bebop', 'fusion', 'bossa'] },
  { label: 'Folk / Country', keywords: ['folk', 'country', 'americana', 'bluegrass', 'singer-songwriter', 'acoustic', 'roots'] },
  { label: 'Classical', keywords: ['classical', 'orchestral', 'orchestra', 'opera', 'symphony', 'chamber', 'baroque', 'piano', 'instrumental'] },
  { label: 'World / Latin / Reggae', keywords: ['world', 'latin', 'reggae', 'ska', 'dub', 'dancehall', 'afro', 'afrobeat', 'salsa', 'cumbia', 'flamenco', 'celtic', 'balkan'] },
];
const norm = (s: string) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();
const hit = (g: string, k: string) => (/[\s&-]/.test(k) ? g.includes(k) : g.split(/[^a-z0-9&+]+/).includes(k));
export function genreLabels(raw: string[]): string[] {
  const gs = (raw || []).map(norm).filter(Boolean);
  return GENRES.filter((x) => gs.some((g) => x.keywords.some((k) => hit(g, k)))).map((x) => x.label);
}

export interface Today {
  myGenres: string[];
  pitches: Pitch[];
}

/** De 4 pitches van vandaag, op dezelfde manier gekozen als op de site. */
export async function today(): Promise<Today> {
  const s = await token();
  const [user, pool] = await Promise.all([doc(`users/${s.uid}`), doc('musisum_performance_data/pitches')]);
  const myGenres = Array.isArray(user?.scoutGenres) ? (user!.scoutGenres as string[]) : [];
  const all = ((pool?.pitches as Record<string, unknown>[]) || [])
    .filter((p) => p && p.id && p.trackId && p.artistName && p.trackName)
    .map<Pitch>((p) => ({
      id: String(p.id),
      trackId: String(p.trackId),
      artistName: String(p.artistName),
      trackName: String(p.trackName),
      imageUrl: (p.trackImageUrl as string) || undefined,
      pitchText: ((p.pitchText || p.message) as string) || undefined,
      genres: Array.isArray(p.genres) ? (p.genres as string[]) : [],
      audioUrl: (p.audioUrl as string) || null,
      spotifyUrl: null,
    }));
  if (!myGenres.length) return { myGenres, pitches: [] };
  const mine = all.filter((p) => genreLabels(p.genres).some((g) => myGenres.includes(g)));
  let pick = mine;
  if (mine.length > 4) {
    const a = (Math.floor(Date.now() / 864e5) * 4) % mine.length;
    pick = Array.from({ length: 4 }, (_, i) => mine[(a + i) % mine.length]);
  }
  // Geluid en Spotify-link staan bij het nummer zelf.
  await Promise.all(
    pick.map(async (p) => {
      try {
        const t = await doc(`artists_tracks/${p.trackId}`);
        if (!p.audioUrl) p.audioUrl = (t?.audioUrl as string) || null;
        const link = String(t?.appUrl || t?.spotifyUrl || '');
        p.spotifyUrl = /^https?:\/\/open\.spotify\.com\//.test(link) ? link : null;
      } catch {
        /* zonder extra's tonen */
      }
    }),
  );
  return { myGenres, pitches: pick };
}
