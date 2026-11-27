import numpy as np, subprocess, urllib.parse, urllib.request, os, wave, json, sys
SR=44100
def note(f, dur, amp=0.5):
    t=np.arange(int(SR*dur))/SR
    # power chord: grondtoon + kwint + octaaf, zaagtand, vervormd (gitaarachtig)
    x=sum(((t*f*m)%1*2-1) for m in (1,1.5,2,1.003,1.497))
    x=np.tanh(x*2.5)
    env=np.minimum(1,t/0.005)*np.exp(-t*3.2)
    # simpel laagdoorlaat
    y=np.convolve(x*env,np.ones(6)/6,mode='same')
    return y*amp
def drum(dur=0.25):
    t=np.arange(int(SR*dur))/SR
    k=np.sin(2*np.pi*(55+90*np.exp(-t*30))*t)*np.exp(-t*12)
    s=np.random.randn(len(t))*np.exp(-t*18)*0.35
    return (k+s)*0.6
def seq(parts):
    return np.concatenate(parts)
def place(base, x, at):
    i=int(at*SR); end=i+len(x)
    if end>len(base): base=np.pad(base,(0,end-len(base)))
    base[i:end]+=x; return base
E,A,B,D=82.41,110.0,123.47,146.83
intro=np.zeros(1)
for i,(f,at) in enumerate([(E,0),(E,0.18),(A,0.36),(B,0.54)]):
    intro=place(intro,note(f,0.5 if i<3 else 0.9),at)
    intro=place(intro,drum(),at)
outro=np.zeros(1)
outro=place(outro,note(D,0.25),0); outro=place(outro,drum(),0)
outro=place(outro,note(E,1.6,0.6),0.22); outro=place(outro,drum(0.4),0.22)
def wav(path,x):
    x=x/np.max(np.abs(x))*0.8
    w=wave.open(path,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((x*32767).astype('<i2').tobytes()); w.close()
wav('intro.wav',intro); wav('outro.wav',outro)

def tts(text,out):
    u='https://translate.google.com/translate_tts?ie=UTF-8&tl=nl&client=tw-ob&q='+urllib.parse.quote(text)
    subprocess.run(['curl','-s','-o',out,u],check=True)

def build(text,out):
    tts(text,'v.mp3')
    # stem iets lager en voller, met wat 'radio'-compressie; muziek eronder
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i','intro.wav','-i','v.mp3','-i','outro.wav','-filter_complex',
      '[1:a]aresample=44100,silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,asetrate=44100*0.94,aresample=44100,atempo=1.12,acompressor=threshold=0.1:ratio=6:makeup=4,highpass=f=90,aecho=0.8:0.5:40:0.15,adelay=1100|1100,apad=pad_dur=0.05[v];'
      '[0:a]volume=0.9[i];[2:a]volume=0.85[o];'
      '[i][v]amix=inputs=2:duration=longest:normalize=0[iv];'
      '[iv][o]concat=n=2:v=0:a=1,loudnorm=I=-14:TP=-1.5,aformat=channel_layouts=stereo[a]',
      '-map','[a]','-ar','44100','-b:a','192k',out],check=True)
    d=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',out]))
    return round(d*1000)

os.makedirs('out',exist_ok=True)
durs={}
idents=['Je luistert naar Bitter FM. Wij draaien door, ook als jij stopt!',
 'Bitter FM. Nieuwe muziek. Geen reclame, geen gezeur.',
 'Dit is Bitter FM. Niet slimmer dan jij. Wel slimmer dan Spotify.']
for i,t in enumerate(idents,1): durs[f'ident{i}']=build(t,f'out/ident{i}.mp3')
words=['twaalf','één','twee','drie','vier','vijf','zes','zeven','acht','negen','tien','elf']
for h in range(12):
    n=h if h else 12
    durs[f'uur{n}']=build(f'Bitter FM. Het is ongeveer {words[h]} uur.',f'out/uur{n}.mp3')
print(json.dumps(durs))
