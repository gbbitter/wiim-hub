/**
 * Volume gelijktrekken tussen zenders.
 *
 * Radiozenders zenden niet even hard uit, en een live stream kan de app niet
 * 'normaliseren' zoals Spotify dat doet. Daarom leert de app per zender hoeveel
 * harder of zachter hij moet: draai je binnen een minuut na het wisselen aan
 * het volume, dan geldt dat als correctie voor die zender. Later draaien
 * verandert je algemene luistervolume. Bij het wisselen zet de app het volume
 * dan zelf op 'algemeen volume + correctie van die zender'.
 */

const KEY = 'levels';
const WINDOW_MS = 60_000;

interface Saved {
  base: number | null;
  offsets: Record<string, number>;
}

function load(): Saved {
  try {
    return { base: null, offsets: {}, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { base: null, offsets: {} };
  }
}

function save(s: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* negeren */
  }
}

const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

let current: string | null = null;
let switchedAt = 0;

export const levels = {
  /** Bij het starten van een zender: het volume dat hij moet krijgen (of null als nog onbekend). */
  switchTo(key: string, currentVolume: number): number | null {
    const s = load();
    current = key;
    switchedAt = Date.now();
    if (s.base == null) {
      s.base = currentVolume - (s.offsets[key] ?? 0);
      save(s);
      return null;
    }
    return clamp(s.base + (s.offsets[key] ?? 0));
  },

  /** Jij draait aan het volume: leren of het een correctie voor deze zender is. */
  learn(volume: number) {
    if (!current) return;
    const s = load();
    if (s.base == null || Date.now() - switchedAt < WINDOW_MS) {
      if (s.base == null) s.base = volume;
      s.offsets[current] = volume - s.base;
    } else {
      s.base = volume - (s.offsets[current] ?? 0);
    }
    save(s);
  },

  /** Alle geleerde correcties wissen. */
  reset() {
    save({ base: null, offsets: {} });
  },

  count() {
    return Object.values(load().offsets).filter((v) => v !== 0).length;
  },
};
