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
def place(b,x,at):
    i=int(at*SR); e=i+len(x)
    if e>len(b): b=np.pad(b,(0,e-len(b)))
    b[i:e]+=x; return b
def norm(x,p=0.9): return x/np.max(np.abs(x))*p
def wavst(p,L,R):
    n=max(len(L),len(R)); L=np.pad(L,(0,n-len(L))); R=np.pad(R,(0,n-len(R)))
    m=max(np.max(np.abs(L)),np.max(np.abs(R)))
    d=(np.stack([L,R],1)/m*0.9*32767).astype('<i2')
    w=wave.open(p,'wb');w.setnchannels(2);w.setsampwidth(2);w.setframerate(SR);w.writeframes(d.tobytes());w.close()
