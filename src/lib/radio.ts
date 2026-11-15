/**
 * Zenders zoeken via Radio Browser (open, gratis database van internetradio).
 * https://api.radio-browser.info
 */

export interface RadioResult {
  id: string;
  name: string;
  url: string;
  logo?: string;
  homepage?: string;
  codec: string;
  bitrate: number;
  country: string;
  tags: string;
}

// de1/de2 zijn de servers die nu draaien (all.api.radio-browser.info, nov 2026); de rest als reserve.
const SERVERS = ['de2', 'de1', 'fi1', 'nl1'];

/**
 * Zenders waarvan de vermelding in de radiodatabase niet (meer) werkt.
 * BBC: alleen de wereldwijde HLS-streams werken buiten het VK.
 */
const bbc = (name: string, svc: string, pool: string, homepage: string, tags: string): RadioResult => ({
  id: `bitterfm-${svc.replace(/_/g, '-')}`,
  name,
  url: `https://as-hls-ww-live.akamaized.net/${pool}/live/ww/${svc}/${svc}.isml/${svc}-audio%3d320000.norewind.m3u8`,
  homepage,
  codec: 'AAC',
  bitrate: 320,
  country: 'GB',
  tags,
});

// Wereldwijde HLS in 320 kbps, alle getest nov 2026.
const CURATED: RadioResult[] = [
  bbc('BBC Radio 6 Music', 'bbc_6music', 'pool_81827798', 'https://www.bbc.co.uk/6music', 'indie,alternative'),
  bbc('BBC Radio 1', 'bbc_radio_one', 'pool_01505109', 'https://www.bbc.co.uk/radio1', 'pop,dance'),
  bbc('BBC Radio 1Xtra', 'bbc_1xtra', 'pool_92079267', 'https://www.bbc.co.uk/1xtra', 'hiphop,rnb'),
  bbc('BBC Radio 2', 'bbc_radio_two', 'pool_74208725', 'https://www.bbc.co.uk/radio2', 'pop,rock'),
  bbc('BBC Radio 3', 'bbc_radio_three', 'pool_23461179', 'https://www.bbc.co.uk/radio3', 'classical,jazz'),
  bbc('BBC Radio 4', 'bbc_radio_fourfm', 'pool_55057080', 'https://www.bbc.co.uk/radio4', 'talk,news'),
  bbc('BBC Radio 5 Live', 'bbc_radio_five_live', 'pool_89021708', 'https://www.bbc.co.uk/5live', 'news,sport'),
  bbc('BBC World Service', 'bbc_world_service', 'pool_87948813', 'https://www.bbc.co.uk/worldserviceradio', 'news'),
];

function curatedFor(q: string) {
  const words = (n: string) => n.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && w !== 'radio');
  const want = words(q);
  return want.length ? CURATED.filter((c) => want.every((w) => words(c.name).some((x) => x.startsWith(w)))) : [];
}

/** Woorden van een zendernaam, zonder accenten en zonder 'radio'. */
function nameWords(n: string) {
  return n
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== 'radio' && w !== 'fm');
}

/** Naam zonder kwaliteitsaanduidingen ('(128k)', 'AAC', 'HQ'), om dubbele vermeldingen te herkennen. */
function stationKey(n: string) {
  return nameWords(n)
    .filter((w) => !/^(\d+k|\d+kbps|kbps|aac|mp3|hq|hd|lq|ogg|opus|flac|hls|stream|low|high)$/.test(w))
    .join(' ');
}

/**
 * Dezelfde zender staat vaak meerdere keren in de database (128k, 320k, AAC, HLS...).
 * Houd per zender alleen de beste stream over, op de plek van de populairste vermelding.
 */
