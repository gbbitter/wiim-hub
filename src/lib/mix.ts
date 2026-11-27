import * as sp from './spotify';
import { radioLog, type Played } from './history';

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
const LOOKUPS = 24;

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
}

/** Radionummers: uit de lange lijst plus 'Eerder gedraaid' per zender (die bestond al eerder). */
function radioPlays(): Played[] {
  const per = read<Record<string, Played[]>>('bitterfm.played', {});
  const seen = new Set<string>();
  return [...radioLog(), ...Object.values(per).flat()].filter((p) => {
    const k = `${norm(p.title)}|${p.at}`;
    return !!p.title && !!p.artist && !seen.has(k) && !!seen.add(k);
  });
}

/** Stelt een nieuwe reeks nummers samen. */
export async function buildMix(): Promise<string[]> {
  const fb = read<Record<string, Fb>>(FB, {});
  const cache = read<Record<string, string | null>>(CACHE, {});
  const cands = new Map<string, Cand>();
  const add = (t: { uri: string; name: string; subtitle: string }, pts: number) => {
    if (!t.uri?.startsWith('spotify:track:')) return;
    const c = cands.get(t.uri);
    if (c) c.score += pts;
    else cands.set(t.uri, { uri: t.uri, title: t.name, artist: t.subtitle, score: pts });
  };

  // 1. Spotify: radioplaylist ('Gehoord'), nummers die je leuk vindt, je toptracks. Wat mislukt, slaan we over.
  const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const [heard, liked1, liked2, top, recent] = await Promise.all([
    safe(sp.heardTracks(), []),
    safe(sp.likedTracks(0), { items: [], total: 0 }),
    safe(sp.likedTracks(50), { items: [], total: 0 }),
    safe(sp.topTracks(), []),
    safe(sp.recentlyPlayed(), []),
  ]);
  heard.forEach((t) => add(t, 3));
  [...liked1.items, ...liked2.items].forEach((t) => add(t, 2));
  top.forEach((t) => add(t, 1.5));

  // 2. Radio: wat je zenders draaiden terwijl je luisterde. Vaker gehoord = hoger; rond dit uur gehoord = extra.
  const hour = new Date().getHours();
  const near = (at: number) => {
    const d = Math.abs(new Date(at).getHours() - hour);
    return Math.min(d, 24 - d) <= 2;
  };
  const byKey = new Map<string, { p: Played; n: number; near: boolean }>();
  for (const p of radioPlays()) {
    const k = `${norm(p.title)}|${firstArtist(p.artist)}`;
    const e = byKey.get(k);
    if (e) {
      e.n++;
      e.near ||= near(p.at);
    } else byKey.set(k, { p, n: 1, near: near(p.at) });
  }
  // Nog niet opgezochte nummers: de vaakst gehoorde eerst, een beperkt aantal per keer.
  const todo = [...byKey.entries()].filter(([k]) => !(k in cache)).sort((a, b) => b[1].n - a[1].n).slice(0, LOOKUPS);
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async ([k, { p }]) => {
        const t = await sp.findTrack(p.title, p.artist).catch(() => undefined);
        if (t !== undefined) cache[k] = t && firstArtist(t.subtitle) === firstArtist(p.artist) ? t.uri : null;
      }),
    );
  }
  write(CACHE, cache);
  for (const [k, { p, n, near: isNear }] of byKey) {
    const uri = cache[k];
    if (uri) add({ uri, name: p.title, subtitle: p.artist }, 2 + Math.min(n - 1, 4) * 0.5 + (isNear ? 1 : 0));
  }

  // 3. Wat je net op Spotify hoorde: even niet.
  const recentUris = new Set(recent.map((t) => t.uri));

  // 4. Leren: overgeslagen telt zwaar mee, uitgeluisterd licht. Ook per artiest.
  const art = new Map<string, number>();
  for (const f of Object.values(fb)) art.set(f.a, (art.get(f.a) ?? 0) + f.f * 0.3 - f.s * 0.6);
  const day = 24 * 3600_000;
  const list: Cand[] = [];
  for (const c of cands.values()) {
    const f = fb[c.uri];
    if (f && f.s >= 3 && f.f === 0) continue;
    let s = c.score + (art.get(firstArtist(c.artist)) ?? 0);
    if (f) s += f.f * 0.5 - f.s * 1.5 - (Date.now() - f.at < day ? 3 : 0);
    if (recentUris.has(c.uri)) s -= 3;
    // Toeval, zodat elke keer anders klinkt.
    list.push({ ...c, score: s + Math.random() * 3 });
  }
  list.sort((a, b) => b.score - a.score);

  // 5. Niet twee keer dezelfde artiest kort na elkaar.
  const out: Cand[] = [];
  const rest = [...list];
  while (out.length < SIZE && rest.length) {
    const recentArtists = out.slice(-4).map((c) => firstArtist(c.artist));
    const i = rest.findIndex((c) => !recentArtists.includes(firstArtist(c.artist)));
    out.push(rest.splice(i < 0 ? 0 : i, 1)[0]);
  }
  write(
    NOW,
    out.map((c) => [norm(c.title), c.uri, firstArtist(c.artist)]),
  );
  return out.map((c) => c.uri);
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
export async function playMix(dest: sp.Dest) {
  const uris = await buildMix();
  if (uris.length < 5) {
    throw new Error('BitterFM weet nog te weinig. Luister wat radio of bewaar nummers met het hartje, dan vult hij zich vanzelf.');
  }
  await sp.play({ uris }, dest);
  return uris.length;
}
