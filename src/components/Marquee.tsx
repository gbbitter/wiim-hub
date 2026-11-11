import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Lichtkrant: past de tekst niet, dan loopt hij langzaam van rechts naar links,
 * zoals op een tuner-display, twee keer (zuinig met batterij) en dan weer vanaf het begin stil.
 * Nieuwe titel: opnieuw twee keer. Past hij wel, dan staat hij gewoon stil.
 */
export function Marquee({ text, className }: { text: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [run, setRun] = useState(false);

  useLayoutEffect(() => {
    const b = box.current;
    const i = inner.current;
    if (!b || !i) return;
    const check = () => setRun(i.scrollWidth > b.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(b);
    return () => ro.disconnect();
  }, [text]);

  // Ongeveer 40 pixels per seconde, ongeacht de lengte.
  const secs = Math.max(6, (inner.current?.scrollWidth ?? 200) / 40);
  return (
    <span ref={box} className={`marquee ${run ? 'run' : ''} ${className ?? ''}`} title={text}>
      <span key={text} className="marquee-track" style={run ? { animationDuration: `${secs}s` } : undefined}>
        <span ref={inner}>{text}</span>
        {run && <span aria-hidden>{text}</span>}
      </span>
    </span>
  );
}
