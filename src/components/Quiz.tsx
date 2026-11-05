import { useEffect, useRef, useState } from 'react';
import * as sp from '../lib/spotify';

/*
 * Muziekquiz (buzzer): één telefoon plat op tafel, het scherm in 2 tot 4 buzzervlakken.
 * Spotify speelt een fragment thuis of op je telefoon. Wie het eerst drukt, zegt hardop artiest en titel
 * en tikt daarna zelf in of het goed was; het antwoord staat dan voor iedereen in beeld.
 */

const LISTEN = 20; // seconden per fragment
const ANSWER = 5; // seconden om hardop te antwoorden
const COLORS = ['#ff5b1f', '#3fa7ff', '#5bd16b', '#ffb23f'];
const LAST_KEY = 'bitterfm.quiz';

type Phase = 'setup' | 'loading' | 'listen' | 'answer' | 'judge' | 'reveal' | 'end';

interface Saved {
  names: string[];
  playlist?: sp.Item;
  rounds: number;
}

function loadSaved(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(LAST_KEY) ?? '');
    if (s && Array.isArray(s.names)) return s;
  } catch {
    /* niets bewaard */
  }
  return { names: ['Speler 1', 'Speler 2'], rounds: 10 };
}

/** 'Song 2 - 2012 Remaster' → 'Song 2'; '(feat. X)' en '- Live' gaan eraf. */
export function cleanTitle(s: string): string {
  return s
    .replace(/\s*[-–]\s*(\d{4}\s*)?(remaster(ed)?|live|mono|stereo|radio edit|single version|edit|version|mix)\b.*$/i, '')
    .replace(/\s*[([](feat\.?|ft\.?|with|\d{4}\s*remaster|remaster(ed)?|live)[^)\]]*[)\]]/gi, '')
    .trim();
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

interface Props {
  dest: sp.Dest;
  onClose: () => void;
}

