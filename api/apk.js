// Nieuwste BitterFM.apk downloaden zonder GitHub-account: de repo is privé, dus deze functie
// vraagt met GITHUB_TOKEN (Vercel-omgevingsvariabele, alleen leesrechten op wiim-hub) een
// tijdelijke downloadlink op en stuurt de bezoeker daarheen.
const RELEASE_PAGE = 'https://github.com/gbbitter/wiim-hub/releases/tag/laatste';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const token = process.env.GITHUB_TOKEN;
  if (!token) return res.redirect(302, RELEASE_PAGE);
  const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'BitterFM', Accept: 'application/vnd.github+json' };
  try {
    const rel = await fetch('https://api.github.com/repos/gbbitter/wiim-hub/releases/tags/laatste', { headers });
    if (!rel.ok) throw new Error(`release ${rel.status}`);
    const asset = (await rel.json()).assets?.find((a) => a.name === 'BitterFM.apk');
    if (!asset) throw new Error('geen BitterFM.apk in de release');
    const file = await fetch(asset.url, { headers: { ...headers, Accept: 'application/octet-stream' }, redirect: 'manual' });
    const location = file.headers.get('location');
    if (!location) throw new Error(`download ${file.status}`);
    return res.redirect(302, location);
  } catch (e) {
    return res.status(502).send(`BitterFM.apk is nu niet te downloaden (${e.message}). Probeer het later opnieuw.`);
  }
}
