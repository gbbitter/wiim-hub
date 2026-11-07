# BitterFM: werkafspraken

Eigenaar: Gijs. Communicatie in het Nederlands. Werk zuinig: geen onnodige stappen, screenshots of builds.

## Wat het is
Radio- en Spotify-app voor de WiiM Pro Plus thuis (WiiM → Technics SU-4). Android-app (Capacitor) voor Gijs' Pixel 9,
webversie (PWA) op https://radio.gijsbitter.nl voor de iPhone van Aline.

## Opbouw
- `src/App.tsx`: schermen (Home met Radio/Spotify-schakelaar, Zoeken, Bibliotheek, Instellingen), speler onderin, Thuis/Telefoon.
- `src/lib/wiim.ts`: LinkPlay HTTP API (https, eigen certificaat); in Android via `WiimHttpPlugin.java`.
- `src/lib/spotify.ts`: PKCE, endpoints van na feb 2026 (`/me/library`, `/playlists/{id}/items`, search limit ≤10).
- `src/lib/phone.ts` + `PlaybackService.java`: radio op de telefoon (Media3, bluetooth/stuurknoppen).
- `src/lib/radio.ts`: Radio Browser + `CURATED` (o.a. BBC 6 Music, wereldwijde HLS).
- `src/lib/levels.ts`: volume per zender; `src/lib/recognize.ts`: AudD ('Wat speelt er?').
- `src/lib/update.ts`: OTA-webupdates. Native code gewijzigd? Verhoog `NATIVE_API` (WiimHttpPlugin.java) en, alleen als
  de web-code die nieuwe native code nodig heeft, `MIN_NATIVE` (vite.config.ts).

## Uitrol
- Push naar `main` → GitHub Actions bouwt `BitterFM.apk` (release `laatste`) en Vercel de webversie.
- APK voor anderen: https://radio.gijsbitter.nl/BitterFM.apk (`api/apk.js`, Vercel-env `GITHUB_TOKEN` met leesrecht; repo is privé).
- Webwijzigingen: gebruiker tikt 'Zoeken naar update'. Native wijzigingen: nieuwe APK installeren.

## Let op
- Geen toegang tot meldingen/toegankelijkheid vragen: Play Protect blokkeert dan de installatie.
- Spotify-app 'Radio' (Client ID staat als standaard in `store.ts`); redirect-URI's: `nl.gijsbitter.wiimhub://callback`
  en `https://radio.gijsbitter.nl/`. Aline staat bij User Management.
- iPhone kan de WiiM niet direct bedienen (webapp); Spotify wel via Connect.
- WiiM: IP 192.168.2.132 (gereserveerd in KPN Box 12), wifi kanaal 36.
