# Jingle bitterfm1 (2 dec): eigen opname "Dit is BitterFM!" op rockgitaar A van roger1. Gebruik: python3 jingle-dit-is-bitterfm.py stem.m4a public/jingles
import subprocess,sys
H='/mnt/project-files/uploads/hearth/'
A=H+'ac110ef1-2ca1-42eb-b939-8a8dc39d4336';B=H+'169b6b16-2719-4123-aca1-0e2a9b918495';C=H+'11a7a311-0702-422c-8717-952695b09ee9'
V=sys.argv[1]; O=sys.argv[2]
vl=1.65
VOICE="atrim=0.30:1.95,asetpts=PTS-STARTPTS,aresample=44100,highpass=f=90,afftdn=nf=-35:nr=15,equalizer=f=170:t=q:w=1:g=2,equalizer=f=3000:t=q:w=1:g=2,acompressor=threshold=-24dB:ratio=4:attack=5:release=80:makeup=6,aformat=channel_layouts=stereo,afade=t=in:d=0.02,afade=t=out:st=1.57:d=0.08"
PLAN={'bitterfm1':(A,(0.2,2.1),(5.45,7.7),0,True)}
for k,(g,(i0,i1),(e0,e1),gain,bed) in PLAN.items():
    il=i1-i0; vs=il-0.15; es=vs+vl+0.05; tot=es+(e1-e0)
    f=(f"[0:a]{VOICE},volume=2.1,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=8[v];"
       f"[1:a]aresample=44100,aformat=channel_layouts=stereo,volume={gain}dB,asplit=3[g1][g2][g3];"
       f"[g1]atrim={i0}:{i1},asetpts=PTS-STARTPTS,volume=2dB,afade=t=out:st={il-0.12}:d=0.12[in];"
       f"[g2]atrim={i1}:{i1+vl+0.4},asetpts=PTS-STARTPTS,lowpass=f=2500,volume={-17 if bed else -90}dB,afade=t=in:d=0.3,afade=t=out:st={vl}:d=0.4,adelay={int(il*1000)}|{int(il*1000)}[bed];"
       f"[g3]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=4dB,adelay={int(es*1000)}|{int(es*1000)}[end];"
       f"[in][bed][v][end]amix=inputs=4:duration=longest:normalize=0,atrim=0:{tot:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',V,'-i',g,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',f'{O}/{k}.mp3'],check=True)
