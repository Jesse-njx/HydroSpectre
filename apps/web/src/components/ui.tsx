import clsx from 'clsx'
import type { ReactNode } from 'react'

export type DataKind = 'measured' | 'derived' | 'simulated' | 'cached' | 'illustrative' | 'live' | 'workspace'
const KIND_CLASS: Record<DataKind, string> = {
  measured: 'badge-measured',
  derived: 'badge-derived',
  simulated: 'badge-sim',
  cached: 'badge-cached',
  illustrative: 'badge-illustrative',
  live: 'badge-live',
  workspace: 'badge-workspace',
}
const KIND_LABEL: Record<DataKind, string> = {
  measured: 'Measured',
  derived: 'Derived',
  simulated: 'Simulated',
  cached: 'Cached snapshot',
  illustrative: 'Illustrative',
  live: 'Live external (model)',
  workspace: 'Workspace record',
}

export function Badge({ kind, children, title }: { kind: DataKind; children?: ReactNode; title?: string }) {
  return (
    <span className={clsx('chip', KIND_CLASS[kind])} title={title}>
      {children ?? KIND_LABEL[kind]}
    </span>
  )
}

/**
 * Provenance badge with its long explanation in a popover (hover or keyboard focus). The short signal
 * (Measured / Derived / Simulated ...) stays visible; the "how it is computed" text no longer fills the card.
 */
export function ProvBadge({ kind, how, children, testId }: { kind: DataKind; how: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <span className="hs-prov" data-testid={testId}>
      <button
        type="button"
        className={clsx('chip cursor-help', KIND_CLASS[kind])}
        aria-label={`${typeof children === 'string' ? children : KIND_LABEL[kind]}: how this is computed`}
        onClick={(e) => (e.preventDefault(), e.stopPropagation())}
      >
        {children ?? KIND_LABEL[kind]}
        <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" className="opacity-70">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M12 11v6M12 7.5v.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>
      <span className="hs-prov-pop" role="tooltip">
        {how}
      </span>
    </span>
  )
}

/** "About this data": the full provenance / limitations text for a view, collapsed by default. */
export function AboutData({ children, className, label = 'About this data' }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <details className={clsx('group text-[11px] text-[var(--hs-faint)]', className)} data-testid="about-data">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 hover:text-white [&::-webkit-details-marker]:hidden">
        <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" className="transition-transform group-open:rotate-90">
          <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        {label}
      </summary>
      <div className="mt-1.5 space-y-1.5 leading-relaxed text-[var(--hs-dim)]">{children}</div>
    </details>
  )
}

export function Panel({ className, children, ...rest }: React.ComponentProps<'div'>) {
  return (
    <div className={clsx('glass', className)} {...rest}>
      {children}
    </div>
  )
}

const paths: Record<string, ReactNode> = {
  play: <path d="M7 5l12 7-12 7z" fill="currentColor" />,
  pause: (
    <g fill="currentColor">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </g>
  ),
  stepf: <path d="M6 5l9 7-9 7zM17 5h2v14h-2z" fill="currentColor" />,
  stepb: <path d="M18 5L9 12l9 7zM5 5h2v14H5z" fill="currentColor" />,
  layers: <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />,
  sliders: <path d="M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" />,
  mic: <path d="M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
  send: <path d="M4 12l16-8-6 16-3-7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />,
  close: <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" strokeWidth="1.8" />,
  target: (
    <g fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 1v4M12 19v4M1 12h4M19 12h4" />
    </g>
  ),
  speaker: <path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />,
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
  spark: <path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z" fill="currentColor" />,
  info: (
    <g fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.5" strokeLinecap="round" />
    </g>
  ),
}

export function Icon({ name, size = 16, className }: { name: keyof typeof paths | string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="hsg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#22D3EE" />
          <stop offset="1" stopColor="#3B82F6" />
        </linearGradient>
      </defs>
      <path d="M32 6c10 13 17 23 17 33a17 17 0 0 1-34 0C15 29 22 19 32 6z" fill="none" stroke="url(#hsg)" strokeWidth="4" />
      <path d="M21 41c4 3.5 8 3.5 11 0s7-3.5 11 0" fill="none" stroke="#22D3EE" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="32" cy="30" r="3" fill="#F59E0B" />
    </svg>
  )
}

export function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a'
  return v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

export function pct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a'
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`
}

export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Something went wrong.'
  return (
    <div role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">
      {msg}
      {onRetry && (
        <button className="btn ml-3 !py-1" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