export function Quiz({ dest, onClose }: Props) {
  const saved = useRef(loadSaved()).current;
  const [names, setNames] = useState<string[]>(saved.names);
  const [rounds, setRounds] = useState(saved.rounds);
  const [playlist, setPlaylist] = useState<sp.Item | undefined>(saved.playlist);
  const [mine, setMine] = useState<sp.Item[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<sp.Item[]>([]);

  const [phase, setPhase] = useState<Phase>('setup');
  const [error, setError] = useState('');
  const [tracks, setTracks] = useState<sp.Item[]>([]);
  const [round, setRound] = useState(0);
  const [scores, setScores] = useState<number[]>([]);
  const [left, setLeft] = useState(LISTEN);
  const [ansLeft, setAnsLeft] = useState(ANSWER);
  const [buzzer, setBuzzer] = useState(-1);
  const [out, setOut] = useState<number[]>([]); // spelers die deze ronde fout hadden
  const [last, setLast] = useState(''); // wat er in de vorige beurt gebeurde

  useEffect(() => {
    sp.myPlaylists().then(setMine, () => setMine([]));
  }, []);

  const track = tracks[round];

  /* ---------- Timers ---------- */
  useEffect(() => {
    if (phase !== 'listen' && phase !== 'answer') return;
    const t = setInterval(() => (phase === 'listen' ? setLeft((l) => l - 1) : setAnsLeft((l) => l - 1)), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (phase === 'listen' && left <= 0) reveal('Niemand wist het.');
    if (phase === 'answer' && ansLeft <= 0) setPhase('judge');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, ansLeft, phase]);

  /* ---------- Spelverloop ---------- */
  const playRound = async (list: sp.Item[], i: number) => {
    const t = list[i];
    setOut([]);
    setBuzzer(-1);
    setLast('');
    setLeft(LISTEN);
    setPhase('loading');
    try {
      const dur = t.durationMs ?? 180000;
      await sp.play({ uris: [t.uri], positionMs: dur * (0.2 + Math.random() * 0.35) }, dest);
      setPhase('listen');
    } catch (e) {
      setError((e as Error).message);
      setPhase('setup');
    }
  };

  const start = async () => {
    if (!playlist) return;
    const clean = names.map((n, i) => n.trim() || `Speler ${i + 1}`);
    setNames(clean);
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify({ names: clean, playlist, rounds }));
    } catch {
      /* geen opslag, geen probleem */
    }
    setError('');
    setPhase('loading');
    try {
      const d = await sp.playlist(playlist.id);
      const usable = d.tracks.filter((t) => t.kind === 'track' && (t.durationMs ?? 0) > 60000);
      if (d.tracksHidden || usable.length < 3) {
        setError(
          d.tracksHidden
            ? 'Spotify laat de nummers van deze playlist niet zien (lijsten van Spotify zelf zijn afgeschermd). Kies een eigen playlist of een lijst van een gebruiker.'
            : 'Deze playlist heeft te weinig nummers.',
        );
        setPhase('setup');
        return;
      }
      const list = shuffle(usable).slice(0, rounds);
      setTracks(list);
      setScores(clean.map(() => 0));
      setRound(0);
      await playRound(list, 0);
    } catch (e) {
      setError((e as Error).message);
      setPhase('setup');
    }
  };

  const buzz = (p: number) => {
    if (phase !== 'listen' || out.includes(p)) return;
    setBuzzer(p);
    setAnsLeft(ANSWER);
    setPhase('answer');
    sp.control.pause().catch(() => undefined);
  };

  const reveal = (msg: string) => {
    setLast(msg);
    setPhase('reveal');
    sp.control.resume().catch(() => undefined);
  };

  const judge = (pts: number) => {
    const name = names[buzzer];
    setScores((s) => s.map((v, i) => (i === buzzer ? v + pts : v)));
    if (pts > 0) {
      reveal(pts === 2 ? `${name} had het helemaal goed: +2` : `${name} had het half goed: +1`);
      return;
    }
    const nextOut = [...out, buzzer];
    setOut(nextOut);
    if (nextOut.length >= names.length || left <= 0) {
      reveal(`${name} zat ernaast: −1. Niemand meer over.`);
      return;
    }
    setLast(`${name} zat ernaast: −1. De rest mag nog.`);
    setBuzzer(-1);
    setPhase('listen');
    sp.control.resume().catch(() => undefined);
  };

  const next = () => {
    if (round + 1 >= tracks.length) {
      setPhase('end');
      return;
    }
    setRound(round + 1);
    void playRound(tracks, round + 1);
  };

  const doSearch = async () => {
    if (!q.trim()) return;
    try {
      setFound((await sp.search(q.trim())).playlists);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /* ---------- Schermen ---------- */
  const ranking = names.map((n, i) => ({ n, s: scores[i] ?? 0, i })).sort((a, b) => b.s - a.s);
  const answerCard = track && (
    <div className="quiz-answer">
      <div className="quiz-kicker">Het was</div>
      <div className="quiz-title">{cleanTitle(track.name)}</div>
      <div className="quiz-artist">{track.subtitle}</div>
    </div>
  );
  const scoreList = (
    <ol className="quiz-scores">
      {ranking.map((r) => (
        <li key={r.i}>
          <span className="quiz-dot" style={{ background: COLORS[r.i] }} />
          <span className="quiz-name">{r.n}</span>
          <b>{r.s}</b>
        </li>
      ))}
    </ol>
  );

  let body;
  if (phase === 'setup') {
    const pick = (p: sp.Item) => (
      <li key={p.id}>
        <button className={`quiz-pl${playlist?.id === p.id ? ' on' : ''}`} onClick={() => setPlaylist(p)}>
          {p.image ? <img src={p.image} alt="" /> : <span className="quiz-pl-img" />}
          <span>
            <b>{p.name}</b>
            <small>{p.subtitle}</small>
          </span>
        </button>
      </li>
    );
    body = (
      <div className="quiz-setup">
        <h1>Muziekquiz</h1>
        <p className="quiz-hint">
          Leg de telefoon plat op tafel. Spotify speelt een fragment thuis of op je telefoon. Wie het weet drukt op zijn vlak, zegt
          hardop artiest en titel en tikt daarna eerlijk in of het klopte.
        </p>

        <h2>Spelers</h2>
        {names.map((n, i) => (
          <div className="quiz-player" key={i}>
            <span className="quiz-dot" style={{ background: COLORS[i] }} />
            <input
              className="quiz-input"
              aria-label={`Naam speler ${i + 1}`}
              value={n}
              onChange={(e) => setNames(names.map((x, j) => (j === i ? e.target.value : x)))}
            />
            {names.length > 2 && (
              <button className="quiz-x" aria-label="Speler weghalen" onClick={() => setNames(names.filter((_, j) => j !== i))}>
                ×
              </button>
            )}
          </div>
        ))}
        {names.length < 4 && (
          <button className="quiz-ghost" onClick={() => setNames([...names, `Speler ${names.length + 1}`])}>
            + Speler of team
          </button>
        )}

        <h2>Rondes</h2>
        <div className="quiz-pills">
          {[5, 10, 15, 20].map((n) => (
            <button key={n} className={rounds === n ? 'on' : ''} onClick={() => setRounds(n)}>
              {n}
            </button>
          ))}
        </div>

        <h2>Playlist</h2>
        {playlist && <p className="quiz-hint">Gekozen: {playlist.name}</p>}
        <div className="quiz-search">
          <input
            className="quiz-input"
            placeholder="Zoek, bijv. alternative rock"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void doSearch()}
          />
          <button className="quiz-ghost" onClick={() => void doSearch()}>
            Zoek
          </button>
        </div>
        <ul className="quiz-pls">
          {found.map(pick)}
          {!found.length && mine.map(pick)}
        </ul>
        {error && <p className="quiz-error">{error}</p>}
      </div>
    );
  } else if (phase === 'loading') {
    body = <div className="quiz-center">Fragment laden…</div>;
  } else if (phase === 'listen' || phase === 'answer') {
    body = (
      <div className={`quiz-buzzers n${names.length}`}>
        {names.map((n, i) => {
          const isOut = out.includes(i);
          const isMe = buzzer === i;
          return (
            <button
              key={i}
              className={`quiz-buzz${isOut ? ' out' : ''}${isMe ? ' me' : ''}${phase === 'answer' && !isMe ? ' off' : ''}`}
              style={{ background: COLORS[i] }}
              onPointerDown={() => buzz(i)}
            >
              <span className="quiz-buzz-name">{n}</span>
              <span className="quiz-buzz-sub">
                {isMe ? `Zeg het hardop! ${ansLeft}` : isOut ? 'Deze ronde klaar' : `${scores[i] ?? 0} punten`}
              </span>
            </button>
          );
        })}
        <div className="quiz-mid">
          <span>
            Ronde {round + 1}/{tracks.length}
          </span>
          <span>{phase === 'listen' ? `${left} s` : 'Gepauzeerd'}</span>
          {phase === 'answer' && (
            <button className="quiz-mid-btn" onClick={() => setPhase('judge')}>
              Toon antwoord
            </button>
          )}
        </div>
        {last && phase === 'listen' && <div className="quiz-toast">{last}</div>}
      </div>
    );
  } else if (phase === 'judge') {
    body = (
      <div className="quiz-panel">
        <p className="quiz-hint">
          <b style={{ color: COLORS[buzzer] }}>{names[buzzer]}</b>, had je het goed?
        </p>
        {answerCard}
        <div className="quiz-judge">
          <button onClick={() => judge(2)}>Artiest én titel · +2</button>
          <button onClick={() => judge(1)}>Eén van de twee · +1</button>
          <button className="bad" onClick={() => judge(-1)}>
            Fout · −1
          </button>
        </div>
      </div>
    );
  } else if (phase === 'reveal') {
    body = (
      <div className="quiz-panel">
        <p className="quiz-hint">{last}</p>
        {answerCard}
        {scoreList}
        <button className="quiz-main" onClick={next}>
          {round + 1 >= tracks.length ? 'Naar de uitslag' : 'Volgende nummer'}
        </button>
      </div>
    );
  } else {
    body = (
      <div className="quiz-panel">
        <div className="quiz-kicker">Winnaar</div>
        <div className="quiz-title">{ranking[0]?.n}</div>
        {scoreList}
        <button className="quiz-main" onClick={() => setPhase('setup')}>
          Nog een potje
        </button>
      </div>
    );
  }

  return (
    <div className="quiz" role="dialog" aria-label="Muziekquiz">
      <button className="quiz-close" aria-label="Quiz sluiten" onClick={onClose}>
        ×
      </button>
      {body}
      {phase === 'setup' && (
        <div className="quiz-foot">
          <button className="quiz-main" disabled={!playlist} onClick={() => void start()}>
            Start quiz
          </button>
        </div>
      )}
    </div>
  );
}
