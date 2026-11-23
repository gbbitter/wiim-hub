import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { checkOrder, isSwapped } from './order';
import { isNative } from './native';

/**
 * Radio afspelen op de telefoon zelf (bijv. in de auto via bluetooth).
 *
 * Android: een native speler die doorspeelt met het scherm uit, en die zender
 * en nummer doorgeeft aan de auto. Stuurknoppen = volgende/vorige zender.
 * iPhone/browser: een gewone audio-speler met mediabediening op het vergrendelscherm.
 */

export interface PhoneItem {
  id: string;
  url: string;
  title: string;
  artwork?: string;
  /** Omroep-API (vanaf NATIVE_API 39): nummer/show ook na wisselen via het stuur. */
  apiType?: string;
  apiUrl?: string;
}

export interface PhoneState {
  playing: boolean;
  buffering: boolean;
  /** Er staat iets klaar of het speelt. */
  active: boolean;
  id: string | null;
  /** Wat de zender nu uitzendt, als de stream dat meestuurt. */
  nowTitle: string;
  nowArtist: string;
  /** Wat de stream zelf meldt op het moment dat het klinkt (rauw, bijv. 'Artiest - Titel'). */
  syncTitle: string;
  volume: number;
  error: string | null;
}

const IDLE: PhoneState = {
  playing: false,
  buffering: false,
  active: false,
  id: null,
  nowTitle: '',
  nowArtist: '',
  syncTitle: '',
  volume: 1,
  error: null,
};

interface NativeState {
  playing: boolean;
  playWhenReady: boolean;
  buffering: boolean;
  index: number;
  count: number;
  volume: number;
  id: string | null;
  title: string | null;
  artist: string | null;
  station: string | null;
  error: string | null;
  aheadMs?: number;
  /** 'StreamTitle' uit de stream zelf, gelijk met wat er klinkt (vanaf NATIVE_API 19). */
  streamTitle?: string | null;
}

