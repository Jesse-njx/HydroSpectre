import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import type { Comparison, Run } from '../lib/api'
import { useComparison, useRun, useRuns } from '../lib/queries'
import { useApp } from '../lib/store'
import { useDemo, type DemoSignal } from '../lib/demo'
import { fmt, Icon, pct } from './ui'

interface Ctx {
  path: string
  q: URLSearchParams
  playing: boolean
  commanderOpen: boolean
  seed: Run | undefined
  run: Run | undefined
  cmp: Comparison | undefined
  since: (s: DemoSignal) => boolean
}

interface Step {
  id: string
  title: string
  body: (c: Ctx) => ReactNode
  /** CSS selectors of the element(s) the user should click next (highlighted, never clicked for them). */
  target?: string
  place: 'home' | 'mission' | 'studio' | 'brief'
  /** Real-event check: true advances one step, a number jumps to that step index. */
  done?: (c: Ctx) => boolean | number
  after?: (c: Ctx) => string
  action?: { label: string; when: (c: Ctx) => boolean; run: (nav: (to: string) => void) => void }
}

const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-white">{children}</b>

const inStudioWithCmp = (c: Ctx) => c.path === '/interventions' && !!c.q.get('cmp')

export const STEPS: Step[] = [
  {
    id: 'console',
    title: 'Operator console',
    place: 'home',
    target: '[data-testid="console-open-mission"]',
    body: (c) =>
      c.path === '/home' ? (
        <>
          Every KPI on this console is computed from the database; the badge on each card shows how. The list on the right is what needs attention, and each row opens its detail page. Click <B>Open Mission Control</B>.
        </>
      ) : (
        <>The demo starts on the operator console.</>
      ),
    action: { label: 'Go to the console', when: (c) => c.path !== '/home' && c.path !== '/mission', run: (nav) => nav('/home') },
    done: (c) => c.path === '/mission' && !c.q.get('run'),
    after: () => 'Mission Control opened on the precomputed baseline run (seed 42), at its final frame T+72h.',
  },
  {
    id: 'play',
    title: 'Play the solver output',
    place: 'mission',
    target: '[data-testid="play"]',
    body: () => (
      <>
        Press <B>Play</B> (or Space). The plume is the server solver's stored output, interpolated between its 2-hour frames, not an animation.
      </>
    ),
    done: (c) => c.path === '/mission' && c.playing,
    after: () => 'Playback restarted from T+0 with frames streamed from the API.',
  },
  {
    id: 'wind',
    title: 'Change one input',
    place: 'mission',
    target: '[data-testid="wind-dir"], [data-testid="run-sim"], [data-testid="toggle-params"][aria-pressed="false"]',
    body: () => (
      <>
        In <B>Scenario parameters</B> set <B>Wind from</B> to <B>270</B> (or press <B>Use live wind</B>), then press <B>Apply &amp; run simulation</B>.
      </>
    ),
    action: {
      label: 'Fill in 270 for me',
      when: (c) => c.path === '/mission',
      run: () => useApp.getState().setPendingOverrides({ wind_direction_deg: 270 }),
    },
    done: (c) => c.path === '/mission' && !!c.q.get('job') && !!c.q.get('run') && c.q.get('run') !== c.seed?.id,
    after: (c) => `POST /simulations returned 202; job ${c.q.get('job')?.slice(0, 8)} is queued on the server.`,
  },
  {
    id: 'solve',
    title: 'The real solver runs',
    place: 'mission',
    body: (c) =>
      c.run?.status === 'failed' ? (
        <span className="text-rose-200">The job failed on the server. Press Re-run simulation to try again.</span>
      ) : (
        <>The stage list (validating, solving, rendering) streams from the server over SSE. Wait for it to finish; the new run then plays automatically.</>
      ),
    done: (c) => !!c.run && c.run.id === c.q.get('run') && !c.run.is_seed && c.run.status === 'succeeded',
    after: (c) =>
      `New run finished: peak affected area ${fmt(c.run?.stats?.peak_affected_area_km2, 0)} km2 vs ${fmt(c.seed?.stats?.peak_affected_area_km2, 0)} km2 for the baseline. Different input, different result.`,
  },
  {
    id: 'commander',
    title: 'Ask the AI Commander',
    place: 'mission',
    target: '[data-testid="open-commander"], [data-testid="preset-compare"]',
    body: () => (
      <>
        Open <B>AI Commander</B> and click the preset <B>Compare a 30% source reduction against the baseline</B>. The label on the reply says which engine answered.
      </>
    ),
    done: (c) => (inStudioWithCmp(c) ? 6 : c.since('commander-plan')),
    after: () => 'The Commander returned a validated tool plan. Nothing has run yet.',
  },
  {
    id: 'execute',
    title: 'Approve the plan',
    place: 'mission',
    target: '[data-testid="execute-plan"]',
    body: () => (
      <>
        Jobs never start on their own. Check the plan, then press <B>Execute</B> to approve it.
      </>
    ),
    done: (c) => inStudioWithCmp(c),
    after: () => 'Comparison submitted: baseline and intervention share the same seed, weather and threshold.',
  },
  {
    id: 'compare',
    title: 'Two runs, same conditions',
    place: 'studio',
    body: (c) =>
      c.cmp?.status === 'failed' ? (
        <span className="text-rose-200">The comparison failed on the server. Press Run comparison to try again.</span>
      ) : (
        <>The server is solving the baseline and the intervention. Both maps then play in sync on the same colour scale.</>
      ),
    done: (c) => inStudioWithCmp(c) && c.cmp?.status === 'succeeded' && !!c.cmp.result.summary,
    after: (c) => `Comparison finished: mass proxy ${pct(c.cmp?.result.summary?.final_mass_pct_change)} at T+${c.cmp?.result.summary?.final_time_h}h (computed from both runs).`,
  },
  {
    id: 'diff',
    title: 'See where it changed',
    place: 'studio',
    target: '[data-testid="toggle-diff"]',
    body: () => (
      <>
        Turn on <B>Difference overlay</B>. The model is linear in the sources, so a 30% cut of every load gives exactly -30% mass: that is the honest answer, not a discovery.
      </>
    ),
    done: (c) => c.since('diff-on'),
    after: () => 'The right map now shows intervention minus baseline per cell (blue = less).',
  },
  {
    id: 'brief',
    title: 'Hand it to your boss',
    place: 'studio',
    target: '[data-testid="open-brief"]',
    body: () => (
      <>
        Press <B>Decision brief</B> for a one-page printable report built from these two runs.
      </>
    ),
    done: (c) => c.path === '/brief' && c.since('brief-ready'),
    after: () => 'The brief was generated on the server from the stored results; download or print it.',
  },
  {
    id: 'end',
    title: 'That is the demo',
    place: 'brief',
    body: () => (
      <>
        Every number you saw came from the solver or the cached observations. Also try <B>3D</B> in Mission Control and <B>Use live wind</B> in the parameters.
      </>
    ),
  },
]

