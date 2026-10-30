import { lanGet } from './native';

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
};

/** Demostand (?demo in de adresbalk) om het scherm te bekijken zonder WiiM. */
const DEMO = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('demo');
const DEMO_STATUS: WiimStatus = {
  ...OFFLINE,
  online: true,
  playing: true,
  state: 'play',
  volume: 34,
  source: 'radio',
  title: 'Everlong',
  artist: 'Foo Fighters',
  quality: 'MP3  128 kbps',
};

function sourceFromMode(mode: string): Source {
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
  return /^(un_?known|unknown|null|none)$/i.test(t) ? '' : t;
}

export class Wiim {
  constructor(public host: string) {}

  private url(command: string) {
    return `https://${this.host}/httpapi.asp?command=${command}`;
  }

  async command(command: string): Promise<string> {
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
    if (DEMO) return { ...DEMO_STATUS };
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
    };

    // Rijkere metadata (albumhoes, kwaliteit) op nieuwere firmware.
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
  setMute(on: boolean) {
    return this.command(`setPlayerCmd:mute:${on ? 1 : 0}`);
  }
  /** Laat de WiiM zelf een stream afspelen (radio): volle kwaliteit, telefoon niet nodig. */
  playUrl(url: string) {
    return this.command(`setPlayerCmd:play:${url}`);
  }
  lineIn() {
    return this.command('setPlayerCmd:switchmode:line-in');
  }
}
