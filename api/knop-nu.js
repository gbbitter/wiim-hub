// Wat speelt er op een radiostream, met albumhoes: voor de BitterFM-knop (ESP32 aan de muur).
// GET /api/knop-nu?url=<stream-url>  ->  { title, artist, art }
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
  const icy = await icyTitle(url);
  const s = split(icy?.title);
  const art = s ? await cover(s.artist, s.title) : '';
  // Kort in de CDN bewaren: alle knoppen (en herhaalde vragen) delen één uitlezing.
  res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=15');
  res.status(200).send(JSON.stringify({ title: s?.title || '', artist: s?.artist || '', art, station: icy?.name || '' }));
}
