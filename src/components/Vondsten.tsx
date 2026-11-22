import { useEffect, useRef, useState } from 'react';
import { Browser } from '@capacitor/browser';
import { isNative } from '../lib/native';
import * as pg from '../lib/pinguin';

/** Pinguin Scouts: de 4 pitches van vandaag (proef: tonen + luisteren). */
export function Vondsten({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<pg.Today | null>(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    pg.today().then(setData, (e) => setError((e as Error).message));
    return () => audio.current?.pause();
  }, []);

  const toggle = (p: pg.Pitch) => {
    if (!p.audioUrl) return;
    if (playing === p.id) {
      audio.current?.pause();
      setPlaying(null);
      return;
    }
    audio.current?.pause();
    const a = new Audio(p.audioUrl);
    a.onended = () => setPlaying(null);
    audio.current = a;
    void a.play().catch((e) => setError(`Afspelen mislukt: ${(e as Error).message}`));
    setPlaying(p.id);
  };

  const open = (url: string) => (isNative ? void Browser.open({ url }) : window.open(url, '_blank'));

  return (
    <div className="quiz" role="dialog" aria-label="Pinguin-vondsten">
      <button className="quiz-close" aria-label="Sluiten" onClick={onClose}>
        ×
      </button>
      <div className="quiz-setup">
        <h1>Vondsten</h1>
        <p className="quiz-hint">De 4 pitches van vandaag voor Pinguin Scouts.</p>
        {error && <p className="quiz-error">{error}</p>}
        {!data && !error && <p className="quiz-hint">Ophalen…</p>}
        {data && !data.myGenres.length && (
          <p className="quiz-hint">Je hebt nog geen genres gekozen. Doe dat op pinguinradio.com/vrienden.</p>
        )}
        {data && data.myGenres.length > 0 && !data.pitches.length && <p className="quiz-hint">Vandaag geen pitches in jouw genres.</p>}
        {data?.pitches.map((p) => (
          <div key={p.id} className="vondst">
            {p.imageUrl && <img src={p.imageUrl} alt="" />}
            <div className="vondst-body">
              <strong>{p.artistName}</strong>
              <span>{p.trackName}</span>
              <small>{pg.genreLabels(p.genres).join(', ')}</small>
              {p.pitchText && <p>{p.pitchText}</p>}
              <div className="vondst-knoppen">
                <button className="quiz-main" disabled={!p.audioUrl} onClick={() => toggle(p)}>
                  {playing === p.id ? '❚❚ Pauze' : '▶ Luister'}
                </button>
                {p.spotifyUrl && (
                  <button className="quiz-ghost" onClick={() => open(p.spotifyUrl!)}>
                    Spotify
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
