// Wat speelt er op een radiostream, met albumhoes: voor de BitterFM-knop (ESP32 aan de muur).
// GET /api/knop-nu?url=<stream-url>[&name=<zendernaam>]  ->  { title, artist, art, station }
// Titel uit de ICY-metadata van de stream zelf; hoes via de iTunes-zoek-API (JPEG, 480x480).
import http from 'node:http';
import https from 'node:https';

/** Eerste StreamTitle uit de stream lezen (volgt max. 3 doorverwijzingen), met de zendernaam (icy-name). */
function icyTitle(url, hops = 0) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { req.destroy(); } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 6000);
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'Icy-MetaData': '1', 'User-Agent': 'BitterFM-knop' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) {
        const next = new URL(res.headers.location, url).toString();
        // Niet finish(null): dan was de belofte al ingelost en kwam de titel na de doorverwijzing nooit aan.
        done = true;
        clearTimeout(timer);
        try { req.destroy(); } catch {}
        icyTitle(next, hops + 1).then(resolve);
        return;
      }
      const metaint = Number(res.headers['icy-metaint']);
      const name = String(res.headers['icy-name'] || '').trim();
      if (res.statusCode !== 200 || !metaint) return finish(name ? { title: null, name } : null);
      let buf = Buffer.alloc(0);
      res.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length <= metaint) return;
        const len = buf[metaint] * 16;
        if (buf.length < metaint + 1 + len) return;
        const meta = buf.subarray(metaint + 1, metaint + 1 + len).toString('utf8');
        const m = meta.match(/StreamTitle='(.*?)';/);
        finish({ title: m ? m[1] : '', name });
      });
      res.on('error', () => finish(name ? { title: null, name } : null));
    });
    req.on('error', () => finish(null));
  });
}

/** "Artiest - Titel" splitsen; zendernaam/reclame negeren. */
function split(raw) {
  const t = (raw || '').trim();
  if (!t || /^(pinguin|kink|npo|radio|bbc|reclame|advert|commercial|nieuws|jingle)\b/i.test(t) && !t.includes(' - ')) return null;
  const i = t.indexOf(' - ');
  if (i < 0) return { artist: '', title: t };
  return { artist: t.slice(0, i).trim(), title: t.slice(i + 3).trim() };
}


/* ---------- Omroep-API's: dezelfde bronnen als de app (src/lib/onair.ts; daar wijzigen = hier ook). ---------- */
// Voor zenders die geen (goede) titel in de stream sturen: NPO Radio 2, Radio BOB!, BBC, VRT, ABC, NTS.

const getJson = async (url) => (await fetch(url, { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'BitterFM-knop' } })).json();
const compact = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const VRT = [[/bruut/i, 'stubrubruut'], [/vuurland/i, 'stubru-vuurland'], [/stu(dio)?\s*bru(ssel)?/i, 'stubru'], [/\bmnm\b/i, 'mnm'],
  [/\bradio\s*1\b/i, 'radio1'], [/\bklara\b/i, 'klara']];
