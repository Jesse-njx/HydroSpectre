import clsx from 'clsx'
import type { JobEvent } from '../lib/api'

const STAGES = ['validating', 'solving', 'rendering', 'complete'] as const

/** Shows the real job stages streamed from the API (no client-side fake progress). */
export function JobProgress({ events, transport, onCancel, title }: { events: JobEvent[]; transport: string | null; onCancel?: () => void; title: string }) {
  const last = events[events.length - 1]
  const status = last?.status ?? 'queued'
  const reached = new Set(events.map((e) => e.stage))
  const progress = last?.progress ?? 0
  return (
    <div className="glass w-[340px] max-w-[calc(100vw-24px)] p-3" role="status" aria-live="polite" data-testid="job-progress">
      <div className="flex items-center justify-between">
        <span className="eyebrow">{title}</span>
        <span className="num text-[10px] text-[var(--hs-faint)]">via {transport ?? '...'}</span>
      </div>
      <ol className="mt-2 flex items-center gap-1">
        {STAGES.map((s) => {
          const active = last?.stage === s && status === 'running'
          const done = reached.has(s) && !active
          return (
            <li key={s} className="flex-1">
              <div className={clsx('h-1 rounded-full', done ? 'bg-cyan-400' : active ? 'animate-pulse bg-cyan-300/70' : 'bg-white/10')} />
              <div className={clsx('mt-1 text-[10px] capitalize', done || active ? 'text-cyan-200' : 'text-[var(--hs-faint)]')}>{s}</div>
            </li>
          )
        })}
      </ol>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs">
        <span className="truncate text-[var(--hs-dim)]">{last?.message ?? 'Submitting job...'}</span>
        <span className="num">{Math.round(progress * 100)}%</span>
      </div>
      {status === 'failed' && <p className="mt-2 text-xs text-rose-300">Job failed. Adjust parameters and try again.</p>}
      {status === 'cancelled' && <p className="mt-2 text-xs text-amber-300">Job cancelled.</p>}
      {onCancel && ['queued', 'running'].includes(status) && (
        <button className="btn mt-2 !py-1 text-xs" onClick={onCancel}>
          Cancel job
        </button>
      )}
    </div>
  )
}
