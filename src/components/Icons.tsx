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

const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function PlusIcon() {
  return (
    <svg {...base} className="icon">
      <path d="M12 5v14M5 12h14" {...line} strokeWidth={2} />
    </svg>
  );
}

export function PersonIcon() {
  return (
    <svg {...base} className="icon">
      <circle cx="12" cy="8.5" r="3.8" {...line} />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" {...line} />
    </svg>
  );
}

export function DiscIcon() {
  return (
    <svg {...base} className="icon">
      <circle cx="12" cy="12" r="8.5" {...line} />
      <circle cx="12" cy="12" r="2.2" {...line} />
    </svg>
  );
}
