import { lanGet, upnpPlay } from './native';
import { nativeApi } from './update';

/** Laatste bediening van de WiiM vanuit de app (de app leest de WiiM dan even vaker uit). */
export let wiimCommandAt = 0;

/**
 * Besturing van de WiiM via de LinkPlay HTTP API
 * (https://<ip>/httpapi.asp?command=...).
 */

export interface WiimStatus {
  online: boolean;
  playing: boolean;
  state: 'play' | 'pause' | 'stop' | 'load' | 'unknown';
  volume: number;
  muted: boolean;
  source: Source;
  title: string;
  artist: string;
  album: string;
  artUrl?: string;
  quality?: string;
  positionMs: number;
  durationMs: number;
  /** Moment van uitlezen, om de voortgang tussen twee metingen door te laten lopen. */
  fetchedAt: number;
}

export type Source = 'spotify' | 'radio' | 'line-in' | 'bluetooth' | 'optical' | 'airplay' | 'tidal' | 'other' | 'idle';

const OFFLINE: WiimStatus = {
  online: false,
  playing: false,
  state: 'unknown',
  volume: 0,
  muted: false,
  source: 'idle',
  title: '',
  artist: '',
  album: '',
  positionMs: 0,
  durationMs: 0,
  fetchedAt: 0,
};

/** Demostand (?demo in de adresbalk) om het scherm te bekijken zonder WiiM. */
const DEMO_PARAM = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('demo') : null;
const DEMO = DEMO_PARAM !== null;
const DEMO_STATUS: WiimStatus =
  DEMO_PARAM === 'radio'
    ? { ...OFFLINE, online: true, playing: true, state: 'play', volume: 34, source: 'radio', title: 'Everlong', artist: 'Foo Fighters', quality: 'MP3  128 kbps' }
    : {
        ...OFFLINE,
        online: true,
        playing: true,
        state: 'play',
        volume: 34,
        source: 'spotify',
        title: 'Everlong',
        artist: 'Foo Fighters',
        album: 'The Colour and the Shape',
        quality: '16-bit · 44.1 kHz',
        positionMs: 95_000,
        durationMs: 250_000,
      };

/** De app liet de radio via UPnP spelen: de WiiM meldt dan mode 2 (zoals AirPlay/DLNA). */
let upnpRadio = (() => {
  try {
    return localStorage.getItem('upnpRadio') === '1';
  } catch {
    return false;
  }
})();
function setUpnpRadio(on: boolean) {
  if (upnpRadio === on) return;
  upnpRadio = on;
  try {
    localStorage.setItem('upnpRadio', on ? '1' : '0');
  } catch {
    /* niet erg */
  }
}

function sourceFromMode(mode: string): Source {
  if (mode === '2' && upnpRadio) return 'radio';
  if (mode && !['0', '-1', '2', '10', '11', '20', '36'].includes(mode)) setUpnpRadio(false);
  switch (mode) {
    case '31':
      return 'spotify';
    case '32':
      return 'tidal';
    case '1':
    case '2':
      return 'airplay';
    case '10':
    case '11':
    case '20':
    case '36':
      return 'radio';
    case '40':
      return 'line-in';
    case '41':
      return 'bluetooth';
    case '43':
      return 'optical';
    case '0':
    case '':
      return 'idle';
    default:
      return 'other';
  }
}

/** LinkPlay levert titels als hex-gecodeerde UTF-8. */
export function decodeHex(value: string | undefined): string {
  if (!value) return '';
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length % 2 !== 0) return value;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.substr(i * 2, 2), 16);
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return value;
  }
}

function clean(v: string | undefined): string {
  if (!v) return '';
  const t = v.trim();
  return /^(un_?known?|null|none|-)$/i.test(t) || /^https?:\/\//i.test(t) ? '' : t;
}

export class Wiim {
  constructor(public host: string) {}

  private url(command: string) {
    return `https://${this.host}/httpapi.asp?command=${command}`;
  }

  async command(command: string): Promise<string> {
    if (!command.startsWith('get')) wiimCommandAt = Date.now();
    if (DEMO) return command === 'getStatusEx' ? '{"DeviceName":"Wiim pro plus","firmware":"demo"}' : 'OK';
    return lanGet(this.url(command));
  }