export function bestPerStation(list: RadioResult[]): RadioResult[] {
  // Onbekende bitrate telt als gemiddeld; BBC /uk/-streams werken buiten het VK niet.
  const rank = (r: RadioResult) => (/\/uk\//i.test(r.url) ? -1000 : 0) + (r.bitrate > 0 ? Math.min(r.bitrate, 512) : 128);
  const out: RadioResult[] = [];
  const byName = new Map<string, number[]>();
  for (const r of list) {
    const key = stationKey(r.name);
    const idx = byName.get(key) ?? [];
    // Zelfde naam én zelfde land (of land onbekend) = dezelfde zender.
    const i = idx.find((j) => !out[j].country || !r.country || out[j].country === r.country);
    if (i === undefined) {
      byName.set(key, [...idx, out.length]);
      out.push(r);
    } else if (rank(r) > rank(out[i])) {
      // Logo en website van de populairste vermelding houden als de betere stream die mist.
      const cur = out[i];
      out[i] = { ...r, logo: r.logo ?? cur.logo, homepage: r.homepage ?? cur.homepage, country: r.country || cur.country };
    }
  }
  return out;
}

async function query(name: string): Promise<RadioResult[]> {
  const params = new URLSearchParams({
    name,
    limit: '60',
    hidebroken: 'true',
    order: 'clickcount',
    reverse: 'true',
  });
  let lastErr: unknown;
  for (const s of SERVERS) {
    try {
      // Safari wacht anders minutenlang op een server die niet reageert.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(`https://${s}.api.radio-browser.info/json/stations/search?${params}`, { signal: ctrl.signal }).finally(() =>
        clearTimeout(timer),
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw: Record<string, string | number>[] = await res.json();
      const seen = new Set<string>();
      return raw
        .map((r) => ({
          id: String(r.stationuuid),
          name: String(r.name).trim(),
          url: String(r.url_resolved || r.url),
          logo: r.favicon ? String(r.favicon) : undefined,
          homepage: r.homepage ? String(r.homepage) : undefined,
          codec: String(r.codec || '').toUpperCase(),
          bitrate: Number(r.bitrate || 0),
          country: String(r.countrycode || ''),
          tags: String(r.tags || ''),
        }))
        .filter((r) => {
          // Dubbele vermeldingen van dezelfde stream eruit.
          if (seen.has(r.url)) return false;
          seen.add(r.url);
          return r.url.startsWith('http');
        });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Radiodatabase niet bereikbaar');
}

/**
 * Zenders zoeken. Vindt de exacte naam niets (bijv. 'npo 2' voor 'NPO Radio 2'),
 * dan op het meest kenmerkende woord zoeken en op alle woorden filteren.
 * `all` geeft alle streams terug (voor een andere stream van dezelfde zender).
 */
export async function searchStations(q: string, opts: { all?: boolean } = {}): Promise<RadioResult[]> {
  if (!q.trim()) return [];
  const extra = curatedFor(q);
  let list = await query(q.trim());
  const want = nameWords(q);
  if (list.length < 3 && want.length > 1) {
    const key = [...want].sort((a, b) => b.length - a.length)[0];
    const more = await query(key).catch(() => []);
    const hit = more.filter((r) => want.every((w) => nameWords(r.name).some((x) => x.startsWith(w))));
    const have = new Set(list.map((r) => r.url));
    list = [...list, ...hit.filter((r) => !have.has(r.url))];
  }
  const urls = new Set(extra.map((r) => r.url));
  list = list.filter((r) => !urls.has(r.url));
  if (opts.all) return [...extra, ...list];
  // Een zender die we zelf al met een goede stream kennen, niet nog eens uit de database tonen.
  const known = new Set(extra.map((r) => stationKey(r.name)));
  return [...extra, ...bestPerStation(list.filter((r) => !known.has(stationKey(r.name))))];
}

const baseDomain = (u: string) => {
  try {
    return new URL(u).hostname.split('.').slice(-2).join('.');
  } catch {
    return '';
  }
};

/**
 * Een betere stream van precies deze zender: zelfde naam, zelfde land, zelfde omroep-server
 * (domein), en een duidelijk hogere bitrate dan de stream die nu is opgeslagen. Null als er geen is.
 */
export async function betterStream(st: { name: string; url: string }): Promise<RadioResult | null> {
  const norm = (u: string) => u.replace(/^https?:\/\//, '').replace(/\/+$/, '').toLowerCase();
  const all = await searchStations(st.name, { all: true });
  const cur = all.find((r) => norm(r.url) === norm(st.url));
  if (!cur || !cur.bitrate) return null; // huidige kwaliteit onbekend: niet gokken
  const key = stationKey(cur.name);
  const dom = baseDomain(st.url);
  const best = all
    .filter((r) => r !== cur && stationKey(r.name) === key && r.country === cur.country && baseDomain(r.url) === dom && !/\/uk\//i.test(r.url))
    // Adressen van één losse server (12345.live.streamtheworld.com) verlopen; die niet vastzetten.
    .filter((r) => r.bitrate >= cur.bitrate + 32 && r.bitrate <= 512 && !/\/\/\d+\.live\./.test(r.url))
    .sort((a, b) => b.bitrate - a.bitrate)[0];
  return best ?? null;
}

/** Een korte, leesbare kwaliteitsaanduiding: "MP3 · 192 kbps". */
export function qualityLabel(r: Pick<RadioResult, 'codec' | 'bitrate'>) {
  return [r.codec || null, r.bitrate ? `${r.bitrate} kbps` : null].filter(Boolean).join(' · ');
}
