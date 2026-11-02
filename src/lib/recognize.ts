import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * 'Wat speelt er?': 8 seconden luisteren via de microfoon en het nummer laten
 * herkennen door AudD (https://audd.io). Werkt in de Android-app en op iPhone.
 */

/** Native (vanaf NATIVE_API 6): belmodus na het luisteren weer uitzetten. Oudere APK: geen probleem. */
const PhoneAudio = registerPlugin<{ resetAudio(): Promise<void> }>('PhonePlayer');
const resetAudio = () => {
  if (Capacitor.isNativePlatform()) setTimeout(() => PhoneAudio.resetAudio().catch(() => undefined), 300);
};

export interface Recognized {
  title: string;
  artist: string;
  album?: string;
  spotifyUri?: string;
  image?: string;
}

/**
 * Met een bluetooth-carkit (bijv. Ford Sync) kiest Android standaard de microfoon van de auto.
 * Dat gaat via het belprofiel (HFP): de auto denkt dat je belt en de muziek valt weg.
 * Daarom expliciet de ingebouwde microfoon van de telefoon kiezen als die herkenbaar is.
 */
async function builtInMic(): Promise<MediaTrackConstraints> {
  try {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.label);
    if (!mics.some((d) => /bluetooth|headset/i.test(d.label))) return {};
    const own = mics.find((d) => /speaker|built-?in|ingebouwd|phone|microphone/i.test(d.label) && !/bluetooth|headset/i.test(d.label));
    return own ? { deviceId: { exact: own.deviceId } } : {};
  } catch {
    return {};
  }
}

export async function listenAndRecognize(token: string, seconds = 8, onTick?: (left: number) => void): Promise<Recognized | null> {
  if (!token) throw new Error('Vul eerst je AudD-token in bij Instellingen.');
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microfoon is hier niet beschikbaar.');

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(await builtInMic()) } });
  } catch {
    throw new Error('Geen toegang tot de microfoon. Sta die toe in de instellingen van je telefoon.');
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onerror = () => reject(new Error('Opnemen mislukt.'));
    rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' }));
    rec.start();
    let left = seconds;
    onTick?.(left);
    const t = setInterval(() => {
      left -= 1;
      onTick?.(left);
      if (left <= 0) {
        clearInterval(t);
        rec.stop();
      }
    }, 1000);
  }).finally(() => {
    stream.getTracks().forEach((t) => t.stop());
    resetAudio();
  });

  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  const form = new FormData();
  form.append('api_token', token);
  form.append('file', blob, `opname.${ext}`);
  form.append('return', 'spotify,apple_music');

  const res = await fetch('https://api.audd.io/', { method: 'POST', body: form });
  if (!res.ok) throw new Error(`AudD gaf foutcode ${res.status}`);
  const j = await res.json();
  if (j.status === 'error') {
    const msg: string = j.error?.error_message ?? 'onbekende fout';
    throw new Error(/token/i.test(msg) ? 'AudD-token klopt niet. Controleer hem bij Instellingen.' : `AudD: ${msg}`);
  }
  const r = j.result;
  if (!r) return null;
  return {
    title: r.title,
    artist: r.artist,
    album: r.album,
    spotifyUri: r.spotify?.uri,
    image: r.spotify?.album?.images?.[1]?.url ?? r.apple_music?.artwork?.url?.replace('{w}x{h}', '300x300'),
  };
}
