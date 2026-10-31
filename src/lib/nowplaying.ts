import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNative } from './native';

/** Pixel 'Nu speelt': nummers die je telefoon in de kamer herkent (alleen Android-app). */

export interface Heard {
  title: string;
  artist: string;
  at: number;
}

interface Raw {
  title?: string;
  text?: string;
  at?: number;
}

interface NowPlayingPlugin {
  status(): Promise<Raw & { granted: boolean }>;
  openSettings(): Promise<void>;
  addListener(event: 'song', fn: (e: Raw) => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<NowPlayingPlugin>('NowPlaying');

// Teksten die geen artiest zijn (uitleg in de melding).
const HINT = /(tik|tap|geschiedenis|history|meer info|more)/i;

/** 'Everlong by Foo Fighters', 'Everlong van Foo Fighters' of titel + tekst los. */
export function parse(r: Raw): Heard | null {
  const t = (r.title ?? '').trim();
  if (!t) return null;
  const m = t.match(/^(.*\S)\s+(?:by|van|von|de|par|·|–|-)\s+(\S.*)$/);
  if (m) return { title: m[1], artist: m[2], at: r.at ?? Date.now() };
  const text = (r.text ?? '').trim();
  return { title: t, artist: text && !HINT.test(text) ? text : '', at: r.at ?? Date.now() };
}

export const nowPlaying = {
  supported: isNative,
  async status(): Promise<{ granted: boolean; available: boolean; last: Heard | null }> {
    if (!isNative) return { granted: false, available: false, last: null };
    try {
      const s = await Native.status();
      return { granted: s.granted, available: true, last: parse(s) };
    } catch {
      // Oudere app zonder deze functie.
      return { granted: false, available: false, last: null };
    }
  },
  openSettings: () => Native.openSettings().catch(() => undefined),
  onSong(fn: (h: Heard) => void) {
    if (!isNative) return null;
    return Native.addListener('song', (e) => {
      const h = parse(e);
      if (h) fn(h);
    }).catch(() => null);
  },
};
