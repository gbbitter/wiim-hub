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

async function vrt(channel: string): Promise<OnAir | null> {
  const j = await webJson<VrtChannel>(
    `https://media-services-public.vrt.be/vualto-video-aggregator-web/rest/external/v2/channels/livestream-audio-${channel}`,
  );
  const now = Date.now();
  const items = (j.schedule ?? []).filter((s) => s.nowOnAirItem?.title && (s.nowOnAirItem.nowOnAirType ?? 'MUSIC') === 'MUSIC');
  // Het laatste blok dat al begonnen is; anders het eerste met een nummer.
  const cur = items.filter((s) => !s.time || Date.parse(s.time) <= now).pop() ?? items[0];
  const it = cur?.nowOnAirItem;
  return it?.title ? { title: it.title.trim(), artist: (it.artist ?? '').trim() } : null;
}

/** Zoekt een API die bij deze zender past; null als er geen is of hij niets weet. */
export async function stationOnAir(name: string, url: string): Promise<OnAir | null> {
  try {
    if (/vrt/i.test(url) || /studio brussel|stubru|\bmnm\b|klara/i.test(name)) {
      const ch = VRT_CHANNELS.find(([re]) => re.test(name) || re.test(url))?.[1];
      if (ch) return await vrt(ch);
    }
  } catch {
    /* API niet bereikbaar: dan maar geen titel */
  }
  return null;
}
