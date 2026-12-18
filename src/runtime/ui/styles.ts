/** Shared Tailwind classes for React and the unbundled browser module. */
export const ui = {
  button:
    'inline-flex min-h-10 max-w-full items-center justify-center gap-2 rounded-md px-4 py-2 ' +
    'text-center text-sm font-medium leading-5 [overflow-wrap:anywhere] ' +
    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 ' +
    'motion-safe:transition-colors motion-safe:duration-150 disabled:cursor-not-allowed disabled:opacity-60',
  buttons: {
    primary: 'bg-slate-900 text-white shadow-sm enabled:hover:bg-slate-700 enabled:active:bg-slate-950',
    secondary: 'bg-slate-100 text-slate-900 enabled:hover:bg-slate-200 enabled:active:bg-slate-300',
    ghost: 'bg-transparent text-slate-900 enabled:hover:bg-slate-100 enabled:active:bg-slate-200',
  },
  card: 'min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm [overflow-wrap:anywhere] sm:p-6',
  badge:
    'inline-flex max-w-full items-center rounded-full px-2.5 py-0.5 text-xs font-medium ' +
    'leading-5 [overflow-wrap:anywhere]',
  badges: {
    info: 'bg-sky-100 text-sky-800',
    success: 'bg-emerald-100 text-emerald-800',
    warn: 'bg-amber-100 text-amber-900',
    error: 'bg-rose-100 text-rose-800',
    neutral: 'bg-slate-100 text-slate-700',
  },
} as const
