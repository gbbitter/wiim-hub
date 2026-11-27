# gijs2 (27 nov): nieuwe opname Gijs "BitterFM. Nieuwe muziek. Geen reclame, geen gezeur." Stem: zie VOICE-keten in commit; gitaar A (jinzosounds) met zacht vast bed.
import subprocess,sys
H='/mnt/user-data/uploads/hearth/'
A=H+'ac110ef1-2ca1-42eb-b939-8a8dc39d4336/ac110ef1-2ca1-42eb-b939-8a8dc39d4336.mp3'
B=H+'169b6b16-2719-4123-aca1-0e2a9b918495/169b6b16-2719-4123-aca1-0e2a9b918495.mp3'
vl=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0','vox.wav']))
def mk(name,g,i0,i1,bed0,e0,e1,gain):
    il=i1-i0; vs=il-0.3; es=vs+vl+0.02; tot=es+(e1-e0)
    f=(f"[0:a]volume=1.4,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=8[v];"
       f"[1:a]aresample=44100,aformat=channel_layouts=stereo,volume={gain}dB,asplit=3[g1][g2][g3];"
       f"[g1]atrim={i0}:{i1+0.3},asetpts=PTS-STARTPTS,afade=t=out:st={il-0.3}:d=0.6[in];"
       # zacht, vast bed onder de stem (geen pompen): gitaar laag en dof
       f"[g2]atrim={bed0}:{bed0+vl+0.4},asetpts=PTS-STARTPTS,lowpass=f=2500,volume=-17dB,afade=t=in:d=0.3,afade=t=out:st={vl}:d=0.4,adelay={int((il)*1000)}|{int((il)*1000)}[bed];"
       f"[g3]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=4dB,adelay={int(es*1000)}|{int(es*1000)}[end];"
       f"[in][bed][v][end]amix=inputs=4:duration=longest:normalize=0,atrim=0:{tot:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i','vox.wav','-i',g,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',name],check=True)
mk('versie-a.mp3',A,0.2,2.1,2.1,5.45,7.7,0)

