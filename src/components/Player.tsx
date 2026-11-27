import { useEffect, useState } from 'react';
import type { Item } from '../lib/spotify';
import { Marquee } from './Marquee';
import type { WiimStatus } from '../lib/wiim';
import { ChevronDownIcon, HeartIcon } from './Icons';

/*
 * De speler: een balk onderin op elk tabblad, en een volledig scherm met
 * hoes, voortgang, tijd, bediening, volume en wat er hierna komt.
 */

export interface NowInfo {
  title: string;
  artist: string;
  album?: string;
  art?: string;
  /** Reserve-afbeeldingen als `art` niet laadt (bijv. het websiteicoon van de zender). */
  fallbacks?: string[];
  /** "Spotify Connect", "KINK", … */
  source: string;
  quality?: string;
  glyph: string;
}

/** Positie in ms die tussen twee metingen van de WiiM soepel doorloopt. */
export function useProgress(status: WiimStatus) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!status.playing || !status.durationMs) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [status.playing, status.durationMs]);
  if (!status.durationMs) return { pos: 0, dur: 0, live: true };
  const pos = status.playing ? status.positionMs + Math.max(0, now - status.fetchedAt) : status.positionMs;
  return { pos: Math.min(pos, status.durationMs), dur: status.durationMs, live: false };
}

export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

