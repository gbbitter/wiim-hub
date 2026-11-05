/** Kleine lijniconen in plaats van tekens als ♥ en ⌄ (die rekken per lettertype uit). */
const base = { viewBox: '0 0 24 24', width: '1em', height: '1em', 'aria-hidden': true } as const;

export function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg {...base} className="icon">
      <path
        d="M12 20.3 4.6 13.1A4.9 4.9 0 0 1 12 6.7a4.9 4.9 0 0 1 7.4 6.4Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ChevronDownIcon() {
  return (
    <svg {...base} className="icon">
      <path d="m6 9.5 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RemoveIcon() {
  return (
    <svg {...base} className="icon">
      <path d="M6.5 12h11" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}
