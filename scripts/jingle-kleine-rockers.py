# Jingle 'BitterFM, ook voor de kleine rockers' (28 nov): eigen opname (beste van 3 takes, ontruist) op punkrock van Gijs (jonasblakewood, Pixabay).
import subprocess,sys
V,G,O=sys.argv[1],sys.argv[2],sys.argv[3]
v0,v1=0.22,3.58; vl=v1-v0
VOICE=(f"atrim={v0}:{v1},asetpts=PTS-STARTPTS,aresample=44100,highpass=f=90,afftdn=nf=-35:nr=18,"
 "agate=threshold=0.01:ratio=2:attack=5:release=150,equalizer=f=170:t=q:w=1:g=2,equalizer=f=400:t=q:w=1.5:g=-3,"
 "acompressor=threshold=-26dB:ratio=6:attack=3:release=70:makeup=10,lowpass=f=10000,"
 "aecho=0.8:0.5:40:0.12,alimiter=limit=0.9,aformat=channel_layouts=stereo,afade=t=in:d=0.03,afade=t=out:st=%.2f:d=0.08"%(vl-0.08))
i0,i1=0.45,2.95; e0,e1=15.8,19.4
il=i1-i0; vs=il-0.15; es=vs+vl+0.05; tot=es+(e1-e0); bl=vl+0.4
f=(f"[0:a]{VOICE},volume=2.2,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=8[v];"
   f"[1:a]aresample=44100,aformat=channel_layouts=stereo,asplit=3[g1][g2][g3];"
   f"[g1]atrim={i0}:{i1},asetpts=PTS-STARTPTS,afade=t=out:st={il-0.12}:d=0.12[in];"
   f"[g2]atrim={i1}:{i1+bl},asetpts=PTS-STARTPTS,lowpass=f=2200,volume=-19dB,afade=t=in:d=0.3,afade=t=out:st={vl}:d=0.4,adelay={int(il*1000)}|{int(il*1000)}[bed];"
   f"[g3]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=1dB,adelay={int(es*1000)}|{int(es*1000)}[end];"
   f"[in][bed][v][end]amix=inputs=4:duration=longest:normalize=0,atrim=0:{tot:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
subprocess.run(['ffmpeg','-y','-loglevel','error','-i',V,'-i',G,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',O],check=True)
