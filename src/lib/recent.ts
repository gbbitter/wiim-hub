import type { Item } from './spotify';

/** 'Recent gezocht', zoals in Spotify: wat je vanuit de zoekresultaten opende of afspeelde. */
const KEY = 'bitterfm.recentSearch';
const MAX = 12;

export function recentItems(): Item[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Item[];
  } catch {
    return [];
  }
}

function save(list: Item[]) {
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
}

export function addRecent(it: Item) {
  const { kind, id, uri, name, subtitle, image, albumUri, albumId, albumName, artistId, artistName } = it;
  save([{ kind, id, uri, name, subtitle, image, albumUri, albumId, albumName, artistId, artistName }, ...recentItems().filter((x) => x.uri !== uri)]);
}

export function removeRecent(uri: string) {
  save(recentItems().filter((x) => x.uri !== uri));
}

export function clearRecent() {
  localStorage.removeItem(KEY);
}
