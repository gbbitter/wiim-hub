import numpy as np, wave
from numpy.fft import rfft, irfft
SR=44100
rng=np.random.default_rng(3)
def ks(f,dur,damp=0.4995,mute=False):
    n=int(SR*dur); N=int(round(SR/f))
    buf=rng.uniform(-1,1,N)
    # plectrum: wat helderder begin
    out=np.empty(n); 
    d=0.47 if mute else damp
    for i in range(n):
        j=i%N; out[i]=buf[j]; buf[j]=d*(buf[j]+buf[(j+1)%N])
    return out
def chord(freqs,dur,mute=False,spread=0.006):
    n=int(SR*(dur+0.05)); x=np.zeros(n)
    for k,f in enumerate(freqs):
        s=ks(f*(1+rng.normal(0,0.0015)),dur,mute=mute); i=int(k*spread*SR); x[i:i+len(s)]+=s[:n-i]
    return x
def biquad_peak(x,f,g,q):
    # via FFT-gewicht (eenvoudig, offline)
    X=rfft(x); fr=np.fft.rfftfreq(len(x),1/SR)
    w=1+(10**(g/20)-1)/(1+((fr-f)/(f/q))**2)
    return irfft(X*w,len(x))
def filt(x,hp=None,lp=None):
    X=rfft(x); fr=np.fft.rfftfreq(len(x),1/SR); w=np.ones_like(fr)
    if hp: w*=1/np.sqrt(1+(hp/np.maximum(fr,1))**4)
    if lp: w*=1/np.sqrt(1+(fr/lp)**8)
    return irfft(X*w,len(x))
def amp(x,gain=40):
    x=filt(x,hp=300)          # tubescreamer: laag eruit voor de vervorming
    x=biquad_peak(x,900,6,1)
    y=np.tanh(gain*x+0.2)-np.tanh(0.2)   # asymmetrisch clippen
    y=np.tanh(3*y)
    # 4x12-kast: 80 Hz - 5 kHz, bult rond 120 Hz en 2,5 kHz, gat bij 500 Hz
    y=filt(y,hp=80,lp=4800)
    y=biquad_peak(y,120,5,1.2); y=biquad_peak(y,500,-5,1.5); y=biquad_peak(y,2500,4,1.5)
    return y
E5=[82.41,123.47,164.81]; A5=[110.0,164.81,220.0]; D5=[73.42,110.0,146.83]
def place(b,x,at):
    i=int(at*SR); e=i+len(x)
    if e>len(b): b=np.pad(b,(0,e-len(b)))
    b[i:e]+=x; return b
def take(seed):
    global rng; rng=np.random.default_rng(seed)
    t=np.zeros(1)
    # chug chug chug (palm mute) en dan open akkoord dat uitklinkt
    for k in range(3): t=place(t,chord(E5,0.14,mute=True)*0.8,k*0.16)
    t=place(t,chord(E5,4.5),0.48)
    return amp(t)
def ending(seed):
    global rng; rng=np.random.default_rng(seed)
    t=np.zeros(1)
    t=place(t,chord(D5,0.16,mute=True)*0.8,0); t=place(t,chord(D5,0.16,mute=True)*0.8,0.15)
    t=place(t,chord(E5,3.0),0.30)
    return amp(t)
def drums(times_k,times_s,crash,length):
    b=np.zeros(int(SR*length))
    t=np.arange(int(SR*0.35))/SR
    kick=np.sin(2*np.pi*(50+110*np.exp(-t*35))*t)*np.exp(-t*9)
    sn=(np.sin(2*np.pi*190*t)*np.exp(-t*25)*0.5+filt(rng.standard_normal(len(t)),hp=1500)*np.exp(-t*14)*0.5)
    tc=np.arange(int(SR*2.5))/SR
    cr=filt(rng.standard_normal(len(tc)),hp=4000)*np.exp(-tc*1.6)*0.35
    for a in times_k: b=place(b,kick,a)
    for a in times_s: b=place(b,sn,a)
    for a in crash: b=place(b,cr,a)
    return b
def norm(x,p=0.9): return x/np.max(np.abs(x))*p
def wavst(p,L,R):
    n=max(len(L),len(R)); L=np.pad(L,(0,n-len(L))); R=np.pad(R,(0,n-len(R)))
    m=max(np.max(np.abs(L)),np.max(np.abs(R)))
    d=(np.stack([L,R],1)/m*0.9*32767).astype('<i2')
    w=wave.open(p,'wb');w.setnchannels(2);w.setsampwidth(2);w.setframerate(SR);w.writeframes(d.tobytes());w.close()
# dubbel ingespeeld: links en rechts een eigen take (zo klinkt een rockgitaar breed)
iL,iR=norm(take(1)),norm(take(2))
eL,eR=norm(ending(5)),norm(ending(6))
fade=lambda x,r: x*np.exp(-np.arange(len(x))/SR*r)
wavst('r_intro.wav',fade(iL,0.5),fade(iR,0.5))
wavst('r_end.wav',fade(eL,1.2),fade(eR,1.2))
d1=drums([0,0.16,0.32,0.48],[0.48],[0.48],5); wavst('r_dr1.wav',d1,d1)
d2=drums([0,0.15,0.30],[0.30],[0.30],3.5); wavst('r_dr2.wav',d2,d2)
