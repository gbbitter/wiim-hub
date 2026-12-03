import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { radioLog } from './history';
import { isNative } from './native';
import { store } from './store';

/*
 * BitterFM Wrapped: jaaroverzicht van radio (jaarlogboek van de Android-app, Jaarlog.java)
 * en Spotify (eigen data-export 'Uitgebreide streaminggeschiedenis', hier ingeladen).
 */

/** Eén Spotify-stream: [tijd ms, gespeeld ms, artiest, titel, uri, overgeslagen 0/1]. */
export type SpPlay = [number, number, string, string, string, number];
/** Eén radio-luistermoment met geschatte duur. */
export interface RadioPlay {
  at: number;
  ms: number;
  station: string;
  title: string;
  artist: string;
  /** Binnen een minuut naar een andere zender. */
  zapped: boolean;
}

const SP_FILE = 'wrapped/spotify.json';
const SP_KEY = 'bitterfm.wrapped.spotify';
const MAX_GAP = 15 * 60_000;

/* ---------- Spotify-export inladen ---------- */

/** Leest .json-bestanden of het zip-bestand van Spotify en bewaart de streams. Geeft het aantal terug. */
export async function importSpotify(files: File[]): Promise<number> {
  const texts: string[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) texts.push(...(await unzipJson(new Uint8Array(await f.arrayBuffer()))));
    else texts.push(await f.text());
  }
  const seen = new Set<string>();
  const plays: SpPlay[] = [];
  const add = (list: SpPlay[]) => {
    for (const p of list) {
      const k = `${p[0]}|${p[4] || p[3]}`;
      if (seen.has(k)) continue;
      seen.add(k);
      plays.push(p);
    }
  };
  add(await loadSpotify());
  let found = 0;
  for (const t of texts) {
    let rows: Record<string, unknown>[];
    try {
      rows = JSON.parse(t);
    } catch {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    // Al compact (bijv. bestand dat Claude klaarzette): [tijd, ms, artiest, titel, uri, overgeslagen].
    if (Array.isArray(rows[0])) {
      const list = (rows as unknown as SpPlay[]).filter((p) => typeof p[0] === 'number' && p[2] && p[3]);
      found += list.length;
      add(list);
      continue;
    }
    const list: SpPlay[] = [];
    for (const r of rows) {
      // Uitgebreide geschiedenis: ts/ms_played/master_metadata_*; korte versie: endTime/msPlayed/artistName/trackName.
      const title = (r.master_metadata_track_name ?? r.trackName) as string | null;
      const artist = (r.master_metadata_album_artist_name ?? r.artistName) as string | null;
      if (!title || !artist) continue; // podcasts en video's niet
      const at = Date.parse(String(r.ts ?? String(r.endTime ?? '').replace(' ', 'T') + 'Z'));
      const ms = Number(r.ms_played ?? r.msPlayed ?? 0);
      if (!Number.isFinite(at)) continue;
      const skipped = r.skipped === true || (r.reason_end === 'fwdbtn' && ms < 30_000) ? 1 : 0;
      list.push([at, ms, artist, title, String(r.spotify_track_uri ?? ''), skipped]);
    }
    found += list.length;
    add(list);
  }
  if (!found) throw new Error('Geen luistergeschiedenis gevonden. Kies het zip-bestand van Spotify of de Streaming_History-bestanden.');
  plays.sort((a, b) => a[0] - b[0]);
  await saveSpotify(plays);
  return found;
}

async function saveSpotify(plays: SpPlay[]) {
  const data = JSON.stringify(plays);
  if (isNative) {
    await Filesystem.writeFile({ directory: Directory.Data, path: SP_FILE, data, encoding: Encoding.UTF8, recursive: true });
  } else {
    try {
      localStorage.setItem(SP_KEY, data);
    } catch {
      throw new Error('Te veel voor de browser. Laad de export in de Android-app.');
    }
  }
}

export async function loadSpotify(): Promise<SpPlay[]> {
  try {
    if (isNative) {
      const r = await Filesystem.readFile({ directory: Directory.Data, path: SP_FILE, encoding: Encoding.UTF8 });
      return JSON.parse(r.data as string);
    }
    return JSON.parse(localStorage.getItem(SP_KEY) ?? '[]');
  } catch {
    return [];
  }
}

