# Dagelijkse taak: BitterFM ontdekt (Gijs, 6 dec 2026)

Doel: elke ochtend ~30 nummers kiezen die binnen Gijs' genres vallen en hem verrassen. De app (BitterFM-mix) leest
ontdek.json van deze branch en laat ze ~20% van de mix zijn ('Ontdekt door Claude'). Zuinig werken: max ~25 Spotify-zoekopdrachten.

1. Lees smaak.md, bekend.json en ontdek.json (veld 'eerder' = artiesten van eerdere dagen).
2. Optioneel 1 zoekopdracht: "mijn recent gespeelde nummers" (limit 20) voor verse zaadartiesten.
3. Kies 5 zaadartiesten (wissel elke dag; mix van 'sinds 2025' en wat recent gespeeld is). Per zaad 1 zoekopdracht
   precies zo: "artiesten vergelijkbaar met <naam>" (limit 15). ALTIJD maar 1 naam per zoekopdracht: met meerdere
   namen of woorden als 'nieuw'/'2026' maakt Spotify een AI-playlist aan in Gijs' account. Dat nooit.
4. Kies ~15 artiesten: minstens 10 die NIET in bekend.json staan en niet in 'eerder' van de laatste 14 dagen, plus max
   5 bekende artiesten (alleen als ze in 2025/2026 nieuw werk hebben). Gebruik je eigen kennis om te checken dat
   genre past (zie smaak.md: geen EDM/hiphop/Nederpop/metal/pop) en sla twijfelgevallen over.
5. Per artiest 1 zoekopdracht: "nieuwste nummers van <naam>" (limit 3). Neem 2 nummers (geen live/remaster/remix,
   alleen status PLAYABLE, creator-uri moet die artiest zijn).
6. Schrijf ontdek.json: {"datum": "<vandaag JJJJ-MM-DD>", "nummers": [{"u": "spotify:track:..", "t": titel,
   "a": artiest, "aid": artiest-id zonder 'spotify:artist:'}], "eerder": {<datum>: [artiesten]}} — 'eerder' bijwerken
   met vandaag, alles ouder dan 30 dagen eruit.
7. Commit en push alleen naar branch 'ontdek' (nooit main). Geen bericht nodig als het gelukt is.