  async json<T>(command: string): Promise<T> {
    const text = await this.command(command);
    return JSON.parse(text) as T;
  }

  async info(): Promise<{ name: string; firmware: string; rssi?: string }> {
    const s = await this.json<Record<string, string>>('getStatusEx');
    return { name: s.DeviceName || s.ssid || 'WiiM', firmware: s.firmware, rssi: s.RSSI };
  }

  async status(): Promise<WiimStatus> {
    if (DEMO) return { ...DEMO_STATUS, fetchedAt: Date.now() };
    let p: Record<string, string>;
    try {
      p = await this.json<Record<string, string>>('getPlayerStatus');
    } catch {
      return OFFLINE;
    }
    const source = sourceFromMode(p.mode);
    const base: WiimStatus = {
      online: true,
      state: (['play', 'pause', 'stop', 'load'].includes(p.status) ? p.status : 'unknown') as WiimStatus['state'],
      playing: p.status === 'play',
      volume: Number(p.vol ?? 0),
      muted: p.mute === '1',
      source,
      title: clean(decodeHex(p.Title)),
      artist: clean(decodeHex(p.Artist)),
      album: clean(decodeHex(p.Album)),
      positionMs: Number(p.curpos ?? 0),
      durationMs: Number(p.totlen ?? 0),
      fetchedAt: Date.now(),
    };

    // Rijkere metadata (albumhoes, kwaliteit) op nieuwere firmware. Niet bij radio: daar meldt de WiiM niets
    // extra's, en elke vraag minder laat de WiiM met rust tijdens het afspelen (haperingen).
    if (source === 'radio') return base;
    try {
      const m = await this.json<{ metaData?: Record<string, string> }>('getMetaInfo');
      const md = m.metaData ?? {};
      base.title = clean(md.title) || base.title;
      base.artist = clean(md.artist) || base.artist;
      base.album = clean(md.album) || base.album;
      const art = clean(md.albumArtURI);
      if (art && /^https?:/.test(art)) base.artUrl = art;
      if (md.sampleRate && md.bitDepth && Number(md.sampleRate) > 0) {
        base.quality = `${md.bitDepth}-bit · ${(Number(md.sampleRate) / 1000).toFixed(1).replace('.0', '')} kHz`;
      }
    } catch {
      /* oudere firmware: geen getMetaInfo */
    }
    return base;
  }

  play() {
    return this.command('setPlayerCmd:resume');
  }
  pause() {
    return this.command('setPlayerCmd:pause');
  }
  next() {
    return this.command('setPlayerCmd:next');
  }
  prev() {
    return this.command('setPlayerCmd:prev');
  }
  setVolume(v: number) {
    const vol = Math.max(0, Math.min(100, Math.round(v)));
    return this.command(`setPlayerCmd:vol:${vol}`);
  }
  /* ---------- Klank (EQ) ---------- */

  async eqState(): Promise<{ on: boolean; presets: string[]; current?: string }> {
    if (DEMO) return { on: true, presets: ['Flat', 'Rock', 'Pop', 'Jazz', 'Classical', 'Bass Booster', 'Treble Booster', 'Vocal Booster', 'Loudness'], current: 'Rock' };
    const [stat, list] = await Promise.all([this.json<{ EQStat?: string }>('EQGetStat'), this.json<string[]>('EQGetList')]);
    let current: string | undefined;
    try {
      // Nieuwere firmware geeft hier de naam van de actieve preset.
      const band = await this.json<{ Name?: string; name?: string }>('EQGetBand');
      current = band.Name ?? band.name;
    } catch {
      /* oudere firmware */
    }
    return { on: stat.EQStat === 'On', presets: Array.isArray(list) ? list : [], current };
  }
  eqOn(on: boolean) {
    return this.command(on ? 'EQOn' : 'EQOff');
  }
  eqLoad(name: string) {
    return this.command(`EQLoad:${encodeURIComponent(name)}`);
  }

  /** Naar een positie springen (seconden). */
  seek(seconds: number) {
    return this.command(`setPlayerCmd:seek:${Math.max(0, Math.round(seconds))}`);
  }
  setMute(on: boolean) {
    return this.command(`setPlayerCmd:mute:${on ? 1 : 0}`);
  }
  /** Laat de WiiM zelf een stream afspelen (radio): volle kwaliteit, telefoon niet nodig. */
  private presetCache: { at: number; list: { number: number; name: string; source: string }[] } | null = null;

