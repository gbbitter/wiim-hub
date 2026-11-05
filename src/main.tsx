import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Buzzer } from './components/Buzzer';
import { store } from './lib/store';
import './styles.css';

// Deellink van een ander toestel (…/?cid=…): Spotify Client ID overnemen.
try {
  const url = new URL(window.location.href);
  const cid = url.searchParams.get('cid');
  if (cid && /^[0-9a-f]{32}$/i.test(cid)) {
    store.saveSettings({ spotifyClientId: cid });
  }
  const audd = url.searchParams.get('audd');
  if (audd && /^[0-9a-z]{16,64}$/i.test(audd)) store.saveSettings({ auddToken: audd });
  if (cid || audd) {
    url.searchParams.delete('cid');
    url.searchParams.delete('audd');
    window.history.replaceState({}, '', url.pathname + url.search);
  }
} catch {
  /* geen deellink */
}

// Gast bij de muziekquiz (…/?buzz=CODE): alleen de buzzer, niet de hele app.
const buzz = new URLSearchParams(window.location.search).get('buzz')?.toUpperCase();

createRoot(document.getElementById('root')!).render(
  <StrictMode>{buzz && /^[A-Z]{4}$/.test(buzz) ? <Buzzer code={buzz} /> : <App />}</StrictMode>,
);
