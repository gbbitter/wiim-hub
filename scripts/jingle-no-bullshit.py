# Gebruik: python3 jingle-no-bullshit.py stem.m4a <rocknroll.mp3 (project-files bitterfm-jingles/proef/bron-rocknroll.mp3)> public/jingles/nobs1.mp3
# Jingle 'BitterFM, no bullshit, great music' (opname Gijs 2 dec 18:13) op rock'n'roll-tune (myinstants 'rocknroll', gekozen door Gijs),
# stem licht vervormd (overdrive). Muziek vanaf 4.25 s (oppak naar volle band), stem na 1.6 s met muziek eronder weggedrukt.
import subprocess,sys
V,M,O=sys.argv[1:4]
v0,v1=0.85,4.90; vl=v1-v0; m0=4.25; vs=1.6; tot=vs+vl+2.0
VOICE=(f"atrim={v0}:{v1},asetpts=PTS-STARTPTS,aresample=44100,highpass=f=120,afftdn=nf=-35:nr=15,"
 "acompressor=threshold=-26dB:ratio=6:attack=3:release=70:makeup=8,volume=6dB,asoftclip=type=tanh:threshold=0.5,"
 "equalizer=f=1800:t=q:w=1:g=4,highpass=f=200,lowpass=f=6000,alimiter=limit=0.9,"
 f"aformat=channel_layouts=stereo,afade=t=in:d=0.02,afade=t=out:st={vl-0.08:.2f}:d=0.08")
f=(f"[0:a]{VOICE},volume=1.8,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=6,asplit=2[v][sc];"
   f"[1:a]atrim={m0},asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,volume=4dB[m0];"
   "[m0][sc]sidechaincompress=threshold=0.03:ratio=10:attack=10:release=350[m];"
   f"[m][v]amix=inputs=2:duration=first:normalize=0,atrim=0:{tot:.2f},afade=t=out:st={tot-0.8:.2f}:d=0.8,"
   "alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
subprocess.run(['ffmpeg','-y','-loglevel','error','-i',V,'-i',M,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',O],check=True)
