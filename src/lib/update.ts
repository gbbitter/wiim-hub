import { Browser } from '@capacitor/browser';
import { CapacitorHttp, WebView, registerPlugin } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { isNative } from './native';

/**
 * Updates zonder nieuwe APK.
 *
 * De webversie op Vercel publiceert bij elke build een update.json met de
 * lijst bestanden. De app downloadt die bestanden naar de telefoon en laat
 * de webview daarna vanuit die map laden. Alleen als de native code is
 * veranderd (nieuwe plugin, rechten) is een nieuwe APK nodig; dat staat in
 * `minNative`.
 */

declare const __WEB_VERSION__: string;
declare const __BUILT_AT__: string;

export const WEB_VERSION = __WEB_VERSION__;
export const BUILT_AT = __BUILT_AT__;
/** Nieuwste APK, via de Vercel-functie api/apk.js (werkt ook zonder GitHub-account). */
export const APK_PAGE = 'https://radio.gijsbitter.nl/BitterFM.apk';

export interface Manifest {
  version: string;
  builtAt: string;
  minNative: number;
  /** NATIVE_API van de nieuwste APK; hoger dan die van deze app = nieuwe app-versie beschikbaar. */
  latestNative?: number;
  files: string[];
}

export type Check =
  | { state: 'current'; manifest: Manifest }
  | { state: 'available'; manifest: Manifest }
  | { state: 'needs-app'; manifest: Manifest };

const Native = registerPlugin<{
  nativeInfo(): Promise<{ nativeApi: number }>;
  installApk(o: { url: string }): Promise<{ state: 'current' | 'installing'; version?: number }>;
}>('WiimHttp');

/**
 * Nieuwe app-versie downloaden en installeren, vanuit de app (vanaf NATIVE_API 50).
 * Oudere app: valt terug op de downloadpagina.
 */
export async function installApp(): Promise<'current' | 'installing' | 'browser'> {
  if ((await nativeApi()) < 50) {
    await Browser.open({ url: APK_PAGE });
    return 'browser';
  }
  return (await Native.installApk({ url: APK_PAGE })).state;
}

export async function nativeApi(): Promise<number> {
  if (!isNative) return Infinity;
  try {
    return (await Native.nativeInfo()).nativeApi;
  } catch {
    return 1; // eerste APK kende deze vraag nog niet
  }
}

const base = (url: string) => url.trim().replace(/\/+$/, '');

/** Max. 10 s per verzoek, zodat een haperend netwerk niet eindeloos blijft hangen. */
const TIMEOUT = { connectTimeout: 10_000, readTimeout: 10_000 };

/** Probeert tot 3 keer: DNS op de telefoon faalt soms kortstondig ('Unable to resolve host'). */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 2 || /HTTP 4\d\d/.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
}

function getText(url: string): Promise<string> {
  return retry(() => getTextOnce(url));
}

async function getTextOnce(url: string): Promise<string> {
  if (isNative) {
    const r = await CapacitorHttp.get({ url, responseType: 'text', headers: { 'Cache-Control': 'no-cache' }, ...TIMEOUT });
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} bij ${url}`);
    return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  }
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status} bij ${url}`);
  return r.text();
}

export async function check(updateUrl: string): Promise<Check> {
  let text: string;
  try {
    text = await getText(`${base(updateUrl)}/update.json?t=${Date.now()}`);
  } catch (e) {
    const msg = (e as Error).message;
    if (/HTTP 404/.test(msg)) {
      throw new Error(`Op ${base(updateUrl)} staat nog geen BitterFM. Zet de app eerst op Vercel, of vul hieronder het juiste update-adres in.`);
    }
    throw new Error(`${base(updateUrl)} is niet bereikbaar (${msg}). Klopt het update-adres?`);
  }
  let manifest: Manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error('Op dit adres staat geen BitterFM-update. Klopt het update-adres?');
  }
  const native = await nativeApi();
  // Nieuwe app-versie (native code veranderd): die gaat voor, ook als de webversie al bij is.
  if (isNative && (manifest.latestNative ?? 0) > native) return { state: 'needs-app', manifest };
  if (manifest.builtAt <= BUILT_AT || manifest.version === WEB_VERSION) return { state: 'current', manifest };
  if (manifest.minNative > native) return { state: 'needs-app', manifest };
  return { state: 'available', manifest };
}

const TEXT = /\.(html|js|mjs|css|json|svg|txt|webmanifest|map)$/i;

/** Downloadt de nieuwe versie en start de app daarmee opnieuw op. */
export async function install(updateUrl: string, manifest: Manifest, onProgress: (done: number, total: number) => void) {
  if (!isNative) {
    // In de browser is de nieuwste versie gewoon een herlaadactie.
    window.location.reload();
    return;
  }
  const root = `ota/${manifest.version}`;
  const files = manifest.files;
  let done = 0;
  for (const file of files) {
    const url = `${base(updateUrl)}/${file}`;
    if (TEXT.test(file)) {
      const data = await getText(url);
      await Filesystem.writeFile({ directory: Directory.Data, path: `${root}/${file}`, data, encoding: Encoding.UTF8, recursive: true });
    } else {
      const r = await retry(async () => {
        const r = await CapacitorHttp.get({ url, responseType: 'blob', ...TIMEOUT });
        if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} bij ${file}`);
        return r;
      });
      await Filesystem.writeFile({ directory: Directory.Data, path: `${root}/${file}`, data: r.data as string, recursive: true });
    }
    onProgress(++done, files.length);
  }

  // Oude gedownloade versies opruimen.
  try {
    const list = await Filesystem.readdir({ directory: Directory.Data, path: 'ota' });
    for (const f of list.files) {
      if (f.name !== manifest.version) await Filesystem.rmdir({ directory: Directory.Data, path: `ota/${f.name}`, recursive: true });
    }
  } catch {
    /* niets op te ruimen */
  }

  const { uri } = await Filesystem.getUri({ directory: Directory.Data, path: root });
  const path = decodeURIComponent(uri.replace(/^file:\/\//, ''));
  await WebView.setServerBasePath({ path });
  await WebView.persistServerBasePath();
}
