// Afspeellijst met één stream, voor de WiiM (Gijs 23 nov): via 'setPlayerCmd:play' en via UPnP sprong de WiiM
// bij Pinguin steeds ~10 s terug, via WiiM Home niet. Proef: de WiiM de stream als afspeellijst geven
// (setPlayerCmd:m3u:play), zodat hij hem op dezelfde manier speelt als zenders uit WiiM Home.
// Adres: /r/<base64url van de stream>.m3u (zonder ? en &, die het WiiM-commando zouden breken).
export default function handler(req, res) {
  let url = '';
  try {
    url = Buffer.from(String(req.query.s || ''), 'base64url').toString('utf8');
  } catch {
    url = '';
  }
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return res.status(400).send('ongeldig adres');
  res.setHeader('Content-Type', 'audio/x-mpegurl');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(`#EXTM3U\n#EXTINF:-1,Radio\n${url}\n`);
}
