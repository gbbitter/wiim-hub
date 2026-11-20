import { webJson } from './native';

/**
 * 'Nu op de radio' bij zenders die de titel niet in hun stream meesturen,
 * maar wel via een eigen API publiceren. Uitbreidbaar per omroep.
 */

export interface OnAir {
  title: string;
  artist: string;
}

/* ---------- VRT (Studio Brussel, MNM, Radio 1, Klara, ...) ---------- */

const VRT_CHANNELS: [RegExp, string][] = [
  [/bruut/i, 'stubrubruut'],
  [/vuurland/i, 'stubru-vuurland'],
  [/stu(dio)?\s*bru(ssel)?/i, 'stubru'],
  [/\bmnm\b/i, 'mnm'],
  [/\bradio\s*1\b/i, 'radio1'],
  [/\bklara\b/i, 'klara'],
];

interface VrtItem {
  title?: string;
  artist?: string;
  nowOnAirType?: string;
}
interface VrtChannel {
  schedule?: { time?: string; nowOnAirItem?: VrtItem | null }[];
}

const vrtUrl = (channel: string) =>
  `https://media-services-public.vrt.be/vualto-video-aggregator-web/rest/external/v2/channels/livestream-audio-${channel}`;

async function vrt(channel: string): Promise<OnAir | null> {
  const j = await webJson<VrtChannel>(vrtUrl(channel));
  const now = Date.now();
  const items = (j.schedule ?? []).filter((s) => s.nowOnAirItem?.title && (s.nowOnAirItem.nowOnAirType ?? 'MUSIC') === 'MUSIC');
  // Het laatste blok dat al begonnen is; anders het eerste met een nummer.
  const cur = items.filter((s) => !s.time || Date.parse(s.time) <= now).pop() ?? items[0];
  const it = cur?.nowOnAirItem;
  return it?.title ? { title: it.title.trim(), artist: (it.artist ?? '').trim() } : null;
}

/* ---------- Radio BOB! (alle webstreams, via loverad/iris) ---------- */

