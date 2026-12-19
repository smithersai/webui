/** Shared Tailwind classes for React and the unbundled browser module. */
export const ui = {
  button:
    'inline-flex min-h-[var(--sm-target)] max-w-full items-center justify-center gap-2 ' +
    'rounded-[var(--sm-control)] px-4 py-2 text-center text-sm font-medium leading-5 [overflow-wrap:anywhere] ' +
    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ' +
    'focus-visible:outline-[color:var(--sm-focus)] motion-safe:transition-colors motion-safe:duration-150 ' +
    'disabled:cursor-not-allowed disabled:opacity-60',
  buttons: {
    primary:
      'bg-[var(--sm-brand)] text-[color:var(--sm-onBrand)] shadow-sm ' +
      'enabled:hover:underline enabled:active:shadow-inner',
    secondary:
      'border border-[color:var(--sm-rule)] bg-[var(--sm-surface)] text-[color:var(--sm-ink)] ' +
      'enabled:hover:bg-[var(--sm-wash)] enabled:active:bg-[var(--sm-line)]',
    ghost:
      'bg-transparent text-[color:var(--sm-ink)] enabled:hover:bg-[var(--sm-wash)] enabled:active:bg-[var(--sm-line)]',
  },
  card:
    'min-w-0 rounded-[var(--sm-card)] border border-[color:var(--sm-line)] bg-[var(--sm-surface)] ' +
    'text-[color:var(--sm-ink)] p-4 shadow-sm [overflow-wrap:anywhere] sm:p-6',
  badge:
    'inline-flex max-w-full items-center rounded-full bg-[var(--sm-wash)] px-2.5 py-0.5 text-xs font-medium ' +
    'leading-5 [overflow-wrap:anywhere]',
  badges: {
    info: 'text-[color:var(--sm-ran)]',
    success: 'text-[color:var(--sm-success)]',
    warn: 'text-[color:var(--sm-warning)]',
    error: 'text-[color:var(--sm-danger)]',
    neutral: 'text-[color:var(--sm-muted)]',
  },
} as const
