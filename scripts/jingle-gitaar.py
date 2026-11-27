import numpy as np, wave, subprocess, sys
SR=44100
rng=np.random.default_rng(7)
def ks(f,dur,bright=0.5):
    n=int(SR*dur); N=int(SR/f)
    buf=rng.uniform(-1,1,N)
    out=np.zeros(n)
    for i in range(n):
        out[i]=buf[i%N]
        j=i%N; buf[j]=0.996*(bright*buf[j]+(1-bright)*buf[(j-1)%N]) if False else 0.4985*(buf[j]+buf[(j+1)%N])
    return out
def strum(freqs,dur,gap=0.012,amp=1.0):
    n=int(SR*(dur+gap*len(freqs))); x=np.zeros(n)
    for k,f in enumerate(freqs):
        s=ks(f,dur); i=int(k*gap*SR); x[i:i+len(s)]+=s
    x=np.tanh(x*6)   # overdrive
    # kastje: laagdoorlaat-ish
    x=np.convolve(x,np.ones(9)/9,mode='same')
    return x*amp
E5=[82.41,123.47,164.81,207.65,246.94]  # E-akkoord (open, dikker)
A5=[110.0,164.81,220.0,277.18,329.63]
def wav(p,x):
    x=x/np.max(np.abs(x))*0.9
    w=wave.open(p,'wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(SR);w.writeframes((x*32767).astype('<i2').tobytes());w.close()
hit1=strum(E5,4.0)            # aanslag + uitklinken onder de stem
hit2=strum(A5,0.18,0.008)    # kort stootje
hit3=strum(E5,2.5,0.006)     # slotakkoord
def env(x,rate): t=np.arange(len(x))/SR; return x*np.exp(-t*rate)
wav('g_hit1.wav',env(hit1,0.9)); wav('g_hit2.wav',hit2); wav('g_hit3.wav',env(hit3,1.6))