interface PhonePlayerPlugin {
  load(o: { items: PhoneItem[]; index: number }): Promise<NativeState>;
  play(): Promise<NativeState>;
  pause(): Promise<NativeState>;
  stop(): Promise<NativeState>;
  next(): Promise<NativeState>;
  prev(): Promise<NativeState>;
  setVolume(o: { value: number }): Promise<NativeState>;
  getState(): Promise<NativeState>;
  addListener(event: 'state', fn: (s: NativeState) => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<PhonePlayerPlugin>('PhonePlayer');

/** "Artiest - Titel" uit de stream splitsen (of omgekeerd, zie order.ts); zendernaam zelf telt niet als nummer. */
export function splitStreamTitle(raw: string | null | undefined, station: string) {
  const t = (raw ?? '').trim();
  if (!t || t === station || /^https?:\/\//i.test(t)) return { title: '', artist: '' };
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!m) return { title: t, artist: '' };
  const left = m[1].trim();
  const right = m[2].trim();
  checkOrder(left, right, station);
  return isSwapped(left, right, station) ? { artist: right, title: left } : { artist: left, title: right };
}

type Listener = (s: PhoneState) => void;

class PhonePlayer {
  private state: PhoneState = IDLE;
  private listeners = new Set<Listener>();
  private items: PhoneItem[] = [];
  private index = 0;
  private audio: HTMLAudioElement | null = null;
  private nativeSub: Promise<PluginListenerHandle> | null = null;
  /** Browser/iPhone: pogingen om na een netwerkdip opnieuw te verbinden. */
  private webRetries = 0;
  private webRetryTimer: number | undefined;

  constructor() {
    if (isNative) {
      this.nativeSub = Native.addListener('state', (s) => this.fromNative(s));
      Native.getState()
        .then((s) => this.fromNative(s))
        .catch(() => undefined);
    }
  }

  get current() {
    return this.state;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.state);
    return () => void this.listeners.delete(fn);
  }

  private emit(patch: Partial<PhoneState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  private fromNative(s: NativeState) {
    const station = this.items.find((i) => i.id === s.id)?.title ?? s.station ?? '';
    // Niet s.title: daar zet de app zelf het nummer in (voor melding/auto). Dat teruglezen hield na een
    // zenderwissel de titel van de vorige zender vast. Alleen wat de stream zelf meldt telt.
    const now = splitStreamTitle(s.streamTitle, station);
    this.emit({
      playing: s.playing,
      buffering: s.buffering,
      active: s.count > 0 && (s.playWhenReady || s.playing),
      id: s.id,
      nowTitle: now.title,
      nowArtist: now.artist,
      syncTitle: s.streamTitle ?? '',
      volume: s.volume,
      error: s.error,
    });
  }

  /** Speelt de lijst zenders af vanaf `index`; volgende/vorige loopt door deze lijst. */
  async load(items: PhoneItem[], index: number) {
    this.items = items;
    this.index = index;
    if (isNative) {
      this.fromNative(await Native.load({ items, index }));
      return;
    }
    this.webPlay();
  }

  /** Audio die al binnen is maar nog moet klinken (ms): zoveel loopt een titel van de stream of API voor. */
  async latencyMs(): Promise<number> {
    if (isNative) {
      const s = await Native.getState().catch(() => null);
      return s?.aheadMs ?? 0;
    }
    const a = this.audio;
    if (!a || !a.buffered.length) return 0;
    return Math.max(0, (a.buffered.end(a.buffered.length - 1) - a.currentTime) * 1000);
  }

  async play() {
    if (isNative) return this.fromNative(await Native.play());
    if (this.audio) {
      // Live radio: opnieuw aansluiten in plaats van achter te lopen.
      this.audio.src = this.items[this.index].url;
      await this.audio.play().catch(() => undefined);
    }
  }

  async pause() {
    if (isNative) return this.fromNative(await Native.pause());
    this.audio?.pause();
  }

  async stop() {
    if (isNative) {
      this.fromNative(await Native.stop());
      this.emit({ active: false, id: null, nowTitle: '', nowArtist: '' });
      return;
    }
    window.clearTimeout(this.webRetryTimer);
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.emit({ ...IDLE, volume: this.state.volume });
  }

  async next() {
    if (isNative) return this.fromNative(await Native.next());
    this.index = (this.index + 1) % this.items.length;
    this.webPlay();
  }

  async prev() {
    if (isNative) return this.fromNative(await Native.prev());
    this.index = (this.index - 1 + this.items.length) % this.items.length;
    this.webPlay();
  }

  async setVolume(v: number) {
    const value = Math.max(0, Math.min(1, v));
    if (isNative) return this.fromNative(await Native.setVolume({ value }));
    if (this.audio) this.audio.volume = value;
    this.emit({ volume: value });
  }

  /* ---------- Browser / iPhone ---------- */

  private webPlay() {
    const item = this.items[this.index];
    if (!item) return;
    if (!this.audio) {
      const a = new Audio();
      a.preload = 'none';
      a.addEventListener('playing', () => {
        this.webRetries = 0;
        this.emit({ playing: true, buffering: false, active: true, error: null });
      });
      a.addEventListener('pause', () => this.emit({ playing: false }));
      a.addEventListener('waiting', () => this.emit({ buffering: true }));
      a.addEventListener('error', () => {
        // Netwerkdip (tunnel, wifi -> 4G): eerst een paar keer opnieuw verbinden met dezelfde stream.
        if (!a.getAttribute('src')) return;
        if (this.webRetries < 4) {
          const wait = [1000, 3000, 6000, 12000][this.webRetries++];
          this.emit({ buffering: true });
          window.clearTimeout(this.webRetryTimer);
          this.webRetryTimer = window.setTimeout(() => {
            const item = this.items[this.index];
            if (!item || !this.state.active) return;
            a.src = item.url;
            a.play().catch(() => undefined);
          }, wait);
          return;
        }
        this.emit({ playing: false, buffering: false, error: 'Stream niet bereikbaar' });
      });
      this.audio = a;
      const ms = navigator.mediaSession;
      if (ms) {
        ms.setActionHandler('play', () => void this.play());
        ms.setActionHandler('pause', () => void this.pause());
        ms.setActionHandler('nexttrack', () => void this.next());
        ms.setActionHandler('previoustrack', () => void this.prev());
      }
    }
    window.clearTimeout(this.webRetryTimer);
    this.webRetries = 0;
    this.audio.src = item.url;
    this.emit({ id: item.id, active: true, buffering: true, nowTitle: '', nowArtist: '', error: null });
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title,
        artist: 'BitterFM',
        artwork: item.artwork ? [{ src: item.artwork, sizes: '512x512' }] : [],
      });
    }
    this.audio.play().catch((e: Error) => this.emit({ playing: false, buffering: false, error: e.message }));
  }

  dispose() {
    void this.nativeSub?.then((h) => h.remove());
  }
}

export const phone = new PhonePlayer();
