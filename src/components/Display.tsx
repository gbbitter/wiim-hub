/** Het oranje display, zoals op een tuner: wat er speelt en waar vandaan. */
export function Display({ main, left, right, online }: { main: string; left: string; right?: string; online: boolean }) {
  return (
    <div className="vfdbox" aria-live="polite">
      <span className={`led ${online ? 'on' : ''}`} aria-hidden />
      <div className="vfdbox-text">
        <div className="vfd vfd-main">{main || ' '}</div>
        <div className="vfd vfd-sub">
          <span>{left}</span>
          {right && <span>{right}</span>}
        </div>
      </div>
    </div>
  );
}
