import numpy as np, subprocess, json, wave
import rocklib as R
from rocklib import chord, amp, place, filt, norm, wavst, SR
E5=[82.41,123.47,164.81]; A5=[110.0,164.81,220.0]; D5=[73.42,110.0,146.83]
G5=[98.0,146.83,196.0]; B5=[123.47,185.0,246.94]; F5=[87.31,130.81,174.61]; C5=[130.81,196.0,261.63]
# Elke riff: (tijd, akkoord, duur, gedempt). Laatste noot klinkt uit onder de stem.
RIFFS={
 'gijs1':([(0,E5,.14,1),(.16,E5,.14,1),(.32,E5,.14,1),(.48,E5,3.5,0)], [(0,D5,.16,1),(.15,D5,.16,1),(.30,E5,2.6,0)]),
 'gijs2':([(0,A5,.22,0),(.25,A5,.1,1),(.375,G5,.22,0),(.62,D5,3.2,0)], [(0,G5,.2,0),(.22,A5,2.6,0)]),
 'gijs3':([(0,E5,.09,1),(.12,E5,.09,1),(.18,E5,.09,1),(.36,E5,.09,1),(.48,E5,.09,1),(.54,E5,.09,1),(.72,B5,3.2,0)], [(0,E5,.09,1),(.1,E5,.09,1),(.2,G5,.12,0),(.32,A5,.12,0),(.44,B5,2.6,0)]),
 'gijs4':([(0,D5,.12,0),(.14,D5,.12,0),(.28,F5,.12,0),(.42,G5,.12,0),(.56,C5,3.2,0)], [(0,G5,.12,0),(.14,F5,.12,0),(.28,D5,2.6,0)]),
}
SRC={
 'gijs1':('/mnt/user-data/uploads/hearth/c0702610-29b0-4c9a-9366-db04173f1e02/c0702610-29b0-4c9a-9366-db04173f1e02.opus',4.30,11.20),
 'gijs2':('/mnt/user-data/uploads/hearth/868cdcae-82ff-473e-9292-d4870b9f73cc/868cdcae-82ff-473e-9292-d4870b9f73cc.opus',0.62,4.95),
 'gijs3':('/mnt/user-data/uploads/hearth/f8a7670f-a1e7-46d4-bf6b-9cc1fd4bd667/f8a7670f-a1e7-46d4-bf6b-9cc1fd4bd667.opus',0.42,3.85),
 'gijs4':('/mnt/user-data/uploads/hearth/226aa885-a5e1-4f12-bbd0-428d4bf59caa/226aa885-a5e1-4f12-bbd0-428d4bf59caa.opus',0.58,12.20),
}
def riff(pat,seed):
    R.rng=np.random.default_rng(seed); t=np.zeros(1)
    for at,ch,d,m in pat: t=place(t,chord(ch,d,mute=bool(m))*(0.8 if m else 1),at)
    return amp(t)
def drums(pat,length):
    hits=[a for a,_,_,m in pat]; last=pat[-1][0]
    b=np.zeros(int(SR*length)); t=np.arange(int(SR*0.35))/SR
    kick=np.sin(2*np.pi*(50+110*np.exp(-t*35))*t)*np.exp(-t*9)
    sn=np.sin(2*np.pi*190*t)*np.exp(-t*25)*0.5+filt(R.rng.standard_normal(len(t)),hp=1500)*np.exp(-t*14)*0.5
    tc=np.arange(int(SR*2.5))/SR; cr=filt(R.rng.standard_normal(len(tc)),hp=4000)*np.exp(-tc*1.6)*0.35
    for a in hits: b=place(b,kick,a)
    b=place(b,sn,last); b=place(b,cr,last); return b
fade=lambda x,r: x*np.exp(-np.arange(len(x))/SR*r)
out={}
for k,(intro,end) in RIFFS.items():
    s=hash(k)%1000
    wavst(f'{k}_i.wav',fade(norm(riff(intro,s)),0.8),fade(norm(riff(intro,s+1)),0.8))
    wavst(f'{k}_e.wav',fade(norm(riff(end,s+2)),1.3),fade(norm(riff(end,s+3)),1.3))
    d=drums(intro,5); wavst(f'{k}_di.wav',d,d); d=drums(end,3.5); wavst(f'{k}_de.wav',d,d)
    src,a,b=SRC[k]; vl=b-a
    vstart=intro[-1][0]+0.45; estart=vstart+vl+0.05
    total=estart+end[-1][0]+2.0
    flt=(f"[0:a]atrim={a}:{b},asetpts=PTS-STARTPTS,aresample=44100,highpass=f=100,afftdn=nf=-28,"
     "agate=threshold=0.015:ratio=3:attack=5:release=120,"
     "equalizer=f=160:t=q:w=1:g=3,equalizer=f=400:t=q:w=1.5:g=-4,equalizer=f=2800:t=q:w=1:g=5,equalizer=f=7000:t=q:w=1:g=2,"
     "acompressor=threshold=-30dB:ratio=10:attack=2:release=50:makeup=14,asplit[d][w];"
     "[w]volume=3,asoftclip=type=tanh,volume=0.3,lowpass=f=6000[sat];[d][sat]amix=inputs=2:normalize=0,alimiter=limit=0.9,aformat=channel_layouts=stereo,asplit[vsc][vv];"
     f"[vv]adelay={int(vstart*1000)}|{int(vstart*1000)},apad=pad_dur=4[v];[vsc]adelay={int(vstart*1000)}|{int(vstart*1000)},apad=pad_dur=4[sc];"
     "[1:a]volume=1.15,apad=pad_dur=15[g];[g][sc]sidechaincompress=threshold=0.04:ratio=5:attack=8:release=250[gd];"
     "[2:a]volume=0.9[dr1];"
     f"[3:a]adelay={int(estart*1000)}|{int(estart*1000)},volume=1.1[e];[4:a]adelay={int(estart*1000)}|{int(estart*1000)},volume=0.9[dr2];"
     f"[gd][dr1][v][e][dr2]amix=inputs=5:duration=longest:normalize=0,atrim=0:{total:.2f},afade=t=out:st={total-0.7:.2f}:d=0.7,loudnorm=I=-14:TP=-1.5[a]")
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',src,'-i',f'{k}_i.wav','-i',f'{k}_di.wav','-i',f'{k}_e.wav','-i',f'{k}_de.wav','-filter_complex',flt,'-map','[a]','-ar','44100','-b:a','192k',f'out/{k}.mp3'],check=True)
    out[k]=round(float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',f'out/{k}.mp3']))*1000)
print(json.dumps(out))
