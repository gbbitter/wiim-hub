import QRCode from 'qrcode';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as live from '../lib/live';
import * as sp from '../lib/spotify';

/*
 * Muziekquiz, quizleider-kant. Spotify speelt een fragment waar je luistert (thuis of telefoon).
 * Gasten scannen de QR-code en buzzen op hun eigen telefoon (Buzzer.tsx). Deze telefoon beslist
 * wie het eerst drukte, houdt de stand bij en stuurt die naar iedereen.
 */

const LISTEN = 20; // seconden per fragment
const ANSWER = 5; // seconden om hardop te antwoorden
const LAST_KEY = 'bitterfm.quiz';
const HOST = 'host';

type Phase = live.LivePhase;

interface Saved {
  name: string;
  playlist?: sp.Item;
  rounds: number;
}

function loadSaved(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(LAST_KEY) ?? '');
    if (s && typeof s.rounds === 'number') return { name: s.name ?? 'Gijs', playlist: s.playlist, rounds: s.rounds };
  } catch {
    /* niets bewaard */
  }
  return { name: 'Gijs', rounds: 10 };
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
  const [myName, setMyName] = useState(saved.name);
  const [rounds, setRounds] = useState(saved.rounds);
  const [playlist, setPlaylist] = useState<sp.Item | undefined>(saved.playlist);
  const [mine, setMine] = useState<sp.Item[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<sp.Item[]>([]);

  const code = useMemo(() => live.newCode(), []);
  const link = `${live.BUZZ_BASE}?buzz=${code}`;
  const [qr, setQr] = useState('');
  const [online, setOnline] = useState<Record<string, string>>({}); // id → naam (nu verbonden)
  const [known, setKnown] = useState<{ id: string; name: string }[]>([]); // iedereen die meedeed, op volgorde
  const [connected, setConnected] = useState(false);

  const [phase, setPhase] = useState<Phase>('lobby');
  const [error, setError] = useState('');
  const [tracks, setTracks] = useState<sp.Item[]>([]);
  const [round, setRound] = useState(0);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [left, setLeft] = useState(LISTEN);
  const [ansLeft, setAnsLeft] = useState(ANSWER);
  const [buzzer, setBuzzer] = useState<string | null>(null);
  const [out, setOut] = useState<string[]>([]);
  const [last, setLast] = useState('');

  const chRef = useRef<ReturnType<typeof live.roomChannel> | null>(null);
  const handlers = useRef({ buzz: (_id: string) => {}, judge: (_id: string, _pts: number) => {}, hello: () => {} });

  useEffect(() => {
    sp.myPlaylists().then(setMine, () => setMine([]));
    QRCode.toDataURL(link, { margin: 1, width: 360 }).then(setQr, () => setQr(''));
  }, [link]);

  /* ---------- Verbinding ---------- */
  useEffect(() => {
    const ch = live.roomChannel(code, HOST);
    chRef.current = ch;
    ch.on('broadcast', { event: 'buzz' }, ({ payload }) => handlers.current.buzz(String(payload?.id ?? '')))
      .on('broadcast', { event: 'judge' }, ({ payload }) => handlers.current.judge(String(payload?.id ?? ''), Number(payload?.pts)))
      .on('broadcast', { event: 'hello' }, () => handlers.current.hello())
      .on('presence', { event: 'sync' }, () => {
        const st = ch.presenceState<{ id: string; name: string }>();
        const now: Record<string, string> = {};
        for (const [key, metas] of Object.entries(st)) {
          if (key === HOST) continue;
          const m = metas[metas.length - 1];
          if (m?.name) now[key] = String(m.name).slice(0, 20);
        }
        setOnline(now);
        setKnown((k) => {
          const next = k.map((p) => (now[p.id] ? { ...p, name: now[p.id] } : p));
          for (const id of Object.keys(now)) if (!next.some((p) => p.id === id)) next.push({ id, name: now[id] });
          return next;
        });
      })
      .subscribe((s) => {
        setConnected(s === 'SUBSCRIBED');
        if (s === 'SUBSCRIBED') void ch.track({ id: HOST, name: 'quizleider' });
      });
    return () => {
      chRef.current = null;
      live.closeChannel(ch);
    };
  }, [code]);

  const players: live.LivePlayer[] = [{ id: HOST, name: myName.trim() || 'Quizleider' }, ...known].map((p, i) => ({
    ...p,
    score: scores[p.id] ?? 0,
    color: live.COLORS[i % live.COLORS.length],
  }));
  const nameOf = (id: string | null) => players.find((p) => p.id === id)?.name ?? '?';
  const track = tracks[round];
  const answer =
    track && (phase === 'judge' || phase === 'reveal' || phase === 'end')
      ? { title: cleanTitle(track.name), artist: track.subtitle }
      : null;
  // Wie meedoet in de ronde: de quizleider + wie nu verbonden is.
  const active = players.filter((p) => p.id === HOST || online[p.id]);

  const liveState: live.LiveState = {
    phase,
    round: round + 1,
    total: tracks.length || rounds,
    left,
    ansLeft,
    buzzer,
    out,
    players,
    last,
    answer,
  };
  const stateKey = JSON.stringify(liveState);
  const send = () => void chRef.current?.send({ type: 'broadcast', event: 'state', payload: liveState });
  useEffect(() => {
    if (connected) send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey, connected]);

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
    setBuzzer(null);
    setLast('');
    setLeft(LISTEN);
    setPhase('loading');
    try {
      const dur = t.durationMs ?? 180000;
      await sp.play({ uris: [t.uri], positionMs: dur * (0.2 + Math.random() * 0.35) }, dest);
      setPhase('listen');
    } catch (e) {
      setError((e as Error).message);
      setPhase('lobby');
    }
  };

  const start = async () => {
    if (!playlist) return;
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify({ name: myName, playlist, rounds }));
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
        setPhase('lobby');
        return;
      }
      const list = shuffle(usable).slice(0, rounds);
      setTracks(list);
      setScores({});
      setRound(0);
      await playRound(list, 0);
    } catch (e) {
      setError((e as Error).message);
      setPhase('lobby');
    }
  };

  const reveal = (msg: string) => {
    setLast(msg);
    setPhase('reveal');
    sp.control.resume().catch(() => undefined);
  };

  const buzz = (id: string) => {
    if (phase !== 'listen' || out.includes(id) || !players.some((p) => p.id === id)) return;
    setBuzzer(id);
    setAnsLeft(ANSWER);
    setPhase('answer');
    sp.control.pause().catch(() => undefined);
  };

  const judge = (by: string, pts: number) => {
    // De buzzer zelf of de quizleider mag keuren.
    if ((phase !== 'judge' && phase !== 'answer') || !buzzer || (by !== buzzer && by !== HOST)) return;
    if (![2, 1, -1].includes(pts)) return;
    const name = nameOf(buzzer);
    setScores((s) => ({ ...s, [buzzer]: (s[buzzer] ?? 0) + pts }));
    if (pts > 0) {
      reveal(pts === 2 ? `${name} had het helemaal goed: +2` : `${name} had het half goed: +1`);
      return;
    }
    const nextOut = [...out, buzzer];
    setOut(nextOut);
    if (active.every((p) => nextOut.includes(p.id)) || left <= 0) {
      reveal(`${name} zat ernaast: −1. Niemand meer over.`);
      return;
    }
    setLast(`${name} zat ernaast: −1. De rest mag nog.`);
    setBuzzer(null);
    setPhase('listen');
    sp.control.resume().catch(() => undefined);
  };

  handlers.current = { buzz, judge, hello: send };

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
  const ranking = [...players].sort((a, b) => b.score - a.score);
  const answerCard = answer && (
    <div className="quiz-answer">
      <div className="quiz-kicker">Het was</div>
      <div className="quiz-title">{answer.title}</div>
      <div className="quiz-artist">{answer.artist}</div>
    </div>
  );
  const scoreList = (
    <ol className="quiz-scores">
      {ranking.map((r) => (
        <li key={r.id}>
          <span className="quiz-dot" style={{ background: r.color }} />
          <span className="quiz-name">{r.name}</span>
          <b>{r.score}</b>
        </li>
      ))}
    </ol>
  );
  const me = players[0];

  let body;
  if (phase === 'lobby') {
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
          Spotify speelt een fragment waar je nu luistert. Iedereen buzzt op zijn eigen telefoon, zegt hardop artiest
          en titel en tikt daarna eerlijk in of het klopte.
        </p>

        <div className="quiz-join">
          {qr ? <img src={qr} alt={`QR-code naar ${link}`} /> : <span className="quiz-qr-empty" />}
          <div>
            <div className="quiz-kicker">Doe mee</div>
            <div className="quiz-code">{code}</div>
            <small>Scan de QR-code of ga naar {link.replace('https://', '')}</small>
            {!connected && <small className="quiz-error">Verbinden…</small>}
          </div>
        </div>

        <h2>Spelers</h2>
        <div className="quiz-player">
          <span className="quiz-dot" style={{ background: live.COLORS[0] }} />
          <input className="quiz-input" aria-label="Jouw naam" value={myName} onChange={(e) => setMyName(e.target.value)} />
        </div>
        {known
          .filter((p) => online[p.id])
          .map((p) => (
            <div className="quiz-player" key={p.id}>
              <span className="quiz-dot" style={{ background: players.find((x) => x.id === p.id)?.color }} />
              <span className="quiz-name">{p.name}</span>
            </div>
          ))}
        {!Object.keys(online).length && <p className="quiz-hint">Nog niemand verbonden.</p>}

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
    const iAmOut = out.includes(HOST);
    body = (
      <div className="quiz-panel">
        <div className="quiz-status">
          <span>
            Ronde {round + 1}/{tracks.length}
          </span>
          <span>{phase === 'listen' ? `${left} s` : 'Gepauzeerd'}</span>
        </div>
        {phase === 'listen' ? (
          <button
            className={`quiz-bigbuzz${iAmOut ? ' out' : ''}`}
            style={{ background: me.color }}
            onPointerDown={() => buzz(HOST)}
            disabled={iAmOut}
          >
            {iAmOut ? 'Deze ronde klaar' : 'BUZZ'}
          </button>
        ) : (
          <div className="quiz-bigbuzz on" style={{ background: players.find((p) => p.id === buzzer)?.color }}>
            <span>{nameOf(buzzer)}</span>
            <small>zegt het hardop… {ansLeft}</small>
          </div>
        )}
        {phase === 'answer' && (
          <button className="quiz-main" onClick={() => setPhase('judge')}>
            Toon antwoord
          </button>
        )}
        {last && <p className="quiz-hint">{last}</p>}
      </div>
    );
  } else if (phase === 'judge') {
    body = (
      <div className="quiz-panel">
        <p className="quiz-hint">
          <b>{nameOf(buzzer)}</b> keurt op zijn telefoon. Je kunt het hier ook doen.
        </p>
        {answerCard}
        <div className="quiz-judge">
          <button onClick={() => judge(HOST, 2)}>Artiest én titel · +2</button>
          <button onClick={() => judge(HOST, 1)}>Eén van de twee · +1</button>
          <button className="bad" onClick={() => judge(HOST, -1)}>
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
        <div className="quiz-title">{ranking[0]?.name}</div>
        {scoreList}
        <button className="quiz-main" onClick={() => setPhase('lobby')}>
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
      {phase === 'lobby' && (
        <div className="quiz-foot">
          <button className="quiz-main" disabled={!playlist} onClick={() => void start()}>
            Start quiz
          </button>
        </div>
      )}
    </div>
  );
}
