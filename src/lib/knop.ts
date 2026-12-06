import { isNative, lanGet } from './native';
import { store } from './store';
import * as mix from './mix';

/**
 * De BitterFM-muurknop (ESP32 aan de muur) vullen: zenders, Spotify-favorieten en de BitterFM-mix.
 * Alleen in de Android-app: de knop praat gewoon http in het thuisnetwerk (de webversie mag dat niet).
 * Android kan geen .local-namen opzoeken, dus de app zoekt de knop in hetzelfde netwerk als de WiiM.
 */

const IP_KEY = 'knop.ip';

async function isKnop(ip: string, timeout: number): Promise<string | null> {
  try {
    const body = await lanGet(`http://${ip}/info`, timeout);
    return body.startsWith('BitterFM-knop') ? body : null;
  } catch {
    return null;
  }
}

export interface KnopInfo {
  ip: string;
  version: number;
  spotify: boolean;
}

const parse = (ip: string, body: string): KnopInfo => ({
  ip,
  version: Number(body.split(' ')[1]) || 0,
  spotify: body.includes('spotify'),
});

/** De knop vinden: eerst het bekende adres, anders het hele thuisnetwerk (x.x.x.1-254) aflopen. */
export async function findKnop(): Promise<KnopInfo> {
  if (!isNative) throw new Error('Dit kan alleen in de Android-app.');
  const known = localStorage.getItem(IP_KEY);
  if (known) {
    const b = await isKnop(known, 2000);
    if (b) return parse(known, b);
  }
  const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(store.settings().wiimHost.trim());
  const base = m?.[1] ?? '192.168.2';
  for (let start = 1; start < 255; start += 48) {
    const batch = Array.from({ length: Math.min(48, 255 - start) }, (_, i) => `${base}.${start + i}`);
    const hits = await Promise.all(batch.map(async (ip) => [ip, await isKnop(ip, 1200)] as const));
    const hit = hits.find(([, b]) => b);
    if (hit) {
      localStorage.setItem(IP_KEY, hit[0]);
      return parse(hit[0], hit[1]!);
    }
  }
  throw new Error('Muurknop niet gevonden. Staat hij aan en op dezelfde wifi als de WiiM?');
}

const q = encodeURIComponent;

/** Alles naar de knop sturen: BitterFM-mix bovenaan, dan de zenders zoals op Home. Geeft het aantal. */
export async function sendToKnop(onStep?: (text: string) => void): Promise<{ count: number; knop: KnopInfo; mixError?: string }> {
  onStep?.('Muurknop zoeken…');
  const knop = await findKnop();
  const items: { k: string; n: string; r: string }[] = [];
  let mixError: string | undefined;
  try {
    onStep?.('BitterFM-mix klaarzetten…');
    items.push({ k: 'm', n: 'BitterFM-mix', r: await mix.knopMix() });
  } catch (e) {
    mixError = (e as Error).message;
  }
  for (const s of store.stations()) {
    if (s.kind === 'radio') items.push({ k: 'r', n: s.name, r: s.url });
    else items.push({ k: 's', n: s.name, r: s.uri });
  }
  onStep?.('Versturen…');
  const base = `http://${knop.ip}`;
  await lanGet(`${base}/zenders/begin`, 3000);
  for (const it of items.slice(0, 40)) {
    await lanGet(`${base}/zenders/add?k=${it.k}&n=${q(it.n.slice(0, 47))}&r=${q(it.r.slice(0, 199))}`, 3000);
  }
  await lanGet(`${base}/zenders/klaar`, 3000);
  return { count: Math.min(items.length, 40), knop, mixError };
}

/** Na 'Spotify koppelen voor de muurknop': de nieuwe sleutel naar de knop (de app bewaart hem zelf niet). */
export async function sendSpotify(): Promise<void> {
  const raw = localStorage.getItem('knopSpotify');
  if (!raw) throw new Error('Geen Spotify-koppeling voor de muurknop.');
  const { r, c } = JSON.parse(raw) as { r: string; c: string };
  const knop = await findKnop();
  await lanGet(`http://${knop.ip}/spotify?r=${q(r)}&c=${q(c)}`, 4000);
  localStorage.removeItem('knopSpotify');
}

/** Nieuwste knopversie online, en de knop meteen laten bijwerken (ook als er muziek speelt). */
export async function latestVersion(): Promise<number> {
  const r = await fetch(`${store.settings().updateUrl.replace(/\/$/, '')}/knop/versie.txt`, { cache: 'no-store' });
  return Number((await r.text()).trim()) || 0;
}

export async function updateKnop(): Promise<{ from: number; to: number }> {
  const [knop, to] = await Promise.all([findKnop(), latestVersion()]);
  if (knop.version >= to) return { from: knop.version, to };
  try {
    await lanGet(`http://${knop.ip}/bijwerken?app=1`, 4000);
  } catch {
    throw new Error(`De knop (versie ${knop.version}) kan nog niet vanuit de app bijwerken. Hij doet het zelf zodra er niets speelt.`);
  }
  return { from: knop.version, to };
}
