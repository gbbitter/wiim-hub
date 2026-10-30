import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { store } from './lib/store';
import './styles.css';

// Deellink van een ander toestel (…/?cid=…): Spotify Client ID overnemen.
try {
  const url = new URL(window.location.href);
  const cid = url.searchParams.get('cid');
  if (cid && /^[0-9a-f]{32}$/i.test(cid)) {
    store.saveSettings({ spotifyClientId: cid });
    url.searchParams.delete('cid');
    window.history.replaceState({}, '', url.pathname + url.search);
  }
} catch {
  /* geen deellink */
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
