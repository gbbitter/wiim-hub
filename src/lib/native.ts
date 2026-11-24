import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native Android-plugin (zie android/app/src/main/java/.../WiimHttpPlugin.java).
 * De WiiM gebruikt een eigen, zelfondertekend https-certificaat. Een gewone
 * webview weigert dat, dus lokale verzoeken lopen via deze plugin. Die
 * accepteert het certificaat alleen voor adressen in het thuisnetwerk.
 */
interface WiimHttpPlugin {
  get(options: { url: string; timeoutMs?: number }): Promise<{ status: number; body: string }>;
  icy(options: { url: string }): Promise<{ title?: string; name?: string }>;
  webGet(options: { url: string }): Promise<{ status: number; body: string }>;
  findWiim(): Promise<{ devices: { host: string; name: string }[] }>;
  wiimLog(): Promise<{ text: string }>;
  upnpPlay(options: { host: string; url: string; title: string }): Promise<void>;
  getNowPlaying(): Promise<{ title: string; artist: string; station: string; synced?: boolean }>;
  titleLag(options: { url: string; viaApi: boolean }): Promise<{ ms: number }>;
  setVondstReminder(options: { on: boolean }): Promise<void>;
  setTitleOrder(options: { order: string }): Promise<void>;
  setNowPlaying(options: { title: string; artist: string; station: string; url?: string; apiType?: string; apiUrl?: string }): Promise<void>;
}

const WiimHttp = registerPlugin<WiimHttpPlugin>('WiimHttp');

export const isNative = Capacitor.isNativePlatform();

/** Stream via UPnP naar de WiiM (vanaf NATIVE_API 63); false als dat niet lukte of kan. */
export async function upnpPlay(host: string, url: string, title: string): Promise<boolean> {
  if (!isNative) return false;
  try {
    await WiimHttp.upnpPlay({ host, url, title });
    return true;
  } catch {
    return false;
  }
}

/** Logboek van de WiiM: haperingen, wat de app hem vroeg (vanaf NATIVE_API 55). */
export async function wiimLog(): Promise<string> {
  if (!isNative) return 'Alleen in de Android-app.';
  try {
    return (await WiimHttp.wiimLog()).text;
  } catch {
    return 'Deze app-versie heeft nog geen logboek. Installeer eerst de update.';
  }
}

/** Wat de Android-melding nu toont (al vertraagd bijgehouden); null als onbekend. */
export async function nativeNowPlaying(): Promise<{ title: string; artist: string; station: string; synced?: boolean } | null> {
  if (!isNative) return null;
  try {
    return await WiimHttp.getNowPlaying();
  } catch {
    return null; // oudere APK
  }
}

/** Vertraging voor een opgehaalde titel volgens de Android-app (meet hoeveel de speler achterloopt); null als onbekend. */
export async function nativeTitleLag(url: string, viaApi: boolean): Promise<number | null> {
  if (!isNative) return null;
  try {
    return (await WiimHttp.titleLag({ url, viaApi })).ms;
  } catch {
    return null; // oudere APK
  }
}

export async function lanGet(url: string, timeoutMs = 4000): Promise<string> {
  if (isNative) {
    const res = await WiimHttp.get({ url, timeoutMs });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return res.body;
  }
  // In een gewone browser (ontwikkelen op de laptop) kan dit alleen werken
  // als het certificaat van de WiiM eerst handmatig is geaccepteerd.
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

/** WiiM's in het thuisnetwerk zoeken (alleen in de Android-app, vanaf NATIVE_API 16). */
let lastSearch = 0;
export async function findWiims(force = false): Promise<{ host: string; name: string }[]> {
  if (!isNative) return [];
  // Gijs 24 nov: onderweg zocht de app 12x per minuut (logboek). Automatisch hooguit eens per 2 minuten.
  if (!force && Date.now() - lastSearch < 120_000) return [];
  lastSearch = Date.now();
  try {
    return (await WiimHttp.findWiim()).devices ?? [];
  } catch {
    return [];
  }
}

/** Huidige 'StreamTitle' van een radiostream (alleen in de Android-app, vanaf NATIVE_API 8). */
export async function streamTitle(url: string): Promise<{ title: string; name: string } | null> {
  if (!isNative) return null;
  try {
    const r = await WiimHttp.icy({ url });
    return { title: r.title?.trim() ?? '', name: r.name?.trim() ?? '' };
  } catch {
    return null;
  }
}

/** JSON van een openbare https-API; in de app via native (geen CORS), anders gewone fetch. */
export async function webJson<T>(url: string): Promise<T> {
  if (isNative) {
    const r = await WiimHttp.webGet({ url });
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
    return JSON.parse(r.body) as T;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

/**
 * Artiest/titel doorgeven aan de Android-melding en de auto (vanaf NATIVE_API 11).
 * Met de stream (en omroep-API) kan de app daarna zelf bijwerken, ook als hij dicht is (NATIVE_API 13).
 */
export function setNativeNowPlaying(
  title: string,
  artist: string,
  station = '',
  source?: { url: string; apiType?: string; apiUrl?: string },
) {
  if (isNative) {
    void WiimHttp.setNowPlaying({ title, artist, station, url: source?.url ?? '', apiType: source?.apiType ?? '', apiUrl: source?.apiUrl ?? '' }).catch(
      () => undefined,
    );
  }
}

/** Volgorde artiest/titel per nummer en zender doorgeven aan Android (vanaf NATIVE_API 61). */
export function setNativeTitleOrder(order: string) {
  if (isNative) void WiimHttp.setTitleOrder({ order }).catch(() => undefined);
}

/** Pinguin-vondsten: herinnering op werkdagen om 7:30 (alleen Android, NATIVE_API 55+). */
export async function setVondstReminder(on: boolean): Promise<boolean> {
  if (!isNative) return false;
  try {
    await WiimHttp.setVondstReminder({ on });
    return true;
  } catch {
    return false; // oudere APK
  }
}

const VRIEND = 'pinguinVriend';
/** Vriend van Pinguin? Alleen dan tonen we de vondsten (Gijs; anderen zijn geen vriend). */
export function isVriend() {
  try {
    return localStorage.getItem(VRIEND) === '1';
  } catch {
    return false;
  }
}
export function setVriend(on: boolean) {
  try {
    if (on) localStorage.setItem(VRIEND, '1');
    else localStorage.removeItem(VRIEND);
  } catch {
    /* negeren */
  }
  return setVondstReminder(on);
}
