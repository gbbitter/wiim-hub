import { useEffect, useState } from 'react';
import type { Station } from '../lib/store';

/*
 * Zenderlogo met automatische terugval, zonder dat je zelf iets hoeft toe te voegen:
 * 1. het logo uit de radiodatabase (altijd via https, anders blokkeert de app het)
 * 2. het icoon van de website van de zender
 * 3. de beginletters van de zender, zoals 'PR' voor Pinguin Radio
 */

export const https = (url?: string) => (url ? url.replace(/^http:\/\//i, 'https://') : undefined);

export function siteIcon(homepage?: string) {
  if (!homepage) return undefined;
  try {
    const host = new URL(homepage.startsWith('http') ? homepage : `https://${homepage}`).hostname;
    return `https://icons.duckduckgo.com/ip3/${host}.ico`;
  } catch {
    return undefined;
  }
}

export function monogram(name: string) {
  return (
    name
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '≋'
  );
}

/** De mogelijke logo-adressen voor een zender, beste eerst. */
export function logoSources(s: { logo?: string; homepage?: string }): string[] {
  return [https(s.logo), siteIcon(s.homepage)].filter((x): x is string => !!x);
}

/** Toont de eerste afbeelding die laadt; anders de beginletters. */
export function Img({ srcs, name, className }: { srcs: (string | undefined)[]; name: string; className: string }) {
  const list = srcs.filter((x): x is string => !!x);
  const key = list.join('|');
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [key]);
  const src = list[i];
  return src ? (
    <img className={className} src={src} alt="" loading="lazy" onError={() => setI((n) => n + 1)} />
  ) : (
    <span className={`${className} blank mono`} aria-hidden>
      {monogram(name)}
    </span>
  );
}

export function StationLogo({ station, className }: { station: Station & { kind: 'radio' }; className: string }) {
  return <Img srcs={logoSources(station)} name={station.name} className={className} />;
}
