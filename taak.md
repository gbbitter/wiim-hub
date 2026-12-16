# Dagelijkse taak: BitterFM ontdekt (Gijs, 6 dec 2026)

Doel: elke ochtend ~40 NIEUWE nummers kiezen die binnen Gijs' genres vallen en hem verrassen. De app (BitterFM-mix) leest
ontdek.json van deze branch en laat ze ~40% van de mix zijn ('Ontdekt door Claude'). Gijs 16 dec: hij wil niet elke dag
hetzelfde horen. Daarom is 'nummers' een LOPENDE POOL van de laatste 21 dagen (elk nummer heeft 'dag'); de app slaat wat
hij al hoorde over en draait niet-gehoorde (ook van eerdere dagen) eerst. Zuinig werken: max ~26 Spotify-zoekopdrachten.

1. Lees smaak.md, bekend.json en ontdek.json (veld 'eerder' = artiesten van eerdere dagen).
2. Optioneel 1 zoekopdracht: "mijn recent gespeelde nummers" (limit 20) voor verse zaadartiesten.
3. Kies 5 zaadartiesten (wissel elke dag; mix van 'sinds 2025' en wat recent gespeeld is). Per zaad 1 zoekopdracht
   precies zo: "artiesten vergelijkbaar met <naam>" (limit 15). ALTIJD maar 1 naam per zoekopdracht: met meerdere
   namen of woorden als 'nieuw'/'2026' maakt Spotify een AI-playlist aan in Gijs' account. Dat nooit.
4. Kies ~20 artiesten, ALLEMAAL nieuw: niet in bekend.json, niet in 'eerder' (alle dagen) en niet als 'a' in de pool.
   Gebruik je eigen kennis om te checken dat genre past (zie smaak.md: geen EDM/hiphop/Nederpop/metal/pop) en sla
   twijfelgevallen over. Wissel ook de zaadartiesten t.o.v. vorige dagen, zodat je in andere hoeken uitkomt.
5. Per artiest 1 zoekopdracht: "nieuwste nummers van <naam>" (limit 3). Neem 2 nummers (geen live/remaster/remix,
   alleen status PLAYABLE, creator-uri moet die artiest zijn, en uri nog niet in de pool).
6. Schrijf ontdek.json: {"datum": "<vandaag JJJJ-MM-DD>", "nummers": [...bestaande pool..., nieuwe nummers als
   {"u": "spotify:track:..", "t": titel, "a": artiest, "aid": artiest-id zonder 'spotify:artist:', "dag": "<vandaag>"}],
   "eerder": {<datum>: [artiesten]}}. NIET de pool vervangen: nieuwe nummers toevoegen, nummers met 'dag' ouder dan 21
   dagen eruit. 'eerder' bijwerken met vandaag, alles ouder dan 60 dagen eruit.
7. Commit en push alleen naar branch 'ontdek' (nooit main). Geen bericht nodig als het gelukt is.
