import type { Station } from '../lib/store';

interface Props {
  stations: Station[];
  /** Fractionele positie van de naald (0 … stations.length-1). */
  position: number;
  activeIndex: number | null;
  readout: string;
  subReadout: string;
  online: boolean;
  compact?: boolean;
  onPick: (index: number) => void;
}

export function stationX(i: number, count: number) {
  if (count <= 1) return 50;
  return 8 + (i / (count - 1)) * 84;
}

export function DialWindow({ stations, position, activeIndex, readout, subReadout, online, compact, onPick }: Props) {
  const count = stations.length;
  const ticks = Array.from({ length: 41 }, (_, i) => i);
  // Fractionele naaldpositie, omgerekend naar procenten van de schaal.
  const needle = count <= 1 ? 50 : 8 + (position / (count - 1)) * 84;

  return (
    <div className={`dial ${compact ? 'compact' : ''}`}>
      <div className="dial-glass">
        <div className="dial-scale">
          {ticks.map((t) => (
            <span key={t} className={`tick ${t % 5 === 0 ? 'major' : ''}`} style={{ left: `${(t / 40) * 100}%` }} />
          ))}
        </div>

        <div className="dial-stations">
          {stations.map((s, i) => (
            <button
              key={s.id}
              className={`dial-station ${i === activeIndex ? 'on' : ''} ${s.kind}`}
              style={{ left: `${stationX(i, count)}%` }}
              onClick={() => onPick(i)}
              aria-label={`Afstemmen op ${s.name}`}
            >
              <span className="dial-station-kind" aria-hidden>
                {s.kind === 'spotify' ? '◉' : '≋'}
              </span>
              <span className="dial-station-name">{s.name}</span>
            </button>
          ))}
        </div>

        <div className="needle" style={{ left: `${needle}%` }} aria-hidden />

        <div className="readout" aria-live="polite">
          <span className={`led ${online ? 'on' : ''}`} aria-hidden />
          <div className="readout-text">
            <div className="vfd vfd-main">{readout || ' '}</div>
            <div className="vfd vfd-sub">{subReadout || ' '}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
