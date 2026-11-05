import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import type { CSSProperties } from 'react';

/*
 * Realtime voor de muziekquiz: buzzers op ieders eigen telefoon.
 * Alleen Supabase Realtime Broadcast + Presence (geen tabellen). Het project is dat van de agenda-app;
 * de publishable key hoort in een app te staan en geeft geen toegang tot data.
 */
const URL = 'https://hqzvbaojucdmzkbjsmcv.supabase.co';
const KEY = 'sb_publishable_W8xM9PQoQmuHKthiZeNNBg_NR_1Ser4';

/** Waar gasten heen gaan (ook als de quiz in de Android-app draait). */
export const BUZZ_BASE = 'https://radio.gijsbitter.nl/';

let client: ReturnType<typeof createClient> | null = null;
const sb = () => (client ??= createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } }));

export function roomChannel(code: string, presenceKey: string): RealtimeChannel {
  return sb().channel(`bitterfm-quiz-${code}`, {
    config: { broadcast: { self: false, ack: false }, presence: { key: presenceKey } },
  });
}

export function closeChannel(ch: RealtimeChannel) {
  void sb().removeChannel(ch);
}

export function newCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

export type LivePhase = 'lobby' | 'loading' | 'listen' | 'answer' | 'judge' | 'reveal' | 'end';

export interface LivePlayer {
  id: string;
  name: string;
  score: number;
  color: string;
}

/** Wat de quizleider na elke wijziging naar alle telefoons stuurt. */
export interface LiveState {
  phase: LivePhase;
  round: number;
  total: number;
  left: number;
  ansLeft: number;
  buzzer: string | null;
  out: string[];
  players: LivePlayer[];
  last: string;
  /** Alleen gevuld zodra het antwoord in beeld mag. */
  answer: { title: string; artist: string } | null;
}

export const COLORS = ['#ff5b1f', '#3fa7ff', '#5bd16b', '#ffb23f', '#c77dff', '#ff6fa5', '#4fc3c0', '#e0e0e0'];

/** Kleur van een buzzerknop als CSS-variabele (--c). */
export const cvar = (c?: string) => ({ '--c': c ?? '#ffb23f' }) as CSSProperties;
