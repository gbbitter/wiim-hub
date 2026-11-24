#!/bin/bash
# WiiM-meting (30 min): leest alleen, verandert niets aan de WiiM.
D=~/Desktop/wiimtest; mkdir -p "$D"; cd "$D" || exit 1; rm -f pinguin.txt wiim.txt ping-*.txt
echo "Meting loopt 30 minuten. Laat dit venster open."
ping -c 1800 -i 1 192.168.2.132 > ping-wiim.txt 2>&1 &
ping -c 1800 -i 1 1.1.1.1 > ping-internet.txt 2>&1 &
( end=$((SECONDS+1800)); while [ $SECONDS -lt $end ]; do
    s=$(date +%T)
    r=$(curl -s -o /dev/null --speed-limit 8000 --speed-time 4 --max-time $((end-SECONDS)) -w '%{http_code} %{size_download}B %{time_total}s' 'http://streams.pinguinradio.com/PinguinRadio320.mp3?ngsw-bypass')
    echo "start $s, stop $(date +%T): $r" >> pinguin.txt
  done ) &
for i in $(seq 1 900); do
  echo "$(date +%T) $(curl -sk --max-time 3 'https://192.168.2.132/httpapi.asp?command=getPlayerStatus' | grep -o '"status":"[a-z]*"\|"mode":"[0-9-]*"\|"curpos":"[0-9]*"\|"vendor":"[^"]*"' | tr '\n' ' ')" >> wiim.txt
  sleep 2
done
wait
echo "===== KLAAR: stuur alles hieronder naar Claude ====="
echo "--- Pinguin-verbinding (meer dan 1 regel = verbinding viel weg) ---"; cat pinguin.txt
echo "--- Ping WiiM ---"; tail -3 ping-wiim.txt
echo "--- Ping internet ---"; tail -3 ping-internet.txt
echo "--- WiiM (curpos per 2 s, eerste en laatste regels) ---"; head -3 wiim.txt; tail -3 wiim.txt
echo "--- WiiM: momenten waarop de teller niet goed oploopt ---"
awk '{for(i=1;i<=NF;i++) if($i ~ /curpos/){gsub(/[^0-9]/,"",$i); c=$i}; split($1,t,":"); s=t[1]*3600+t[2]*60+t[3]; if(pc!=""){dc=(c-pc)/1000; ds=s-ps; if(dc<ds-0.8 || dc<0) print $1, "klok +" ds "s, WiiM +" dc "s"}; pc=c; ps=s}' wiim.txt | head -40
