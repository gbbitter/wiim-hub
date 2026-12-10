import { isNative } from './native';

/** Kleine laag rond localStorage; alles blijft op de telefoon zelf. */

export type Station =
  | {
      kind: 'radio';
      id: string;
      name: string;
      url: string;
      logo?: string;
      /** Website van de zender; daar komt het logo vandaan als de radiodatabase er geen heeft. */
      homepage?: string;
      tagline?: string;
    }
  | {
      kind: 'spotify';
      id: string;
      name: string;
      uri: string;
      image?: string;
      tagline?: string;
    };

export const DEFAULT_STATIONS: Station[] = [
  {
    kind: 'radio',
    id: 'kink',
    name: 'KINK',
    tagline: 'No Alternative',
    url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/KINK.mp3',
    homepage: 'https://kink.nl',
  },
  {
    kind: 'radio',
    id: 'kink-distortion',
    name: 'KINK Distortion',
    tagline: 'Hard & heavy',
    url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/KINK_DISTORTION.mp3',
    homepage: 'https://kink.nl',
  },
  {
    kind: 'radio',
    id: 'kink-dna',
    name: 'KINK DNA',
    tagline: 'De klassiekers',
    url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/KINK_DNA.mp3',
    homepage: 'https://kink.nl',
  },
];

export interface Settings {
  /** Waar het geluid uitkomt: de WiiM thuis of deze telefoon (bijv. in de auto). */
  output: 'wiim' | 'phone';
  /** Laatst gekozen tabblad op Luisteren: radio of Spotify. */
  mode: 'radio' | 'spotify';
  /** Adres van de webversie op Vercel; daar haalt de update-knop nieuwe versies op. */
  updateUrl: string;
  /** Token voor nummerherkenning via AudD. */
  auddToken?: string;
  wiimHost: string;
  spotifyClientId: string;
  spotifyDeviceId?: string;
  heardPlaylistId?: string;
  /** Eigen playlist 'BitterFM' voor alle hartjes in de app. */
  bitterPlaylistId?: string;
  /** BitterFM-mix: elk heel uur het nieuws tussen twee nummers. */
  mixNews?: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  // In de browser/op iPhone kan de app de WiiM niet rechtstreeks bereiken.
  output: isNative ? 'wiim' : 'phone',
  mode: 'radio',
  updateUrl: 'https://radio.gijsbitter.nl',
  wiimHost: '192.168.2.132',
  // Client ID van de Spotify-app 'Radio' (niet geheim; het secret wordt nergens gebruikt).
  spotifyClientId: 'eb5899f8560c42178e933355cded2071',
};

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* opslag niet beschikbaar: negeren */
  }
}

/** Opgeslagen zenders naar een betere stream zetten waar die bekend en getest is. */
function upgrade(s: Station): Station {
  if (s.kind !== 'radio') return s;
  // BBC: wereldwijde HLS ook in 320 kbps (6 Music, 1, 1Xtra, 2, 3, 4, 5 Live, World Service getest nov 2026).
  const url = s.url
    .replace(/(\/ww\/bbc_[a-z0-9_]+\/bbc_[a-z0-9_]+\.isml\/bbc_[a-z0-9_]+-audio(?:%3d|=))(?:48000|96000|128000)(\.norewind\.m3u8)/, (_, a, b) => `${a}320000${b}`)
    // Getest 21 nov 2026 (icy-br van de server zelf):
    // Pinguin Indie: precies het adres dat WiiM Home gebruikt (320 kbps). Test Gijs 23 nov: via BitterFM gestart
    // op PinguinRadio192.mp3 en de app gedwongen gestopt = toch haperen; via WiiM Home (dit adres) niet.
    .replace(/^https?:\/\/streams\.pinguinradio\.com\/PinguinRadio(?:64|96|128|192|320)\.mp3(?!\?ngsw-bypass$).*$/i, 'https://streams.pinguinradio.com/PinguinRadio320.mp3?ngsw-bypass')
    // Radio BOB: alle kanalen hebben mp3-192 (hoger bestaat niet; vraag je 320, dan krijg je ook 192).
    .replace(/^(https?:\/\/streams\.radiobob\.de\/[a-z0-9-]+\/)(?:aac-\d+|mp3-(?:64|96|128))(\/.*)?$/i, (_, a, b) => `${a}mp3-192${b ?? '/'}`)
    // NPO: 'bb-mp3' = 192 kbps; aac- en sb-varianten zijn 64-128.
    .replace(/^https?:\/\/icecast\.omroep\.nl\/([a-z0-9]+)-(?:sb|bb)-(?:aac|mp3)$/i, 'https://icecast.omroep.nl/$1-bb-mp3')
    // KINK: MP3 192 via de vaste doorverwijzing (AAC-varianten 64-128, losse servers verlopen).
    .replace(/^https?:\/\/(?:\d+\.live\.streamtheworld\.com(?::\d+)?\/(KINK(?:_DISTORTION|_DNA)?)(?:AAC2?)?_SC|playerservices\.streamtheworld\.com\/api\/livestream-redirect\/(KINK(?:_DISTORTION|_DNA)?)AAC2?\.aac.*)$/i,
      (_, a, b) => `https://playerservices.streamtheworld.com/api/livestream-redirect/${(a ?? b).toUpperCase()}.mp3`);
  return url === s.url ? s : { ...s, url };
}

export const store = {
  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...read<Partial<Settings>>('settings', {}) };
  },
  saveSettings(patch: Partial<Settings>) {
    write('settings', { ...this.settings(), ...patch });
  },
  stations(): Station[] {
    // Tegel 'Wrapped 2026' (2 dec kort toegevoegd) weer weg: Gijs wil hem alleen in de mix.
    return read<Station[]>('stations', DEFAULT_STATIONS)
      .filter((s) => !(s.kind === 'spotify' && s.uri === 'spotify:playlist:37i9dQZEVXgIO0W3Xo9RHO'))
      .map(upgrade);
  },
  saveStations(list: Station[]) {
    write('stations', list);
  },
  lastStationId(): string | null {
    return read<string | null>('lastStation', null);
  },
  saveLastStationId(id: string) {
    write('lastStation', id);
  },
};
