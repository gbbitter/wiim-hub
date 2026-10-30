# Draaiknop

Een app om de WiiM Pro Plus thuis te bedienen, in de stijl van een Technics-tuner uit de jaren tachtig.
Draai aan de afstemknop om te wisselen tussen KINK, andere radiozenders en je Spotify-playlists.

- **Thuis:** radio speelt de WiiM zelf af, rechtstreeks van de zender. Spotify gaat via Spotify Connect naar de WiiM.
- **Telefoon:** radio speelt op de telefoon zelf, bijvoorbeeld in de auto via bluetooth. Zender en nummer staan op
  het scherm van de auto en de stuurknoppen wisselen van zender. Spotify gaat naar de Spotify-app op de telefoon.
- **Het hartje** zet een radionummer in de Spotify-playlist *Gehoord op de radio*, of slaat een Spotify-nummer op.
- **Bijwerken** kan in de app zelf (*Instellingen → App bijwerken*), zonder nieuwe APK.

## Installeren op de Pixel

1. Open op je telefoon de [laatste versie](https://github.com/gbbitter/wiim-hub/releases/tag/laatste) en download `Draaiknop.apk`.
2. Open het bestand en installeer het over de vorige versie heen; je instellingen blijven bewaard.

Elke push naar `main` bouwt automatisch een nieuwe APK via GitHub Actions. Mislukt een build, dan staat het bouwlog
bij de release *bouwlog*.

## Webversie op Vercel (voor updates en voor iPhone)

De webversie is nodig voor twee dingen: de update-knop in de Android-app haalt daar nieuwe versies op, en op een
iPhone gebruik je de app via de browser.

1. Ga naar [vercel.com/new](https://vercel.com/new) en importeer de repository `gbbitter/wiim-hub`.
2. Vercel herkent de instellingen zelf (`vercel.json`). Kies **Deploy**.
3. Staat de site niet op `https://radio.gijsbitter.nl`? Vul het echte adres in de app in bij
   *Instellingen → App bijwerken → Update-adres*.

Daarna bouwt Vercel bij elke push automatisch een nieuwe versie.

### Op de iPhone

1. Open het Vercel-adres in **Safari**.
2. Tik op het deelicoon en kies **Zet op beginscherm**.
3. Koppel Spotify bij *Instellingen* (zie hieronder).

Op de iPhone werkt alles behalve het rechtstreeks bedienen van de WiiM: dat kan een browser niet. Spotify kan wél
naar de WiiM (*Thuis*). Radio speelt op de telefoon; via AirPlay in het bedieningspaneel van de iPhone kun je het
naar de WiiM sturen.

## Spotify koppelen (eenmalig)

1. Ga naar [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) en maak een app aan.
2. Redirect URI's:
   - `nl.gijsbitter.wiimhub://callback` (Android-app)
   - het Vercel-adres met een `/` erachter, bijv. `https://radio.gijsbitter.nl/` (iPhone/browser)
3. Vink **Web API** aan en sla op.
4. Plak de **Client ID** in de app bij *Instellingen → Spotify* en tik op *Inloggen bij Spotify*.
   Het client secret is niet nodig.

Spotify eist Premium voor eigen apps. Iemand anders laten inloggen (maximaal 5 mensen): voeg diegene toe bij
*User Management* in het Spotify-dashboard, met het e-mailadres van diens Spotify-account.

Ziet Spotify je WiiM niet? Kies hem één keer als speaker in de gewone Spotify-app. Voor *Telefoon* moet de
Spotify-app op de telefoon even open zijn geweest.

## Ontwikkelen

```bash
npm install
npm run dev            # webversie op de laptop
npm run android:sync   # bouwen en naar het Android-project kopiëren
```

- De WiiM gebruikt een eigen https-certificaat. Verzoeken naar de WiiM lopen via `WiimHttpPlugin.java`, die dat
  certificaat alleen accepteert voor adressen in het thuisnetwerk.
- Radio op de telefoon: `PlaybackService.java` (Media3) met `PhonePlayerPlugin.java`.
- Updates: `vite.config.ts` schrijft `update.json`; `src/lib/update.ts` downloadt en activeert een nieuwe versie.
  Verander je native code, verhoog dan `NATIVE_API` in `WiimHttpPlugin.java` én `MIN_NATIVE` in `vite.config.ts`,
  zodat de app weet dat er een nieuwe APK nodig is.
- `android/app/draaiknop-debug.keystore` is een debug-sleutel voor eigen gebruik, zodat updates over de vorige
  versie heen installeren. Niet gebruiken voor de Play Store.
