import { useEffect, useState } from 'react';
import type { Wiim } from '../lib/wiim';

/** Klankinstelling van de WiiM: aan/uit en een preset kiezen. */
export function EqPanel({ wiim }: { wiim: Wiim }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [presets, setPresets] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem('eqPreset') ?? undefined;
    } catch {
      return undefined;
    }
  });
  const [error, setError] = useState('');

  useEffect(() => {
    wiim
      .eqState()
      .then((s) => {
        setOn(s.on);
        setPresets(s.presets);
        if (s.current) setCurrent(s.current);
      })
      .catch(() => setError('Klankinstellingen van de WiiM niet bereikbaar.'));
  }, [wiim]);

  const toggle = async (next: boolean) => {
    setOn(next);
    try {
      await wiim.eqOn(next);
    } catch {
      setOn(!next);
    }
  };

  const load = async (name: string) => {
    setCurrent(name);
    setOn(true);
    try {
      localStorage.setItem('eqPreset', name);
    } catch {
      /* negeren */
    }
    try {
      await wiim.eqLoad(name);
      await wiim.eqOn(true);
    } catch {
      setError(`${name} laden lukt niet.`);
    }
  };

  if (error) return <p className="hint">{error}</p>;
  if (on === null) return <p className="hint">Klank ophalen…</p>;

  return (
    <div className="eq">
      <div className="eq-head">
        <span className="engraved">Klank (EQ)</span>
        <div className="sw" role="radiogroup" aria-label="EQ">
          <button role="radio" aria-checked={!on} className={!on ? 'on' : ''} onClick={() => toggle(false)}>
            <i aria-hidden />
            Uit
          </button>
          <button role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => toggle(true)}>
            <i aria-hidden />
            Aan
          </button>
        </div>
      </div>
      <div className="eq-presets" aria-label="Klankpresets">
        {presets.map((p) => (
          <button key={p} className={`eq-chip ${on && p === current ? 'on' : ''}`} onClick={() => load(p)} aria-pressed={on && p === current}>
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}
