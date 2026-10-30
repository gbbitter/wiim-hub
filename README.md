# Draaiknop

Een Android-app om de WiiM Pro Plus thuis te bedienen, in de stijl van een Technics-tuner uit de jaren tachtig.
Draai aan de afstemknop om te wisselen tussen KINK, andere radiozenders en je Spotify-playlists.

- **Radio** speelt de WiiM zelf af, rechtstreeks van de zender. De telefoon is alleen de afstandsbediening.
- **Spotify** gaat via Spotify Connect: Spotify stuurt de muziek naar de WiiM in volle kwaliteit.
- **Het hartje** zet het nummer dat je op de radio hoort in de Spotify-playlist *Gehoord op de radio*.
- Werkt alleen thuis op de wifi (de WiiM is alleen in het thuisnetwerk bereikbaar).

## Installeren op de Pixel

1. Open op je telefoon de [laatste versie](https://github.com/gbbitter/wiim-hub/releases/tag/laatste) en download `Draaiknop.apk`.
2. Open het bestand. Android vraagt eenmalig of Chrome apps mag installeren: sta dat toe.
3. Een nieuwe versie installeer je op dezelfde manier; je instellingen blijven bewaard.

Elke push naar `main` bouwt automatisch een nieuwe APK via GitHub Actions.

## Spotify koppelen (eenmalig)

1. Ga naar [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) en log in.
2. Kies **Create app**. Vul een naam in (bijv. *Draaiknop*) en een korte omschrijving.
3. Redirect URI: `nl.gijsbitter.wiimhub://callback`
4. Vink **Web API** aan en sla op.
5. Kopieer de **Client ID** en plak die in de app bij *Instellingen → Spotify*. Tik op *Inloggen bij Spotify*.

Spotify eist een Premium-account voor eigen apps. Wil iemand anders in huis ook inloggen, voeg diegene dan toe bij
*User Management* in het Spotify-dashboard.

Ziet Spotify je WiiM niet? Kies hem één keer als speaker in de gewone Spotify-app; daarna onthoudt Draaiknop hem.

## Ontwikkelen

```bash
npm install
npm run dev            # web-versie op de laptop; ?demo in de adresbalk toont voorbeelddata
npm run android:sync   # bouwen en naar het Android-project kopiëren
```

De WiiM gebruikt een eigen https-certificaat. Daarom lopen verzoeken naar de WiiM via een kleine native plugin
(`android/app/src/main/java/nl/gijsbitter/wiimhub/WiimHttpPlugin.java`). Die accepteert dat certificaat alleen
voor adressen in het thuisnetwerk.

`android/app/draaiknop-debug.keystore` is een debug-sleutel voor eigen gebruik, zodat updates over de vorige versie
heen installeren. Niet gebruiken voor publicatie in de Play Store.
