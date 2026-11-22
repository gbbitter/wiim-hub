/**
 * Pinguin Scouts-vondsten (alleen voor Vrienden van Pinguin). Inloggen vanuit de app kan niet (Pinguin eist reCAPTCHA),
 * dus we tonen hun eigen vriendenpagina in een BitterFM-venster. Daar log je één keer in; de webview onthoudt dat.
 */
export const VONDSTEN_URL = 'https://pinguinradio.com/vrienden';

export function Vondsten({ onClose }: { onClose: () => void }) {
  return (
    <div className="quiz vondsten" role="dialog" aria-label="Pinguin-vondsten">
      <div className="vondsten-kop">
        <h1>Vondsten</h1>
        <button className="quiz-close" aria-label="Sluiten" onClick={onClose}>
          ×
        </button>
      </div>
      <iframe className="vondsten-frame" src={VONDSTEN_URL} title="Pinguin Radio vrienden" allow="autoplay; encrypted-media" />
    </div>
  );
}
