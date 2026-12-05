import { useEffect, useRef, useState } from 'react';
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
  /** Icoon van waar het speelt (WiiM of telefoon); tik = wisselen. */
  deviceIcon: React.ReactNode;
}

/** Speler in de balk onderin, zoals in Spotify: tik voor het volledige scherm. */
export function MiniPlayer({ status, info, device, heart, onOpen, onToggle, onDevice, deviceIcon }: MiniProps) {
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
      {/* Alleen een icoon, zodat titel en artiest zoveel mogelijk ruimte krijgen. */}
      <button className="mini-device icon-only" onClick={onDevice} aria-label={`Speelt op ${device}. Wisselen`} title={device}>
        {deviceIcon}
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

/**
 * Volumeschuif die niet reageert op per ongeluk aanraken (bijv. bij het
 * wegvegen van de app): tikken doet niets, een veeg die in de gebarenrand van
 * het scherm begint telt niet, en hij gaat pas mee na een duidelijke
 * horizontale beweging. Daarna schuift hij relatief, zonder te springen.
 */
function CalmFader({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const drag = useRef<{ id: number; x: number; y: number; v: number; on: boolean; w: number } | null>(null);
  const EDGE = 32; // gebarenrand links/rechts/onder (px)
  const START = 14; // zoveel px horizontaal voordat hij meegaat
  return (
    <div
      className="calm-fader"
      onPointerDown={(e) => {
        const { innerWidth: W, innerHeight: H } = window;
        if (e.clientX < EDGE || e.clientX > W - EDGE || e.clientY > H - EDGE * 2) return;
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, v: value, on: false, w: e.currentTarget.clientWidth || 200 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.on) {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
            drag.current = null; // verticale veeg: niet de schuif
            return;
          }
          if (Math.abs(dx) < START || Math.abs(dx) < Math.abs(dy) * 2) return;
          d.on = true;
          d.x = e.clientX;
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        const v = Math.round(Math.min(100, Math.max(0, d.v + (dx / d.w) * 100)));
        if (v !== value) onChange(v);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <input
        className="fader"
        type="range"
        min={0}
        max={100}
        value={value}
        aria-label="Volume"
        style={{ '--fill': `${value}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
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
  /** Artiestnaam aantikken: naar de artiestpagina op Spotify. */
  onArtist?: () => void;
}

/** Naar beneden vegen sluit het scherm, zoals in Spotify (alleen als je bovenaan staat). */
function useSwipeDown(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const t = useRef<{ x: number; y: number; on: boolean } | null>(null);
  const set = (y: number, anim: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = anim ? 'transform 180ms ease-out' : 'none';
    el.style.transform = y ? `translateY(${y}px)` : '';
  };
  return {
    ref,
    onTouchStart: (e: React.TouchEvent) => {
      const el = ref.current;
      // Niet als je in de lijst gescrold bent of op de volume-/tijdschuif begint.
      const tgt = e.target as HTMLElement;
      if (!el || el.scrollTop > 0 || tgt.closest('input, .calm-fader, .eq')) return;
      t.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, on: false };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const s = t.current;
      if (!s) return;
      const dy = e.touches[0].clientY - s.y;
      const dx = e.touches[0].clientX - s.x;
      if (!s.on) {
        if (dy < -6 || Math.abs(dx) > Math.abs(dy)) return void (t.current = null);
        if (dy < 12) return;
        s.on = true;
      }
      set(Math.max(0, dy - 12), false);
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = t.current;
      t.current = null;
      if (!s?.on) return;
      const dy = e.changedTouches[0].clientY - s.y;
      if (dy > 120) {
        set(window.innerHeight, true);
        setTimeout(onClose, 170);
      } else set(0, true);
    },
  };
}

export function PlayerSheet(p: SheetProps) {
  const { status, info } = p;
  const { pos, dur, live } = useProgress(status);
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? pos;
  const swipe = useSwipeDown(p.onClose);

  return (
    <div
      className="sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Nu aan het spelen"
      ref={swipe.ref}
      onTouchStart={swipe.onTouchStart}
      onTouchMove={swipe.onTouchMove}
      onTouchEnd={swipe.onTouchEnd}
      onTouchCancel={swipe.onTouchEnd}
    >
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
          {p.onArtist && info.artist ? (
            <button className="sheet-artist artist-link" onClick={p.onArtist} aria-label={`Naar ${info.artist} op Spotify`}>
              {info.artist} ›
            </button>
          ) : (
            <p className="sheet-artist">{info.artist}</p>
          )}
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
        <CalmFader value={p.volume} onChange={p.onVolume} />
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
