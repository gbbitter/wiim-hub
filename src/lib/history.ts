/**
 * 'Eerder gedraaid' per favoriete zender: de app onthoudt zelf de nummers die de
 * stream meestuurt (ICY/WiiM) terwijl je luistert. Alleen op dit toestel.
 */

export interface Played {
  title: string;
  artist: string;
  at: number;
}

const KEY = 'bitterfm.played';
const MAX = 25;

function readAll(): Record<string, Played[]> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

export function getPlayed(stationId: string): Played[] {
  return readAll()[stationId] ?? [];
}

/** Voegt een nummer toe (nieuwste eerst); hetzelfde nummer achter elkaar telt één keer. */
export function recordPlayed(stationId: string, title: string, artist: string): Played[] {
  const all = readAll();
  const list = all[stationId] ?? [];
  const last = list[0];
  if (last && last.title === title && last.artist === artist) return list;
  const next = [{ title, artist, at: Date.now() }, ...list].slice(0, MAX);
  all[stationId] = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* vol of geblokkeerd: dan alleen deze sessie */
  }
  return next;
}
