import { setNativeTitleOrder } from './native';
import { artistOrder, isLoggedIn } from './spotify';

/*
 * Volgorde in een streamtitel: de meeste zenders sturen 'Artiest - Titel', sommige 'Titel - Artiest'.
 * Per nummer één keer in Spotify nagekeken; per zender bijgehouden welke volgorde meestal klopt,
 * voor nummers die Spotify niet kent. Android krijgt dezelfde gegevens (melding, auto, WiiM).
 */

type Saved = { pairs: Record<string, boolean>; stations: Record<string, [number, number]> };
const KEY = 'titleOrder';
const MAX_PAIRS = 400;

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '') as Saved;
    if (s && s.pairs && s.stations) return s;
  } catch {
    /* leeg of kapot */
  }
  return { pairs: {}, stations: {} };
}

const saved = load();
const pending = new Set<string>();

/** Zelfde als NowPlaying.norm in Android. */
export function norm(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const pairKey = (left: string, right: string) => `${norm(left)}|${norm(right)}`;

/** True als 'left - right' eigenlijk 'Titel - Artiest' is. */
export function isSwapped(left: string, right: string, station: string) {
  const k = pairKey(left, right);
  if (k in saved.pairs) return saved.pairs[k];
  const t = saved.stations[station];
  return !!t && t[0] > t[1];
}

function persist() {
  const keys = Object.keys(saved.pairs);
  if (keys.length > MAX_PAIRS) for (const k of keys.slice(0, keys.length - MAX_PAIRS)) delete saved.pairs[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    /* geen opslag */
  }
  syncNative();
}

/** Android de laatste stand geven (bij start en na elke nieuwe vondst). */
export function syncNative() {
  const swapStations = Object.entries(saved.stations)
    .filter(([, t]) => t[0] > t[1])
    .map(([s]) => s);
  setNativeTitleOrder(JSON.stringify({ pairs: saved.pairs, stations: swapStations }));
}

/** Op de achtergrond nakijken in Spotify; de volgende titelcontrole gebruikt het antwoord. */
export function checkOrder(left: string, right: string, station: string) {
  const k = pairKey(left, right);
  if (k in saved.pairs || pending.has(k) || !isLoggedIn()) return;
  pending.add(k);
  void artistOrder(left, right)
    .then((swap) => {
      if (swap === null) return;
      saved.pairs[k] = swap;
      const t = saved.stations[station] ?? [0, 0];
      t[swap ? 0 : 1] += 1;
      saved.stations[station] = t;
      persist();
    })
    .catch(() => undefined)
    .finally(() => pending.delete(k));
}

// Android na een herstart van de app meteen de bekende volgordes geven.
if (Object.keys(saved.pairs).length) syncNative();
