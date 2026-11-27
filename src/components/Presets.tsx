import { useState } from 'react';
import type { Station } from '../lib/store';
import { StationLogo } from './Logo';

/*
 * Voorkeuzetoetsen zoals op een autoradio: groot, genummerd, met een lampje
 * bij de zender die speelt. 'Wijzig' om te verplaatsen of te verwijderen.
 */

interface Props {
  stations: (Station & { kind: 'radio' })[];
  activeId: string | null;
  playing: boolean;
  onPlay: (s: Station) => void;
  onAdd: () => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onRemove: (id: string) => void;
  /** De BitterFM-zender (eigen mix via Spotify), als Spotify gekoppeld is. */
  mix?: { on: boolean; busy: boolean; play: () => void };
}

export function Presets({ stations, activeId, playing, onPlay, onAdd, onMove, onRemove, mix }: Props) {
  const [edit, setEdit] = useState(false);
  return (
    <section className="presets">
      <div className="lbl">
        <h2 className="sec">
          <i className="lamp" aria-hidden />
          Radio
        </h2>
        {stations.length > 0 && (
          <button className="link-btn" onClick={() => setEdit((e) => !e)}>
            {edit ? 'Klaar' : 'Wijzig'}
          </button>
        )}
      </div>
      <div className={`keys ${edit ? 'editing' : ''}`}>
        {stations.map((s, i) => {
          const on = s.id === activeId && playing;
          return (
            <div key={s.id} className={`key ${on ? 'on' : ''} ${edit ? 'editing' : ''}`}>
              <button className="key-hit" onClick={() => !edit && onPlay(s)} aria-pressed={on} aria-label={`${s.name} afspelen`}>
                <span className="key-n">
                  {i + 1}
                  <i aria-hidden />
                </span>
                <span className="key-body">
                  <StationLogo station={s} className="key-logo" />
                  <span className="key-t">{s.name}</span>
                </span>
              </button>
              {edit && (
                <span className="key-edit">
                  <button onClick={() => onMove(s.id, -1)} disabled={i === 0} aria-label={`${s.name} omhoog`}>
                    ↑
                  </button>
                  <button onClick={() => onMove(s.id, 1)} disabled={i === stations.length - 1} aria-label={`${s.name} omlaag`}>
                    ↓
                  </button>
                  <button onClick={() => onRemove(s.id)} aria-label={`${s.name} verwijderen`}>
                    ×
                  </button>
                </span>
              )}
            </div>
          );
        })}
        {mix && !edit && (
          <div className={`key ${mix.on ? 'on' : ''}`}>
            <button className="key-hit" onClick={mix.play} disabled={mix.busy} aria-pressed={mix.on} aria-label="BitterFM-mix afspelen">
              <span className="key-n">
                ★
                <i aria-hidden />
              </span>
              <span className="key-body">
                <span className="key-logo mono mix-key">FM</span>
                <span className="key-t">{mix.busy ? 'Even kiezen…' : 'BitterFM-mix'}</span>
              </span>
            </button>
          </div>
        )}
        {!edit && <button className="key add" onClick={onAdd}>
          ＋ Zender
        </button>}
      </div>
    </section>
  );
}
