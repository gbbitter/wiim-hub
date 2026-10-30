import { useRef } from 'react';

interface Props {
  /** Huidige draaiing in graden (0 = pijl recht omhoog). */
  angle: number;
  /** Wordt aangeroepen tijdens het draaien met de nieuwe hoek. */
  onTurn: (angle: number) => void;
  /** Loslaten na draaien. */
  onRelease?: () => void;
  min?: number;
  max?: number;
  size: number;
  label: string;
  ariaValueText: string;
  onStep?: (dir: 1 | -1) => void;
}

/**
 * Een draaiknop zoals op de versterker: met je vinger rondtrekken.
 * Toetsenbord: pijltjes links/rechts.
 */
export function Knob({ angle, onTurn, onRelease, min = -Infinity, max = Infinity, size, label, ariaValueText, onStep }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ last: number; angle: number } | null>(null);

  const pointerAngle = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const x = e.clientX - (r.left + r.width / 2);
    const y = e.clientY - (r.top + r.height / 2);
    return (Math.atan2(x, -y) * 180) / Math.PI;
  };

  const down = (e: React.PointerEvent) => {
    ref.current!.setPointerCapture(e.pointerId);
    drag.current = { last: pointerAngle(e), angle };
  };

  const move = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const a = pointerAngle(e);
    let d = a - drag.current.last;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    drag.current.last = a;
    drag.current.angle = Math.max(min, Math.min(max, drag.current.angle + d));
    onTurn(drag.current.angle);
  };

  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    onRelease?.();
  };

  return (
    <div className="knob-wrap">
      <div
        ref={ref}
        className="knob"
        style={{ width: size, height: size }}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuetext={ariaValueText}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            onStep?.(1);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            onStep?.(-1);
          }
        }}
      >
        <div className="knob-skirt" />
        <div className="knob-cap" style={{ transform: `rotate(${angle}deg)` }}>
          <span className="knob-mark" />
        </div>
      </div>
      <span className="engraved knob-label">{label}</span>
    </div>
  );
}
