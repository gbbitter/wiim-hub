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

const SERVERS = ['de2', 'fi1', 'de1', 'nl1'];

/**
 * Zenders waarvan de vermelding in de radiodatabase niet (meer) werkt.
 * BBC: alleen de wereldwijde HLS-streams werken buiten het VK.
 */
const CURATED: RadioResult[] = [
  {
    id: 'bitterfm-bbc-6music',
    name: 'BBC Radio 6 Music',
    url: 'https://as-hls-ww-live.akamaized.net/pool_81827798/live/ww/bbc_6music/bbc_6music.isml/bbc_6music-audio%3d96000.norewind.m3u8',
    homepage: 'https://www.bbc.co.uk/6music',
    codec: 'HLS',
    bitrate: 96,
    country: 'GB',
    tags: 'indie,alternative',
  },
];

function curatedFor(q: string) {
  const words = (n: string) => n.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && w !== 'radio');
  const want = words(q);
  return want.length ? CURATED.filter((c) => want.every((w) => words(c.name).some((x) => x.startsWith(w)))) : [];
}

export async function searchStations(q: string): Promise<RadioResult[]> {
  if (!q.trim()) return [];
  const params = new URLSearchParams({
    name: q,
    limit: '40',
    hidebroken: 'true',
    order: 'clickcount',
    reverse: 'true',
  });
  const extra = curatedFor(q);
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
      return [...extra, ...raw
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
        })];
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Radiodatabase niet bereikbaar');
}

/** Een korte, leesbare kwaliteitsaanduiding: "MP3 · 192 kbps". */
export function qualityLabel(r: Pick<RadioResult, 'codec' | 'bitrate'>) {
  return [r.codec || null, r.bitrate ? `${r.bitrate} kbps` : null].filter(Boolean).join(' · ');
}