  /** Voorkeuzes van de WiiM (WiiM Home > zender > ... > Preset). */
  async presets(): Promise<{ number: number; name: string; source: string }[]> {
    if (this.presetCache && Date.now() - this.presetCache.at < 60_000) return this.presetCache.list;
    const r = await this.json<{ preset_list?: { number: number | string; name?: string; source?: string }[] }>('getPresetInfo');
    const list = (r.preset_list ?? []).map((p) => ({ number: Number(p.number), name: decodeHex(p.name ?? ''), source: p.source ?? '' }));
    this.presetCache = { at: Date.now(), list };
    return list;
  }

  /**
   * Gijs 23 nov: losse stream-adressen (ook via WiiM Home 'Open Network Stream') springen op de WiiM ~10 s terug;
   * dezelfde zender via WiiM Radio (WiiM's eigen radiodienst, geen TuneIn) niet. Staat de zender als voorkeuze
   * uit WiiM Radio op de WiiM, dan start de app die voorkeuze. Geen TuneIn-voorkeuzes (Gijs: niet via TuneIn).
   */
  async presetFor(title: string): Promise<number | null> {
    const norm = (v: string) => v.toLowerCase().replace(/radio|[^a-z0-9]/g, '');
    // Frequentie en wat erna komt weg ('KEXP 90.3 FM Seattle' = 'KEXP'); Pinguin Indie heet bij WiiM/TuneIn 'Pinguin Radio'.
    let t = norm(title.replace(/\s\d+[.,]\d.*$/, ''));
    if (t === 'pinguinindie') t = 'pinguin';
    if (t.length < 3) return null;
    try {
      const list = (await this.presets()).filter((p) => !/tunein/i.test(p.source));
      const hit = list.find((p) => norm(p.name) === t) ?? list.find((p) => t.length >= 5 && t !== 'pinguin' && norm(p.name).includes(t));
      return hit ? hit.number : null;
    } catch {
      return null;
    }
  }

  async playUrl(url: string, title = 'Radio') {
    const preset = DEMO ? null : await this.presetFor(title);
    if (preset != null) {
      setUpnpRadio(false);
      return this.command(`MCUKeyShortClick:${preset}`);
    }
    // Gijs 23 nov: dezelfde stream hapert als BitterFM hem start (WiiM: 'CustomPushUrl', https) en niet via
    // WiiM Home. Proef: de WiiM de onversleutelde variant geven bij zenders waarvan getest is dat die bestaat
    // (scheelt de WiiM het ontsleutelen). Getest 23 nov: Pinguin, KINK/streamtheworld, NPO, Radio BOB.
    url = url.replace(/^https:\/\/((?:[a-z0-9-]+\.)*(?:pinguinradio\.com|streamtheworld\.com|omroep\.nl|radiobob\.de)(?:[:/?]|$))/i, 'http://$1');
    // Tekens die het commando zelf zouden breken, coderen (bijv. & in een stream-adres).
    const safe = url.replace(/&/g, '%26').replace(/#/g, '%23').replace(/ /g, '%20');
    // Afspeellijsten (.m3u/.pls) via het m3u-commando; HLS (.m3u8, o.a. BBC) speelt de WiiM gewoon af.
    const isList = /\.(m3u|pls)(\?|$)/i.test(url);
    // Gijs 23 nov: via dit commando haperde de WiiM, via WiiM Home niet. Eerst UPnP (zoals muziekapps een
    // stream sturen; geen TuneIn). Niet voor afspeellijsten en HLS (.m3u8). Lukt het niet: het oude commando.
    if (!isList && !/\.m3u8(\?|$)/i.test(url) && !DEMO && (await nativeApi()) >= 63) {
      wiimCommandAt = Date.now();
      if (await upnpPlay(this.host, url, title)) {
        setUpnpRadio(true);
        return 'OK';
      }
    }
    setUpnpRadio(false);
    return this.command(isList ? `setPlayerCmd:m3u:play:${safe}` : `setPlayerCmd:play:${safe}`);
  }
  lineIn() {
    return this.command('setPlayerCmd:switchmode:line-in');
  }
}
