# Roger-jingles (ElevenLabs-stem, 28 nov): stem + eigen rockgitaar per jingle (intro, zacht bed onder de stem, hard slot).
import subprocess,sys,json
H='/mnt/project-files/uploads/hearth/'
A=H+'ac110ef1-2ca1-42eb-b939-8a8dc39d4336';B=H+'169b6b16-2719-4123-aca1-0e2a9b918495';C=H+'11a7a311-0702-422c-8717-952695b09ee9'
U,O=sys.argv[1],sys.argv[2]
# naam: (stem, stemlengte, gitaar, intro, bed-lus, slot, gain dB)
PLAN={'roger1':(U+'/9d921170-elevenlabs-roger.mp3',3.55,A,(0.2,2.1),(2.1,6.0),(5.45,7.7),0),
      'roger2':(U+'/67b9e122-ElevenLabs_2026-11-28T08_22_08_Roger_-_Laid-Back_Casual_Resonant_pre_s50_sim75_v4.mp3',4.12,B,(0.0,1.25),(1.5,5.35),(1.5,5.35),4),
      'roger3':(U+'/722324f9-ElevenLabs_2026-11-28T08_27_27_Roger_-_Laid-Back_Casual_Resonant_pre_s50_sim75_v4.mp3',4.15,C,(0.0,1.55),(1.95,3.96),(1.95,3.96),4)}
out={}
for k,(v,vl,g,(i0,i1),(b0,b1),(e0,e1),gain) in PLAN.items():
    VOICE=f"atrim=0:{vl},asetpts=PTS-STARTPTS,aresample=44100,highpass=f=90,equalizer=f=170:t=q:w=1:g=2,equalizer=f=3000:t=q:w=1:g=2,acompressor=threshold=-24dB:ratio=4:attack=5:release=80:makeup=6,aformat=channel_layouts=stereo,afade=t=out:st={vl-0.08}:d=0.08"
    il=i1-i0; vs=il-0.15; es=vs+vl+0.05; tot=es+(e1-e0); bl=vl+0.4
    f=(f"[0:a]{VOICE},volume=2.1,adelay={int(vs*1000)}|{int(vs*1000)},apad=pad_dur=8[v];"
       f"[1:a]aresample=44100,aformat=channel_layouts=stereo,volume={gain}dB,asplit=3[g1][g2][g3];"
       f"[g1]atrim={i0}:{i1},asetpts=PTS-STARTPTS,volume=2dB,afade=t=out:st={il-0.12}:d=0.12[in];"
       f"[g2]atrim={b0}:{b1},asetpts=PTS-STARTPTS,aloop=loop=3:size={int((b1-b0)*44100)},atrim=0:{bl},lowpass=f=2500,volume=-17dB,afade=t=in:d=0.3,afade=t=out:st={vl}:d=0.4,adelay={int(il*1000)}|{int(il*1000)}[bed];"
       f"[g3]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=4dB,adelay={int(es*1000)}|{int(es*1000)}[end];"
       f"[in][bed][v][end]amix=inputs=4:duration=longest:normalize=0,atrim=0:{tot:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',v,'-i',g,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',f'{O}/{k}.mp3'],check=True)
    out[k]=round(float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',f'{O}/{k}.mp3']))*1000)
print(json.dumps(out))
