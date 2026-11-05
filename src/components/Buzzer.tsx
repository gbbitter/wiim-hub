import { useEffect, useRef, useState } from 'react';
import * as live from '../lib/live';

/*
 * Gastscherm van de muziekquiz: radio.gijsbitter.nl/?buzz=CODE.
 * Eén grote knop; de quizleider (Quiz.tsx) beslist wie het eerst was en stuurt de stand.
 */

const NAME_KEY = 'bitterfm.buzz.name';
const ID_KEY = 'bitterfm.buzz.id';

function store(key: string, fallback: () => string): string {
  try {
    const v = localStorage.getItem(key);
    if (v) return v;
    const n = fallback();
    localStorage.setItem(key, n);
    return n;
  } catch {
    return fallback();
  }
}

export function Buzzer({ code }: { code: string }) {
  const id = useRef(store(ID_KEY, () => Math.random().toString(36).slice(2, 10))).current;
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [joined, setJoined] = useState(false);
  const [connected, setConnected] = useState(false);
  const [st, setSt] = useState<live.LiveState | null>(null);
  const chRef = useRef<ReturnType<typeof live.roomChannel> | null>(null);

  useEffect(() => {
    if (!joined) return;
    const ch = live.roomChannel(code, id);
    chRef.current = ch;
    ch.on('broadcast', { event: 'state' }, ({ payload }) => setSt(payload as live.LiveState)).subscribe((s) => {
      setConnected(s === 'SUBSCRIBED');
      if (s === 'SUBSCRIBED') {
        void ch.track({ id, name });
        void ch.send({ type: 'broadcast', event: 'hello', payload: {} });
      }
    });
    return () => {
      chRef.current = null;
      live.closeChannel(ch);
    };
  }, [joined, code, id, name]);

  const send = (event: string, payload: Record<string, unknown>) =>
    void chRef.current?.send({ type: 'broadcast', event, payload: { id, ...payload } });

  const join = () => {
    const n = name.trim().slice(0, 20);
    if (!n) return;
    setName(n);
    try {
      localStorage.setItem(NAME_KEY, n);
    } catch {
      /* niet erg */
    }
    setJoined(true);
  };

  if (!joined) {
    return (
      <div className="quiz">
        <div className="quiz-panel">
          <h1 style={{ margin: 0 }}>Muziekquiz</h1>
          <p className="quiz-hint">Kamer {code}. Hoe heet je?</p>
          <input
            className="quiz-input"
            autoFocus
            maxLength={20}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && join()}
            aria-label="Je naam"
          />
          <button className="quiz-main" disabled={!name.trim()} onClick={join}>
            Doe mee
          </button>
        </div>
      </div>
    );
  }

  const meP = st?.players.find((p) => p.id === id);
  const color = meP?.color ?? '#ffb23f';
  const buzzerP = st?.players.find((p) => p.id === st.buzzer);
  const answerCard = st?.answer && (
    <div className="quiz-answer">
      <div className="quiz-kicker">Het was</div>
      <div className="quiz-title">{st.answer.title}</div>
      <div className="quiz-artist">{st.answer.artist}</div>
    </div>
  );
  const scoreList = st && (
    <ol className="quiz-scores">
      {[...st.players]
        .sort((a, b) => b.score - a.score)
        .map((p) => (
          <li key={p.id} className={p.id === id ? 'me' : ''}>
            <span className="quiz-dot" style={{ background: p.color }} />
            <span className="quiz-name">{p.name}</span>
            <b>{p.score}</b>
          </li>
        ))}
    </ol>
  );

  let body;
  if (!connected || !st) {
    body = <div className="quiz-center">{connected ? 'Wachten op de quizleider…' : 'Verbinden…'}</div>;
  } else if (st.phase === 'lobby' || st.phase === 'loading') {
    body = (
      <div className="quiz-panel">
        <div className="quiz-kicker">Je doet mee als</div>
        <div className="quiz-title" style={{ color }}>
          {name}
        </div>
        <p className="quiz-hint">{st.phase === 'loading' ? 'Het volgende nummer komt eraan…' : 'Wachten tot de quiz begint.'}</p>
        {scoreList}
      </div>
    );
  } else if (st.phase === 'listen') {
    const isOut = st.out.includes(id);
    body = (
      <div className="quiz-panel">
        <div className="quiz-status">
          <span>
            Ronde {st.round}/{st.total}
          </span>
          <span>{st.left} s</span>
        </div>
        <button
          className={`quiz-bigbuzz${isOut ? ' out' : ''}`}
          style={{ background: color }}
          disabled={isOut}
          onPointerDown={() => {
            send('buzz', {});
            navigator.vibrate?.(60);
          }}
        >
          {isOut ? 'Deze ronde klaar' : 'BUZZ'}
        </button>
        {st.last && <p className="quiz-hint">{st.last}</p>}
      </div>
    );
  } else if (st.phase === 'answer') {
    const mine = st.buzzer === id;
    body = (
      <div className="quiz-panel">
        <div className="quiz-bigbuzz on" style={{ background: buzzerP?.color }}>
          <span>{mine ? 'Jij!' : buzzerP?.name}</span>
          <small>{mine ? `Zeg hardop artiest en titel · ${st.ansLeft}` : `zegt het hardop… ${st.ansLeft}`}</small>
        </div>
      </div>
    );
  } else if (st.phase === 'judge') {
    const mine = st.buzzer === id;
    body = (
      <div className="quiz-panel">
        <p className="quiz-hint">{mine ? 'Had je het goed? Wees eerlijk, iedereen ziet het antwoord.' : `${buzzerP?.name} keurt…`}</p>
        {answerCard}
        {mine && (
          <div className="quiz-judge">
            <button onClick={() => send('judge', { pts: 2 })}>Artiest én titel · +2</button>
            <button onClick={() => send('judge', { pts: 1 })}>Eén van de twee · +1</button>
            <button className="bad" onClick={() => send('judge', { pts: -1 })}>
              Fout · −1
            </button>
          </div>
        )}
      </div>
    );
  } else if (st.phase === 'reveal') {
    body = (
      <div className="quiz-panel">
        <p className="quiz-hint">{st.last}</p>
        {answerCard}
        {scoreList}
      </div>
    );
  } else {
    body = (
      <div className="quiz-panel">
        <div className="quiz-kicker">Winnaar</div>
        <div className="quiz-title">{[...st.players].sort((a, b) => b.score - a.score)[0]?.name}</div>
        {scoreList}
      </div>
    );
  }

  return <div className="quiz">{body}</div>;
}