/** Zip uitpakken zonder extra bibliotheek: alleen de .json-bestanden (stored of deflate). */
async function unzipJson(buf: Uint8Array): Promise<string[]> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70_000); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Dit zip-bestand kan ik niet lezen.');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: string[] = [];
  const dec = new TextDecoder();
  for (let n = 0; n < count && v.getUint32(p, true) === 0x02014b50; n++) {
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.json$/i.test(name) || /video/i.test(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = buf.slice(start, start + size);
    if (method === 0) out.push(dec.decode(raw));
    else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out.push(await new Response(stream).text());
    }
  }
  return out;
}

/* ---------- Radio ---------- */

async function radioLines(year: number): Promise<Record<string, unknown>[]> {
  if (!isNative) return [];
  try {
    const r = await Filesystem.readFile({ directory: Directory.Data, path: `wrapped/radio-${year}.jsonl`, encoding: Encoding.UTF8 });
    return (r.data as string)
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function loadRadio(year: number): Promise<RadioPlay[]> {
  const lines = await radioLines(year);
  const out: RadioPlay[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as { at: number; s?: string; t?: string; a?: string; stop?: number };
    if (l.stop || !l.s) continue;
    const next = lines[i + 1] as { at: number; s?: string } | undefined;
    const gap = next ? next.at - l.at : 3 * 60_000;
    out.push({
      at: l.at,
      ms: Math.max(0, Math.min(gap, MAX_GAP)),
      station: l.s,
      title: l.t ?? '',
      artist: l.a ?? '',
      zapped: !!l.t && !!next?.s && next.s !== l.s && gap < 60_000,
    });
  }
  // Van voor het jaarlogboek: de korte radiolijst (nummers zonder duur, schatting 3,5 min).
  const first = out[0]?.at ?? Infinity;
  const names = new Map(store.stations().map((s) => [s.id, s.name]));
  for (const p of radioLog()) {
    const d = new Date(p.at);
    if (d.getFullYear() !== year || p.at >= first) continue;
    out.push({ at: p.at, ms: 210_000, station: names.get(p.station ?? '') ?? p.station ?? 'Radio', title: p.title, artist: p.artist, zapped: false });
  }
  return out.sort((a, b) => a.at - b.at);
}

/* ---------- Het jaaroverzicht ---------- */

export interface Ranked {
  name: string;
  sub?: string;
  value: number;
  uri?: string;
}

export interface Wrapped {
  year: number;
  hasSpotify: boolean;
  hasRadio: boolean;
  spotifyMin: number;
  radioMin: number;
  artists: number;
  songs: number;
  topArtists: Ranked[];
  topTracks: Ranked[];
  topStations: Ranked[];
  radioSongs: Ranked[];
  pinguinShare: number;
  discovery: { title: string; artist: string; station: string; heard: number; plays: number } | null;
  hours: number[];
  peakHour: number;
  weekday: string;
  months: { month: string; artist: string }[];
  streak: number;
  bestDay: { day: string; min: number } | null;
  firstSong: { title: string; artist: string; at: number } | null;
  skipped: Ranked | null;
  zapStation: Ranked | null;
  newArtists: number;
  persona: { name: string; why: string };
  top50: string[];
  /** Alles sinds je eerste Spotify-stream. */
  ever: {
    since: number;
    hours: number;
    first: { title: string; artist: string; at: number };
    topArtist: Ranked;
    topTrack: Ranked;
    years: { year: number; artist: string; hours: number }[];
    rank: number | null;
  } | null;
}

const DAYS = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s*[-–]\s*(\d{4}\s*)?(remaster(ed)?|live|radio edit|single version|edit|version|mix)\b.*$/i, '')
    .replace(/\s*[([](feat\.?|ft\.?|with|\d{4}\s*remaster|remaster(ed)?|live)[^)\]]*[)\]]/gi, '')
    .replace(/[^a-z0-9à-ÿ]+/g, ' ')
    .trim();
const firstArtist = (a: string) => a.split(/\s*(?:,| x | feat\.? | ft\.? )\s*/i)[0].trim();

function rank(m: Map<string, Ranked>, n: number): Ranked[] {
  return [...m.values()].sort((a, b) => b.value - a.value).slice(0, n);
}
function bump(m: Map<string, Ranked>, key: string, r: Omit<Ranked, 'value'>, v: number) {
  const cur = m.get(key);
  if (cur) cur.value += v;
  else m.set(key, { ...r, value: v });
}
const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Praatradio telt niet als muziek (wens Gijs, 2 dec). */
const TALK = /\bbnr\b/i;