export const safeImg = (url?: string) => (url ? url.replace(/^http:\/\//i, 'https://') : undefined);

function Art({ info, className }: { info: NowInfo; className: string }) {
  const list = [safeImg(info.art), ...(info.fallbacks ?? [])].filter((x): x is string => !!x);
  const key = list.join('|');
  const [fail, setFail] = useState<{ key: string; n: number }>({ key, n: 0 });
  const n = fail.key === key ? fail.n : 0;
  const src = list[n];
  return src ? (
    <img className={className} src={src} alt="" onError={() => setFail({ key, n: n + 1 })} />
  ) : (
    <span className={`${className} blank`} aria-hidden>
      {info.glyph}
    </span>
  );
}

/* ---------------- Balk onderin ---------------- */

type Heart = null | { filled: boolean; label: string; onClick: () => void };

interface MiniProps {
  status: WiimStatus;
  info: NowInfo;
  device: string;
  heart: Heart;
  onOpen: () => void;
  onToggle: () => void;
  onDevice: () => void;
}

/** Speler in de balk onderin, zoals in Spotify: tik voor het volledige scherm. */
export function MiniPlayer({ status, info, device, heart, onOpen, onToggle, onDevice }: MiniProps) {
  const { pos, dur, live } = useProgress(status);
  return (
    <div className="mini">
      <button className="mini-main" onClick={onOpen} aria-label="Speler openen">
        <Art info={info} className="mini-art" />
        <span className="mini-text">
          <Marquee className="mini-title" text={info.title} />
          <Marquee className="mini-sub" text={info.artist || info.source} />
        </span>
      </button>
      <button className="mini-device" onClick={onDevice} aria-label={`Speelt op ${device}. Wijzigen`}>
        <i className="lamp" aria-hidden />
        <span>{device}</span>
      </button>
      {heart && (
        <button className={`mini-heart ${heart.filled ? 'on' : ''}`} onClick={heart.onClick} aria-pressed={heart.filled} aria-label={heart.label}>
          <HeartIcon filled={heart.filled} />
        </button>
      )}
      <button className="mini-toggle" onClick={onToggle} aria-label={status.playing ? 'Pauze' : 'Afspelen'}>
        {status.playing ? '❚❚' : '▶'}
      </button>
      <div className="mini-progress" aria-hidden>
        <span style={{ width: live ? '0%' : `${(pos / dur) * 100}%` }} />
      </div>
    </div>
  );
}

/** Dunne voortgangslijn onder het nu-speelt-blok op het afstemscherm. */
export function ProgressLine({ status }: { status: WiimStatus }) {
  const { pos, dur, live } = useProgress(status);
  if (!status.online || status.source === 'idle') return null;
  return (
    <div className="pline">
      <div className="pline-track" aria-hidden>
        <span style={{ width: live ? '0%' : `${(pos / dur) * 100}%` }} />
      </div>
      <span className="pline-time">{live ? 'Live' : `${clock(pos)} / ${clock(dur)}`}</span>
    </div>
  );
}

/* ---------------- Volledig scherm ---------------- */

interface SheetProps {
  status: WiimStatus;
  info: NowInfo;
  volume: number;
  heart: null | { filled: boolean; label: string; onClick: () => void };
  /** BitterFM-mix: deze artiest nooit meer laten horen. */
  ban?: { label: string; onClick: () => void; src?: string };
  upNext: Item[] | null;
  /** Eerder gedraaid op deze favoriete zender (nieuwste eerst, huidige bovenaan). */
  played?: { title: string; artist: string; at: number }[] | null;
  device: string;
  onDevice: () => void;
  /** Klankinstellingen (alleen als de WiiM bereikbaar is). */
  eq?: React.ReactNode;
  onClose: () => void;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ms: number) => void;
  onVolume: (v: number) => void;
}

export function PlayerSheet(p: SheetProps) {
  const { status, info } = p;
  const { pos, dur, live } = useProgress(status);
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? pos;

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Nu aan het spelen">
      <div className="sheet-top">
        <button className="sheet-close" onClick={p.onClose} aria-label="Speler sluiten">
          <ChevronDownIcon />
        </button>
        <span className="engraved sheet-source">{info.source}</span>
        <button className="mini-device sheet-device" onClick={p.onDevice} aria-label={`Speelt op ${p.device}. Wijzigen`}>
          <i className="lamp" aria-hidden />
          <span>{p.device}</span>
        </button>
      </div>

      <Art info={info} className="sheet-art" />

      <div className="sheet-meta">
        <div className="sheet-text">
          <h1 className="sheet-title">{info.title || 'Niets aan het spelen'}</h1>
          <p className="sheet-artist">{info.artist}</p>
          {info.album && <p className="sheet-album">{info.album}</p>}
          {p.ban && (
            <button className="link-btn sheet-ban" onClick={p.ban.onClick}>
              ⊘ {p.ban.label}
            </button>
          )}
          {p.ban?.src && <p className="sheet-album">Gekozen uit: {p.ban.src}</p>}
        </div>
        {p.heart && (
          <button
            className={`heart ${p.heart.filled ? '' : 'empty'}`}
            onClick={p.heart.onClick}
            aria-pressed={p.heart.filled}
            aria-label={p.heart.label}
          >
            <HeartIcon filled={p.heart.filled} />
          </button>
        )}
      </div>

      {/* Tijd in een klein displayvenster, zoals de teller van een tapedeck. */}
      <div className="sheet-progress">
        {live ? (
          <div className="counter">
            <span className="vfd">Live</span>
            {info.quality && <span className="vfd vfd-q">{info.quality}</span>}
          </div>
        ) : (
          <>
            <input
              className="fader"
              type="range"
              min={0}
              max={dur}
              step={1000}
              value={shown}
              aria-label="Positie in het nummer"
              aria-valuetext={`${clock(shown)} van ${clock(dur)}`}
              style={{ '--fill': `${(shown / dur) * 100}%` } as React.CSSProperties}
              onChange={(e) => setScrub(Number(e.target.value))}
              onPointerUp={() => {
                if (scrub != null) p.onSeek(scrub);
                setScrub(null);
              }}
              onKeyUp={() => {
                if (scrub != null) p.onSeek(scrub);
                setScrub(null);
              }}
            />
            <div className="counter">
              <span className="vfd">{clock(shown)}</span>
              {info.quality && <span className="vfd vfd-q">{info.quality}</span>}
              <span className="vfd">-{clock(dur - shown)}</span>
            </div>
          </>
        )}
      </div>

      <div className="transport sheet-transport">
        <button className="key" onClick={p.onPrev} aria-label="Vorige">
          ⏮
        </button>
        <button className={`key main ${status.playing ? 'down' : ''}`} onClick={p.onToggle} aria-label={status.playing ? 'Pauze' : 'Afspelen'}>
          {status.playing ? '❚❚' : '▶'}
        </button>
        <button className="key" onClick={p.onNext} aria-label="Volgende">
          ⏭
        </button>
      </div>

      <label className="sheet-volume">
        <span className="engraved">Volume</span>
        <input
          className="fader"
          type="range"
          min={0}
          max={100}
          value={p.volume}
          style={{ '--fill': `${p.volume}%` } as React.CSSProperties}
          onChange={(e) => p.onVolume(Number(e.target.value))}
        />
        <span className="vol-num">{p.volume}</span>
      </label>

      {p.eq}

      {p.played && p.played.length > 0 && (
        <div className="upnext">
          <h2 className="engraved">Eerder gedraaid</h2>
          <ol className="tracks">
            {p.played
              .filter((t, i) => !(i === 0 && t.title === info.title))
              .map((t) => (
                <li key={t.at} className="track">
                  <span className="track-main static">
                    <span className="track-art blank played-time">
                      {new Date(t.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span className="row-text">
                      <span className="row-title">{t.title}</span>
                      <span className="row-sub">{t.artist}</span>
                    </span>
                  </span>
                </li>
              ))}
          </ol>
        </div>
      )}

      {p.upNext && p.upNext.length > 0 && (
        <div className="upnext">
          <h2 className="engraved">Hierna</h2>
          <ol className="tracks">
            {p.upNext.map((t, i) => (
              <li key={`${t.uri}-${i}`} className="track">
                <span className="track-main static">
                  {t.image ? <img className="track-art" src={t.image} alt="" loading="lazy" /> : <span className="track-art blank" />}
                  <span className="row-text">
                    <span className="row-title">{t.name}</span>
                    <span className="row-sub">{t.subtitle}</span>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
