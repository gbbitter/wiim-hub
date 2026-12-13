# Jingle rocknroll1 (13 dec): eigen opname Gijs (13 dec 19:20, stem 0.25-4.55 s) op de rock'n'roll-tune, muziek zakt weg onder de stem. Gebruik: python3 jingle-rocknroll.py stem.m4a uitmap 0.25 4.55 (maakt drie varianten; rocknroll-variant + 0,3 s stilte vooraan = rocknroll1)
import subprocess,sys
V,O=sys.argv[1],sys.argv[2]; v0,v1=float(sys.argv[3]),float(sys.argv[4]); S=sys.argv[5] if len(sys.argv)>5 else ""
H='/mnt/project-files/uploads/hearth/'; J='/mnt/project-files/bitterfm-jingles/'
vl=v1-v0
VOICE=(f"atrim={v0}:{v1},asetpts=PTS-STARTPTS,aresample=44100,highpass=f=90,afftdn=nf=-35:nr=15,"
 "equalizer=f=170:t=q:w=1:g=2,equalizer=f=3000:t=q:w=1:g=2,acompressor=threshold=-24dB:ratio=4:attack=5:release=80:makeup=6,"
 f"alimiter=limit=0.9,aformat=channel_layouts=stereo,afade=t=in:d=0.03,afade=t=out:st={vl-0.08:.2f}:d=0.08")
def run(f,ins,out):
    a=[]; [a.extend(['-i',x]) for x in ins]
    subprocess.run(['ffmpeg','-y','-loglevel','error',*a,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',out],check=True)
# A: Roger-gitaar intro, stem op zacht bed, gitaar-slot (zoals bitterfm1)
g=H+'ac110ef1-2ca1-42eb-b939-8a8dc39d4336'; i0,i1,e0,e1=0.2,2.1,5.45,7.7
il=i1-i0; vs=il-0.15; es=vs+vl+0.05; tot=es+(e1-e0)
run(f"[0:a]{VOICE},volume=2.1,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=8[v];"
 "[1:a]aresample=44100,aformat=channel_layouts=stereo,asplit=3[g1][g2][g3];"
 f"[g1]atrim={i0}:{i1},asetpts=PTS-STARTPTS,volume=2dB,afade=t=out:st={il-0.12}:d=0.12[in];"
 f"[g2]atrim={i1}:{i1+vl+0.4},asetpts=PTS-STARTPTS,lowpass=f=2500,volume=-17dB,afade=t=in:d=0.3,afade=t=out:st={vl}:d=0.4,adelay={int(il*1000)}|{int(il*1000)}[bed];"
 f"[g3]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=4dB,adelay={int(es*1000)}|{int(es*1000)}[end];"
 f"[in][bed][v][end]amix=inputs=4:duration=longest:normalize=0,atrim=0:{tot:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]",[V,g],O+f'/nieuw-roger{S}.mp3')
# B/C: muziek loopt door, stem erover met muziek weggedrukt (zoals nobs1, maar stem niet vervormd)
for naam,m,m0 in [('nieuw-rocknroll',J+'proef/bron-rocknroll.mp3',4.25),('nieuw-punk',J+'punk.mp3',0.0)]:
    vs=1.6; tot=vs+vl+2.0
    run(f"[0:a]{VOICE},volume=2.0,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=6,asplit=2[v][sc];"
     f"[1:a]atrim={m0},asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,volume=4dB[m0];"
     "[m0][sc]sidechaincompress=threshold=0.03:ratio=10:attack=10:release=350[m];"
     f"[m][v]amix=inputs=2:duration=first:normalize=0,atrim=0:{tot:.2f},afade=t=out:st={tot-0.8:.2f}:d=0.8,"
     "alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]",[V,m],O+f'/{naam}{S}.mp3')