export function compute(year: number, allSp: SpPlay[], allRadio: RadioPlay[]): Wrapped {
  const radio = allRadio.filter((r) => !TALK.test(r.station));
  const sp = allSp.filter((p) => new Date(p[0]).getFullYear() === year);
  const before = new Set(allSp.filter((p) => new Date(p[0]).getFullYear() < year).map((p) => norm(firstArtist(p[2]))));
  const songs = radio.filter((r) => r.title && r.artist);

  const artistMin = new Map<string, Ranked>();
  const trackCount = new Map<string, Ranked>();
  const skips = new Map<string, Ranked>();
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  const days = new Map<string, number>();
  const monthArtist: Map<string, Ranked>[] = Array.from({ length: 12 }, () => new Map());
  const listen = (at: number, ms: number) => {
    const d = new Date(at);
    hours[d.getHours()] += ms / 60_000;
    weekdays[d.getDay()] += ms / 60_000;
    days.set(dayKey(at), (days.get(dayKey(at)) ?? 0) + ms / 60_000);
  };

  let spotifyMs = 0;
  for (const [at, ms, artist, title, uri, skipped] of sp) {
    spotifyMs += ms;
    listen(at, ms);
    const a = firstArtist(artist);
    bump(artistMin, norm(a), { name: a }, ms / 60_000);
    bump(monthArtist[new Date(at).getMonth()], norm(a), { name: a }, ms / 60_000);
    if (ms >= 30_000) bump(trackCount, norm(artist) + '|' + norm(title), { name: title, sub: artist, uri }, 1);
    if (skipped) bump(skips, norm(artist) + '|' + norm(title), { name: title, sub: artist }, 1);
  }

  let radioMs = 0;
  const stationMin = new Map<string, Ranked>();
  const radioSong = new Map<string, Ranked>();
  const zaps = new Map<string, Ranked>();
  let pinguinMs = 0;
  for (const r of radio) {
    radioMs += r.ms;
    listen(r.at, r.ms);
    bump(stationMin, r.station.toLowerCase(), { name: r.station }, r.ms / 60_000);
    if (/pinguin/i.test(r.station)) pinguinMs += r.ms;
    if (r.zapped) bump(zaps, r.station.toLowerCase(), { name: r.station }, 1);
    if (!r.title || !r.artist) continue;
    const a = firstArtist(r.artist);
    bump(artistMin, norm(a), { name: a }, r.ms / 60_000);
    bump(monthArtist[new Date(r.at).getMonth()], norm(a), { name: a }, r.ms / 60_000);
    bump(radioSong, norm(r.artist) + '|' + norm(r.title), { name: r.title, sub: r.artist }, 1);
  }

  // Ontdekking: eerst op de radio gehoord, daarna het vaakst zelf op Spotify gedraaid.
  let discovery: Wrapped['discovery'] = null;
  const firstHeard = new Map<string, RadioPlay>();
  for (const r of songs) {
    const k = norm(r.artist) + '|' + norm(r.title);
    if (!firstHeard.has(k)) firstHeard.set(k, r);
  }
  const after = new Map<string, number>();
  const spFirst = new Map<string, number>();
  for (const p of allSp) {
    const k = norm(p[2]) + '|' + norm(p[3]);
    if (!spFirst.has(k)) spFirst.set(k, p[0]);
    const h = firstHeard.get(k);
    if (h && p[0] > h.at && p[1] >= 30_000 && new Date(p[0]).getFullYear() === year) after.set(k, (after.get(k) ?? 0) + 1);
  }
  for (const [k, n] of after) {
    const h = firstHeard.get(k)!;
    if ((spFirst.get(k) ?? Infinity) < h.at) continue; // kende je al van Spotify
    if (!discovery || n > discovery.plays) discovery = { title: h.title, artist: h.artist, station: h.station, heard: h.at, plays: n };
  }

  // Langste reeks dagen achter elkaar met muziek.
  let streak = 0;
  let run = 0;
  for (let t = new Date(year, 0, 1).getTime(); new Date(t).getFullYear() === year; t += 86_400_000) {
    run = (days.get(dayKey(t)) ?? 0) >= 1 ? run + 1 : 0;
    streak = Math.max(streak, run);
  }
  let bestDay: Wrapped['bestDay'] = null;
  for (const [k, min] of days) {
    if (!bestDay || min > bestDay.min) {
      const [y, m, d] = k.split('-').map(Number);
      bestDay = { day: new Date(y, m, d).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }), min };
    }
  }

  const allArtists = new Set([...artistMin.keys()]);
  const newArtists = before.size ? [...allArtists].filter((a) => !before.has(a)).length : 0;
  const peakHour = hours.indexOf(Math.max(...hours));
  const weekday = DAYS[weekdays.indexOf(Math.max(...weekdays))];
  const spotifyMin = spotifyMs / 60_000;
  const radioMin = radioMs / 60_000;
  const pinguinShare = radioMs ? pinguinMs / radioMs : 0;
  const zapTotal = [...zaps.values()].reduce((s, z) => s + z.value, 0);

  const persona =
    pinguinShare > 0.5
      ? { name: 'Pinguin-trouw', why: 'Meer dan de helft van je radiotijd bij Pinguin. Ze mogen je een sjaal sturen.' }
      : zapTotal > 150
        ? { name: 'De Zenderzapper', why: `${zapTotal} keer binnen een minuut weggedraaid. Niets is goed genoeg, en dat is goed.` }
        : peakHour >= 22 || peakHour < 4
          ? { name: 'Nachtbraker', why: `Je luistert het meest rond ${peakHour}:00. De buren weten ervan.` }
          : peakHour < 9
            ? { name: 'Vroege Vogel', why: `Je piek ligt rond ${peakHour}:00. Muziek voor de koffie.` }
            : radioMin > spotifyMin
              ? { name: 'Radiomens', why: 'Meer radio dan Spotify. Je laat je graag verrassen.' }
              : newArtists > 300
                ? { name: 'Ontdekkingsreiziger', why: `${newArtists} artiesten die je nooit eerder draaide.` }
                : { name: 'Platenkast op pootjes', why: 'Je weet wat je wilt horen, en dat hoor je dan ook.' };

  const topTracks = rank(trackCount, 50);

  // Sinds het begin: totaal, all-time nummer 1 en per jaar je artiest.
  let ever: Wrapped['ever'] = null;
  const past = allSp.filter((p) => new Date(p[0]).getFullYear() <= year);
  if (past.length && new Date(past[0][0]).getFullYear() < year) {
    const eArt = new Map<string, Ranked>();
    const eTrack = new Map<string, Ranked>();
    const perYear = new Map<number, { ms: number; art: Map<string, Ranked> }>();
    for (const [at, ms, artist, title] of past) {
      const a = firstArtist(artist);
      bump(eArt, norm(a), { name: a }, ms / 60_000);
      if (ms >= 30_000) bump(eTrack, norm(artist) + '|' + norm(title), { name: title, sub: artist }, 1);
      const y = new Date(at).getFullYear();
      const py = perYear.get(y) ?? { ms: 0, art: new Map() };
      py.ms += ms;
      bump(py.art, norm(a), { name: a }, ms);
      perYear.set(y, py);
    }
    const years = [...perYear.entries()]
      .filter(([, v]) => v.ms > 3_600_000 * 10)
      .map(([y, v]) => ({ year: y, artist: rank(v.art, 1)[0]?.name ?? '', hours: v.ms / 3_600_000 }));
    const sorted = [...years].sort((a, b) => b.hours - a.hours);
    const pos = sorted.findIndex((x) => x.year === year);
    ever = {
      since: new Date(past[0][0]).getFullYear(),
      hours: past.reduce((n, p) => n + p[1], 0) / 3_600_000,
      first: { title: past[0][3], artist: past[0][2], at: past[0][0] },
      topArtist: rank(eArt, 1)[0],
      topTrack: rank(eTrack, 1)[0],
      years,
      rank: pos >= 0 ? pos + 1 : null,
    };
  }

  return {
    ever,
    year,
    hasSpotify: sp.length > 0,
    hasRadio: radio.length > 0,
    spotifyMin,
    radioMin,
    artists: allArtists.size,
    songs: new Set([...trackCount.keys(), ...radioSong.keys()]).size,
    topArtists: rank(artistMin, 5),
    topTracks: topTracks.slice(0, 5),
    topStations: rank(stationMin, 5),
    radioSongs: rank(radioSong, 5),
    pinguinShare,
    discovery,
    hours,
    peakHour,
    weekday,
    months: monthArtist.map((m, i) => ({ month: MONTHS[i], artist: rank(m, 1)[0]?.name ?? '' })),
    streak,
    bestDay,
    firstSong: sp[0] ? { title: sp[0][3], artist: sp[0][2], at: sp[0][0] } : songs[0] ? { title: songs[0].title, artist: songs[0].artist, at: songs[0].at } : null,
    skipped: rank(skips, 1)[0] ?? null,
    zapStation: rank(zaps, 1)[0] ?? null,
    newArtists,
    persona,
    top50: topTracks.map((t) => t.uri ?? '').filter((u) => u.startsWith('spotify:track:')),
  };
}