const BOB = {
  '2000er': 565, '80errock': 97, '80srock': 97, '90errock': 98, '90srock': 98, acdc: 72, alternative: 15,
  alternativerock: 15, bestofrock: 96, blues: 557, bosshoss: 497, christmas: 76, christmasrock: 76,
  classicrock: 16, collegerock: 634, country: 567, deathmetal: 511, deutsch: 81, deutschrock: 81, donots: 615,
  donotsrockshow: 615, emo: 644, fury: 498, furyintheslaughterhouse: 498, gothic: 235, grunge: 102,
  hardrock: 101, hartesaite: 14, kuschelrock: 106, live: 69, livestream: 69, national: 69, metal: 99,
  metalcore: 347, metallica: 385, mittelalter: 234, mittelalterrock: 234, newcomer: 492, ritter: 346,
  parabelritter: 346, progrock: 566, punk: 103, queen: 132, rockabilly: 104, rockhits: 95, rockparty: 384,
  singersong: 100, singersongwriter: 100, southernrock: 267, symphonicmetal: 510, tobiassammetrockshow: 482,
  unplugged: 73, wacken: 135,
};
function bobStation(name, url) {
  const slug = url.match(/radiobob\.de\/(?:bob-)?([a-z0-9-]+)\//i)?.[1] ?? url.match(/radiobob([a-z0-9]+?)\d{4,}/i)?.[1];
  if (slug && BOB[compact(slug)]) return BOB[compact(slug)];
  const n = compact(name.replace(/radio|\bbob\b|!/gi, ''));
  const key = Object.keys(BOB).sort((a, b) => b.length - a.length).find((k) => n.includes(k));
  return key ? BOB[key] : n === '' ? 69 : null;
}
const amsterdamNow = (ms) => new Date(Date.now() - ms).toLocaleString('sv-SE', { timeZone: 'Europe/Amsterdam', hour12: false });

async function onAir(name, url) {
  const u = url.toLowerCase();
  if (/vrt/.test(u) || /studio brussel|stubru|\bmnm\b|klara/i.test(name)) {
    const ch = VRT.find(([re]) => re.test(name) || re.test(url))?.[1];
    if (ch) {
      const j = await getJson(`https://media-services-public.vrt.be/vualto-video-aggregator-web/rest/external/v2/channels/livestream-audio-${ch}`);
      const items = (j.schedule ?? []).filter((s) => s.nowOnAirItem?.title && (s.nowOnAirItem.nowOnAirType ?? 'MUSIC') === 'MUSIC');
      const it = (items.filter((s) => !s.time || Date.parse(s.time) <= Date.now()).pop() ?? items[0])?.nowOnAirItem;
      return { api: true, now: it?.title ? { title: it.title.trim(), artist: (it.artist ?? '').trim() } : null };
    }
  }
  if (/radiobob/.test(u) || /\b(radio|r\.)\s*bob\b/i.test(name)) {
    const id = bobStation(name, url);
    if (id) {
      const j = await getJson(`https://iris-bob.loverad.io/flow.json?station=${id}&offset=1&count=1`);
      const song = j.result?.entry?.[0]?.song?.entry?.[0];
      const artist = (song?.artist?.entry ?? []).map((a) => a.name?.trim()).filter(Boolean).join(', ');
      return { api: true, now: song?.title ? { title: song.title.trim(), artist } : null };
    }
  }
  const bbc = url.match(/\/(bbc_[a-z0-9_]+)\//i)?.[1]?.toLowerCase();
  if (bbc) {
    const j = await getJson(`https://rms.api.bbc.co.uk/v2/services/${bbc}/segments/latest?experience=domestic&offset=0&limit=1`);
    const s = j.data?.[0];
    return { api: true, now: s?.offset?.now_playing && s.titles?.secondary ? { title: s.titles.secondary, artist: s.titles.primary ?? '' } : null };
  }
  if (/abc|mediaserviceslive/.test(u) || /double\s*j|triple\s*j|unearthed/i.test(name)) {
    const svc = /doublej/.test(u) || /double\s*j/i.test(name) ? 'doublej' : /unearthed/.test(u) || /unearthed/i.test(name) ? 'unearthed'
      : /triplej/.test(u) || /triple\s*j/i.test(name) ? 'triplej' : null;
    if (svc) {
      const n = (await getJson(`https://music.abcradio.net.au/api/v1/plays/${svc}/now.json`)).now;
      const title = (n?.summary?.title ?? '').trim();
      const end = Date.parse(n?.played_time ?? '') + ((n?.recording?.duration ?? 0) + 90) * 1000;
      return { api: true, now: title && !(n?.recording?.duration && end < Date.now()) ? { title, artist: (n?.summary?.artist ?? '').trim() } : null };
    }
  }
  if (!/vrt/.test(u) && (/npo\s*radio\s*2|^radio\s*2$/i.test(name.trim()) || /(omroep|npo)[^ ]*radio-?2/.test(u))) {
    const j = await getJson('https://www.nporadio2.nl/api/miniplayer/info?channel=npo-radio-2');
    const cur = [...(j.data?.radioTrackPlays?.data ?? [])].sort((a, b) => (b.from ?? '').localeCompare(a.from ?? ''))[0];
    const ok = cur?.song && !(cur.until && cur.until < amsterdamNow(90_000));
    return { api: true, now: ok ? { title: cur.song.trim(), artist: (cur.artist ?? '').trim() } : null };
  }
  if ((/ntslive|radiomast\.io\/nts/.test(u) || /\bnts\b/i.test(name)) && !/mixtape/.test(u)) {
    const ch = /stream2|nts2\b/.test(u) || /\bnts\s*(radio\s*)?2\b/i.test(name) ? '2' : '1';
    const now = ((await getJson('https://www.nts.live/api/v2/live')).results ?? []).find((r) => r.channel_name === ch)?.now;
    const show = (now?.embeds?.details?.name || now?.broadcast_title || '').trim();
    return { api: true, now: show ? { title: show, artist: '' } : null };
  }
  return { api: false, now: null };
}

async function cover(artist, title) {
  if (!artist || !title) return '';
  const clean = (s) => s.replace(/\s*[([].*?[)\]]/g, '').replace(/\s+(feat|ft)\.?\s.*$/i, '').trim();
  const term = encodeURIComponent(`${clean(artist)} ${clean(title)}`);
  try {
    const r = await fetch(`https://itunes.apple.com/search?term=${term}&entity=song&limit=5&country=NL`, { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    const a = clean(artist).toLowerCase();
    const hit = j.results?.find((x) => (x.artistName || '').toLowerCase().includes(a.split(' ')[0])) ?? j.results?.[0];
    return hit?.artworkUrl100 ? hit.artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, '/480x480bb.jpg') : '';
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  const params = new URL(req.url, 'http://x').searchParams;
  const url = params.get('url') || '';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // Alleen een hoes zoeken (de hoes van de WiiM ontbrak of kon de knop niet lezen).
  if (params.get('artist') && params.get('title')) {
    const art = await cover(params.get('artist'), params.get('title'));
    res.setHeader('Cache-Control', 'public, s-maxage=86400');
    return res.status(200).send(JSON.stringify({ title: params.get('title'), artist: params.get('artist'), art }));
  }
  if (!/^https?:\/\//.test(url)) return res.status(400).send('{"error":"url ontbreekt"}');
  // Omroep-API (als de zender er een heeft) en ICY tegelijk; de API gaat voor, ook als die 'niets' meldt
  // (praatje/nieuws): dan geen oude of verkeerde streamtitel tonen.
  const name = params.get('name') || '';
  const [icy, oa] = await Promise.all([icyTitle(url), onAir(name, url).catch(() => ({ api: false, now: null }))]);
  const s = oa.now ?? (oa.api ? null : split(icy?.title));
  const art = s ? await cover(s.artist, s.title) : '';
  // Kort in de CDN bewaren: alle knoppen (en herhaalde vragen) delen één uitlezing.
  res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=15');
  res.status(200).send(JSON.stringify({ title: s?.title || '', artist: s?.artist || '', art, station: icy?.name || '' }));
}
