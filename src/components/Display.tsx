import { Marquee } from './Marquee';

/** Het oranje display, zoals op een tuner: wat er speelt en waar vandaan. */
export function Display({ main, artist, left, right, online }: { main: string; artist?: string; left: string; right?: string; online: boolean }) {
  return (
    <div className="vfdbox" aria-live="polite">
      <span className={`led ${online ? 'on' : ''}`} aria-hidden />
      <div className="vfdbox-text">
        <Marquee className="vfd vfd-main" text={main || ' '} />
        {artist && <Marquee className="vfd vfd-artist" text={artist} />}
        <div className="vfd vfd-sub">
          <span>{left}</span>
          {right && <span>{right}</span>}
        </div>
      </div>
    </div>
  );
}