function useWide() {
  const q = '(min-width: 768px)'
  const [wide, setWide] = useState(() => window.matchMedia?.(q).matches ?? true)
  useEffect(() => {
    const m = window.matchMedia?.(q)
    if (!m) return
    const h = (e: MediaQueryListEvent) => setWide(e.matches)
    m.addEventListener('change', h)
    return () => m.removeEventListener('change', h)
  }, [])
  return wide
}

/**
 * Live demo guide. It is laid out IN FLOW (never floating over the app), so it cannot cover what it explains:
 * - desktop, expanded: a 300 px column docked on the right of the page content (the content area shrinks);
 * - collapsed (any width): a slim bar under the content with the step title, Back / Next and Expand;
 * - phone: the same bar acts as a bottom sheet, collapsed by default.
 * "Hide guide" removes it until "Guide" is pressed in the header; the demo keeps tracking real events meanwhile.
 * Shell passes the two slots it renders into.
 */
export function Coach({ asideSlot, barSlot }: { asideSlot: HTMLElement | null; barSlot: HTMLElement | null }) {
  const { active, step, minimized, hidden, lastEvent, stepStartedAt, signals, goto, stop, start, setMinimized, setHidden } = useDemo()
  const loc = useLocation()
  const nav = useNavigate()
  const wide = useWide()
  const q = useMemo(() => new URLSearchParams(loc.search), [loc.search])
  const playing = useApp((s) => s.playing)
  const commanderOpen = useApp((s) => s.commanderOpen)
  const runs = useRuns(active)
  const run = useRun(active ? q.get('run') : null)
  const cmp = useComparison(active ? q.get('cmp') : null)
  const s = STEPS[Math.min(step, STEPS.length - 1)]
  const ctx: Ctx = {
    path: loc.pathname,
    q,
    playing,
    commanderOpen,
    seed: runs.data?.find((r) => r.is_seed),
    run: run.data,
    cmp: cmp.data,
    since: (k) => (signals[k] ?? 0) >= stepStartedAt,
  }

  // advance on real events only (also while the guide is hidden or collapsed)
  const verdict = active && s.done ? s.done(ctx) : false
  useEffect(() => {
    if (!active || verdict === false) return
    const next = typeof verdict === 'number' ? verdict : step + 1
    goto(Math.min(next, STEPS.length - 1), s.after?.(ctx) ?? null)
    // ctx is derived from the dependencies below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, verdict, step])

  // highlight what to click next (the coach never clicks for the user)
  const highlight = active && !hidden && s.target
  useEffect(() => {
    if (!highlight) return
    const mark = () => {
      document.querySelectorAll('.hs-coach-target').forEach((e) => e.classList.remove('hs-coach-target'))
      document.querySelectorAll(s.target!).forEach((e) => e.classList.add('hs-coach-target'))
    }
    mark()
    const t = window.setInterval(mark, 400)
    return () => {
      window.clearInterval(t)
      document.querySelectorAll('.hs-coach-target').forEach((e) => e.classList.remove('hs-coach-target'))
    }
  }, [highlight, s.target])

  // tell fixed overlays (AI Commander drawer) how much room the docked guide takes, so they sit beside it
  const docked = active && !hidden && wide && !minimized
  const barShown = active && !hidden && (!wide || minimized)
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--hs-coach-right', docked ? '300px' : '0px')
    const el = barRef.current
    if (!barShown || !el) {
      root.style.setProperty('--hs-coach-bottom', '0px')
      return
    }
    const ro = new ResizeObserver(() => root.style.setProperty('--hs-coach-bottom', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => {
      ro.disconnect()
      root.style.setProperty('--hs-coach-bottom', '0px')
    }
  }, [docked, barShown, step])
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty('--hs-coach-right')
      document.documentElement.style.removeProperty('--hs-coach-bottom')
    },
    [],
  )

  if (!active || hidden) return null
  const n = STEPS.length
  const last = step === n - 1
  const action = s.action && s.action.when(ctx) ? s.action : null

  const nextBack = (
    <span className="flex items-center gap-1">
      <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => goto(step - 1)} disabled={step === 0} aria-label="Previous step" data-testid="coach-back">
        Back
      </button>
      {last ? (
        <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => (start(), nav('/home'))} data-testid="coach-restart">
          Restart
        </button>
      ) : (
        <button className="btn !px-2 !py-0.5 text-[11px]" onClick={() => goto(step + 1)} aria-label="Skip to next step" data-testid="coach-skip">
          Next
        </button>
      )}
    </span>
  )

  if (barShown) {
    if (!barSlot) return null
    const expandedSheet = !wide && !minimized
    return createPortal(
      <div
        ref={barRef}
        className="border-t border-cyan-400/30 bg-[rgba(5,12,24,0.96)] text-sm"
        role="status"
        aria-live="polite"
        aria-label="Live demo guide"
        data-testid="coach"
        data-step={s.id}
        data-mode={expandedSheet ? 'sheet' : 'bar'}
      >
        <div className="flex h-11 items-center gap-2 px-3">
          <span className="num shrink-0 rounded bg-cyan-400/15 px-1.5 py-0.5 text-[11px] text-cyan-200">
            {step + 1}/{n}
          </span>
          <button
            className="min-w-0 flex-1 truncate text-left text-[13px] font-medium hover:text-cyan-200"
            onClick={() => setMinimized(!minimized)}
            aria-expanded={!minimized}
            title={minimized ? 'Show the step details' : 'Collapse'}
          >
            {s.title}
          </button>
          {nextBack}
          <button className="btn !p-1" onClick={() => setMinimized(!minimized)} aria-label={minimized ? 'Expand demo guide' : 'Minimise demo guide'} data-testid={minimized ? 'coach-expand' : 'coach-collapse'}>
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: minimized ? 'none' : 'rotate(180deg)' }}>
              <path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
          <button className="btn !p-1" onClick={() => setHidden(true)} aria-label="Hide guide" title="Hide guide (bring it back with Guide in the header)" data-testid="coach-close">
            <Icon name="close" size={12} />
          </button>
        </div>
        {expandedSheet && (
          <div className="max-h-[34vh] overflow-y-auto px-3 pb-3">
            <CoachBody s={s} ctx={ctx} lastEvent={lastEvent} action={action} nav={nav} />
          </div>
        )}
      </div>,
      barSlot,
    )
  }

  if (!asideSlot) return null
  return createPortal(
    <aside
      className="flex h-full w-[300px] flex-col border-l border-cyan-400/25 bg-[rgba(5,12,24,0.94)] text-sm"
      role="status"
      aria-live="polite"
      aria-label="Live demo guide"
      data-testid="coach"
      data-step={s.id}
      data-mode="docked"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--hs-line)] px-3 py-2">
        <div className="eyebrow text-cyan-300">
          Live demo - step {step + 1} of {n}
        </div>
        <div className="flex items-center gap-1">
          <button className="btn !p-1" onClick={() => setMinimized(true)} aria-label="Minimise demo guide" title="Collapse to a slim bar" data-testid="coach-collapse">
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
          <button className="btn !p-1" onClick={() => setHidden(true)} aria-label="Hide guide" title="Hide guide (bring it back with Guide in the header)" data-testid="coach-close">
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>
      <div className="flex gap-0.5 px-3 pt-2" aria-hidden="true">
        {STEPS.map((x, i) => (
          <span key={x.id} className={clsx('h-1 flex-1 rounded-full', i < step ? 'bg-cyan-400/70' : i === step ? 'bg-cyan-300' : 'bg-white/10')} />
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <CoachBody s={s} ctx={ctx} lastEvent={lastEvent} action={action} nav={nav} />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-[var(--hs-line)] px-3 py-2 text-[11px] text-[var(--hs-faint)]">
        {last ? (
          <button className="hover:text-white" onClick={stop}>
            Finish demo
          </button>
        ) : (
          <span>Advances on real app events.</span>
        )}
        {nextBack}
      </div>
    </aside>,
    asideSlot,
  )
}

function CoachBody({ s, ctx, lastEvent, action, nav }: { s: Step; ctx: Ctx; lastEvent: string | null; action: Step['action'] | null; nav: (to: string) => void }) {
  return (
    <>
      {lastEvent && (
        <p className="mb-2 rounded-md bg-emerald-400/10 px-2 py-1 text-[12px] text-emerald-200" data-testid="coach-last-event">
          <span className="text-[10px] uppercase tracking-wider text-emerald-300/80">Just happened: </span>
          {lastEvent}
        </p>
      )}
      <h3 className="font-[family-name:var(--font-display)] text-[15px] font-semibold">{s.title}</h3>
      <p className="mt-0.5 text-[13px] leading-snug text-[var(--hs-dim)]">{s.body(ctx)}</p>
      {action && (
        <button className="btn mt-2 !py-1 text-xs" onClick={() => action.run(nav)} data-testid="coach-action">
          {action.label}
        </button>
      )}
    </>
  )
}