// Iris-station-id per stream; sleutel = naam zonder spaties/leestekens (zoals radiobob.de 'streammapping').
const BOB: Record<string, number> = {
  '2000er': 565, '80errock': 97, '80srock': 97, '90errock': 98, '90srock': 98, acdc: 72, alternative: 15,
  alternativerock: 15, bestofrock: 96, blues: 557, bosshoss: 497, christmas: 76, christmasrock: 76,
  classicrock: 16, collegerock: 634, country: 567, deathmetal: 511, deutsch: 81, deutschrock: 81, donots: 615,
  donotsrockshow: 615, emo: 644, fury: 498, furyintheslaughterhouse: 498, gothic: 235, grunge: 102,
  hardrock: 101, hartesaite: 14, kuschelrock: 106, live: 69, livestream: 69, national: 69, metal: 99,
  metalcore: 347, metallica: 385, mittelalter: 234, mittelalterrock: 234, newcomer: 492, ritter: 346,
  parabelritter: 346, progrock: 566, punk: 103, queen: 132, rockabilly: 104, rockhits: 95, rockparty: 384,
  singersong: 100, singersongwriter: 100, southernrock: 267, symphonicmetal: 510, tobiassammetrockshow: 482,
  unplugged: 73, wacken: 135,
};
const BOB_NAME = /\b(radio|r\.)\s*bob\b/i;
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function bobStation(name: string, url: string): number | null {
  // streams.radiobob.de/bob-alternative/... of regiocast.streamabc.net/regc-radiobobalternativerock...
  const slug = url.match(/radiobob\.de\/(?:bob-)?([a-z0-9-]+)\//i)?.[1] ?? url.match(/radiobob([a-z0-9]+?)\d{4,}/i)?.[1];
  if (slug && BOB[compact(slug)]) return BOB[compact(slug)];
  // Anders op naam: 'R. BOB Alternative Rock' -> 'alternativerock'.
  const n = compact(name.replace(/radio|\bbob\b|!/gi, ''));
  const key = Object.keys(BOB).sort((a, b) => b.length - a.length).find((k) => n.includes(k));
  return key ? BOB[key] : n === '' ? 69 : null;
}

interface BobFlow {
  result?: { entry?: { airtime?: string; song?: { entry?: { title?: string; artist?: { entry?: { name?: string }[] } }[] } }[] };
}

const bobUrl = (station: number) => `https://iris-bob.loverad.io/flow.json?station=${station}&offset=1&count=1`;

async function bob(station: number): Promise<OnAir | null> {
  const j = await webJson<BobFlow>(bobUrl(station));
  const song = j.result?.entry?.[0]?.song?.entry?.[0];
  const artist = (song?.artist?.entry ?? []).map((a) => a.name?.trim()).filter(Boolean).join(', ');
  return song?.title ? { title: song.title.trim(), artist } : null;
}

/* ---------- BBC (HLS zonder ICY) ---------- */

interface BbcSegments {
  data?: { titles?: { primary?: string; secondary?: string }; offset?: { now_playing?: boolean } }[];
}

const bbcUrl = (service: string) =>
  `https://rms.api.bbc.co.uk/v2/services/${service}/segments/latest?experience=domestic&offset=0&limit=1`;

async function bbc(service: string): Promise<OnAir | null> {
  const j = await webJson<BbcSegments>(bbcUrl(service));
  const s = j.data?.[0];
  return s?.offset?.now_playing && s.titles?.secondary ? { title: s.titles.secondary, artist: s.titles.primary ?? '' } : null;
}

/* ---------- NPO Radio 2 (stream meldt vaak alleen zender/programma) ---------- */

const NPO2_URL = 'https://www.nporadio2.nl/api/miniplayer/info?channel=npo-radio-2';
const isNpo2 = (name: string, url: string) => !/vrt/i.test(url) && (/npo\s*radio\s*2|^radio\s*2$/i.test(name.trim()) || /(omroep|npo)[^ ]*radio-?2/i.test(url));

interface NpoInfo {
  data?: { radioTrackPlays?: { data?: { artist?: string; song?: string; from?: string; until?: string }[] } };
}

/** Nu in Amsterdam als 'yyyy-MM-dd HH:mm:ss', min een marge (zelfde vorm als from/until van NPO). */
function amsterdamNow(marginMs: number): string {
  return new Date(Date.now() - marginMs).toLocaleString('sv-SE', { timeZone: 'Europe/Amsterdam', hour12: false });
}

async function npo2(): Promise<OnAir | null> {
  const j = await webJson<NpoInfo>(NPO2_URL);
  const plays = [...(j.data?.radioTrackPlays?.data ?? [])].sort((a, b) => (b.from ?? '').localeCompare(a.from ?? ''));
  const cur = plays[0];
  // Afgelopen nummer (praatje of nieuws erna): niets tonen.
  if (!cur?.song || (cur.until && cur.until < amsterdamNow(90_000))) return null;
  return { title: cur.song.trim(), artist: (cur.artist ?? '').trim() };
}

/* ---------- NTS (geen tracklijst live; wel de show die nu loopt) ---------- */

interface NtsLive {
  results?: { channel_name?: string; now?: { broadcast_title?: string; embeds?: { details?: { name?: string } } } }[];
}

async function nts(channel: string): Promise<OnAir | null> {
  const j = await webJson<NtsLive>('https://www.nts.live/api/v2/live');
  const now = (j.results ?? []).find((r) => r.channel_name === channel)?.now;
  const show = (now?.embeds?.details?.name || now?.broadcast_title || '').trim();
  return show ? { title: show, artist: '' } : null;
}

/* ---------- ABC Australië (Double J, triple j, Unearthed) ---------- */

interface AbcNow {
  now?: { summary?: { artist?: string; title?: string }; played_time?: string; recording?: { duration?: number } };
}
const abcUrl = (svc: string) => `https://music.abcradio.net.au/api/v1/plays/${svc}/now.json`;
function abcService(name: string, url: string): string | null {
  const u = url.toLowerCase();
  if (!/abc|mediaserviceslive/.test(u) && !/double\s*j|triple\s*j|unearthed/i.test(name)) return null;
  if (/doublej/.test(u) || /double\s*j/i.test(name)) return 'doublej';
  if (/unearthed/.test(u) || /unearthed/i.test(name)) return 'unearthed';
  if (/triplej/.test(u) || /triple\s*j/i.test(name)) return 'triplej';
  return null;
}
async function abc(svc: string): Promise<OnAir | null> {
  const n = (await webJson<AbcNow>(abcUrl(svc))).now;
  const title = (n?.summary?.title ?? '').trim();
  if (!title) return null;
  // Nummer afgelopen (praatje erna): niets tonen.
  const end = Date.parse(n?.played_time ?? '') + ((n?.recording?.duration ?? 0) + 90) * 1000;
  if (n?.recording?.duration && end < Date.now()) return null;
  return { title, artist: (n?.summary?.artist ?? '').trim() };
}

type ApiType = 'vrt' | 'bob' | 'bbc' | 'npo2' | 'nts' | 'abc';

/** Welke omroep-API bij deze zender hoort, met adres (ook voor de Android-app op de achtergrond). */
export function onAirApi(name: string, url: string): { type: ApiType; url: string; key: string | number } | null {
  if (/vrt/i.test(url) || /studio brussel|stubru|\bmnm\b|klara/i.test(name)) {
    const ch = VRT_CHANNELS.find(([re]) => re.test(name) || re.test(url))?.[1];
    if (ch) return { type: 'vrt', url: vrtUrl(ch), key: ch };
  }
  if (/radiobob/i.test(url) || BOB_NAME.test(name)) {
    const id = bobStation(name, url);
    if (id) return { type: 'bob', url: bobUrl(id), key: id };
  }
  const svc = url.match(/\/(bbc_[a-z0-9_]+)\//i)?.[1]?.toLowerCase();
  if (svc) return { type: 'bbc', url: bbcUrl(svc), key: svc };
  const abcSvc = abcService(name, url);
  if (abcSvc) return { type: 'abc', url: abcUrl(abcSvc), key: abcSvc };
  if (isNpo2(name, url)) return { type: 'npo2', url: NPO2_URL, key: '' };
  // NTS: de live kanalen 1 en 2 (ook via radiomast). Mixtapes hebben geen 'nu'-informatie: niets tonen
  // in plaats van de show van kanaal 1.
  const ntsUrl = /ntslive|radiomast\.io\/nts/i.test(url);
  if ((ntsUrl || /\bnts\b/i.test(name)) && !/mixtape/i.test(url) && !/\|\s*nts/i.test(name)) {
    const ch = /stream2|nts2\b/i.test(url) || /\bnts\s*(radio\s*)?2\b/i.test(name) ? '2' : '1';
    return { type: 'nts', url: `https://www.nts.live/api/v2/live#${ch}`, key: ch }; // #kanaal voor de Android-app
  }
  return null;
}

/** Zoekt een API die bij deze zender past; null als er geen is of hij niets weet. */
export async function stationOnAir(name: string, url: string): Promise<OnAir | null> {
  const api = onAirApi(name, url);
  try {
    if (api?.type === 'vrt') return await vrt(api.key as string);
    if (api?.type === 'bob') return await bob(api.key as number);
    if (api?.type === 'bbc') return await bbc(api.key as string);
    if (api?.type === 'npo2') return await npo2();
    if (api?.type === 'nts') return await nts(api.key as string);
    if (api?.type === 'abc') return await abc(api.key as string);
  } catch {
    /* API niet bereikbaar: dan maar geen titel */
  }
  return null;
}

/** Heeft deze zender een eigen API? Dan gaat die voor de stream-titel. */
export const hasOnAirApi = (name: string, url: string) => onAirApi(name, url) !== null;

/** Stream-titel die over de zender gaat (naam, programma, reclame) in plaats van een nummer. */
export function isStationText(now: OnAir, stationNames: string[]): boolean {
  const strip = (s: string) => compact(s.replace(/\b(radio|fm)\b/gi, ''));
  const parts = [now.artist, now.title].map(strip).filter((p) => p.length >= 3);
  if (/^(commercial|advert|reclame|werbung|jingle|nieuws|news|nachrichten)/i.test(`${now.artist}${now.title}`)) return true;
  const names = stationNames.map(strip).filter((n) => n.length >= 3);
  return parts.some((p) => names.some((n) => p.includes(n) || n.includes(p)));
}
