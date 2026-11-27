import subprocess, json
H='/mnt/user-data/uploads/hearth/'
VOX={'gijs1':(H+'c0702610-29b0-4c9a-9366-db04173f1e02/c0702610-29b0-4c9a-9366-db04173f1e02.opus',4.30,11.20),
     'gijs2':(H+'868cdcae-82ff-473e-9292-d4870b9f73cc/868cdcae-82ff-473e-9292-d4870b9f73cc.opus',0.62,4.95),
     'gijs3':(H+'f8a7670f-a1e7-46d4-bf6b-9cc1fd4bd667/f8a7670f-a1e7-46d4-bf6b-9cc1fd4bd667.opus',0.42,3.85)}
A=H+'ac110ef1-2ca1-42eb-b939-8a8dc39d4336/ac110ef1-2ca1-42eb-b939-8a8dc39d4336.mp3'
B=H+'169b6b16-2719-4123-aca1-0e2a9b918495/169b6b16-2719-4123-aca1-0e2a9b918495.mp3'
C=H+'11a7a311-0702-422c-8717-952695b09ee9/11a7a311-0702-422c-8717-952695b09ee9.mp3'
# (gitaar, intro start-eind, slot start-eind, gain dB) ; stem begint net voor het einde van de intro
PLAN={'gijs1':(A,(0.2,2.1),(5.45,7.7),0),'gijs2':(B,(0.0,1.25),(1.5,5.35),4),'gijs3':(C,(0.0,1.55),(1.95,3.96),4)}
VOICE=("highpass=f=100,afftdn=nf=-28,agate=threshold=0.015:ratio=3:attack=5:release=120,"
 "equalizer=f=160:t=q:w=1:g=0,equalizer=f=400:t=q:w=1.5:g=-4,equalizer=f=2800:t=q:w=1:g=5,treble=g=5:f=6000,"
 "acompressor=threshold=-30dB:ratio=10:attack=2:release=50:makeup=14,asplit[d][w];"
 "[w]volume=3,asoftclip=type=tanh,volume=0.3,lowpass=f=6000[sat];[d][sat]amix=inputs=2:normalize=0,alimiter=limit=0.9,aformat=channel_layouts=stereo")
out={}
for k,(g,(i0,i1),(e0,e1),gain) in PLAN.items():
    src,a,b=VOX[k]; vl=b-a; il=i1-i0
    vstart=il-0.15; estart=vstart+vl+0.05; total=estart+(e1-e0)
    f=(f"[0:a]atrim={a}:{b},asetpts=PTS-STARTPTS,aresample=44100,asetrate=44100*1.12246,aresample=44100,atempo=0.8909,{VOICE},volume=1.5,adelay={int(vstart*1000)}|{int(vstart*1000)},apad=pad_dur=6[v];"
       f"[1:a]aresample=44100,aformat=channel_layouts=stereo,volume={gain}dB,asplit[g1][g2];"
       f"[g1]atrim={i0}:{i1},asetpts=PTS-STARTPTS,volume=2dB,afade=t=out:st={il-0.12}:d=0.12[in];"
       f"[g2]atrim={e0}:{e1},asetpts=PTS-STARTPTS,volume=4dB,adelay={int(estart*1000)}|{int(estart*1000)}[end];"
       f"[in][v][end]amix=inputs=3:duration=longest:normalize=0,atrim=0:{total:.2f},alimiter=limit=0.89:level=false,loudnorm=I=-8.5:TP=-1:LRA=9[a]")
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',src,'-i',g,'-filter_complex',f,'-map','[a]','-ar','44100','-b:a','192k',f'out/{k}.mp3'],check=True)
    out[k]=round(float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',f'out/{k}.mp3']))*1000)
print(json.dumps(out))
