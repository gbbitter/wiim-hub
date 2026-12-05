import { Fragment, useRef, useState } from 'react';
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
  // Slepen in 'Wijzig': greep vasthouden en over een andere zender schuiven = plaatsen ruilen.
  const [dragId, setDragId] = useState<string | null>(null);
  const order = useRef(stations.map((s) => s.id));
  order.current = stations.map((s) => s.id);
  const dragMove = (e: React.PointerEvent) => {
    if (!dragId) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-key-id]')?.dataset.keyId;
    if (!over || over === dragId) return;
    const i = order.current.indexOf(dragId);
    const j = order.current.indexOf(over);
    if (i < 0 || j < 0) return;
    onMove(dragId, j > i ? 1 : -1);
  };
  const mixKey = mix && !edit ? (
          <div className={`key ${mix.on ? 'on' : ''}`}>
            <button className="key-hit" onClick={mix.play} disabled={mix.busy} aria-pressed={mix.on} aria-label="BitterFM-mix afspelen">
              <span className="key-n">
                {Math.min(2, stations.length) + 1}
                <i aria-hidden />
              </span>
              <span className="key-body">
                <img className="key-logo mix-key" src="/icon-192.png" alt="" />
                <span className="key-t">{mix.busy ? 'Even kiezen…' : 'BitterFM-mix'}</span>
              </span>
            </button>
          </div>
  ) : null;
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
          // De BitterFM-mix staat op plek 3; de zenders daarna schuiven een nummer op.
          const n = mix && !edit && i >= 2 ? i + 2 : i + 1;
          return (
            <Fragment key={s.id}>
            {i === 2 && mixKey}
            <div className={`key ${on ? 'on' : ''} ${edit ? 'editing' : ''} ${dragId === s.id ? 'dragging' : ''}`} data-key-id={s.id}>
              <button className="key-hit" onClick={() => !edit && onPlay(s)} aria-pressed={on} aria-label={`${s.name} afspelen`}>
                <span className="key-n">
                  {n}
                  <i aria-hidden />
                </span>
                <span className="key-body">
                  <StationLogo station={s} className="key-logo" />
                  <span className="key-t">{s.name}</span>
                </span>
              </button>
              {edit && (
                <span className="key-edit">
                  <button
                    className="key-grip"
                    aria-label={`${s.name} slepen`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDragId(s.id);
                    }}
                    onPointerMove={dragMove}
                    onPointerUp={() => setDragId(null)}
                    onPointerCancel={() => setDragId(null)}
                  >
                    ≡
                  </button>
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
            </Fragment>
          );
        })}
        {stations.length < 3 && mixKey}
        {!edit && <button className="key add" onClick={onAdd}>
          ＋ Zender
        </button>}
      </div>
    </section>
  );
}
