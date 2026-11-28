import { useEffect, useMemo, type ReactNode } from 'react'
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
          Every KPI on this console is computed from the database; hover a card to see how. The list on the right is what needs attention, and each row opens its detail page. Click <B>Open Mission Control</B>.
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

// mobile first: on a phone the coach sits where it hides the least (top on the map page, bottom elsewhere)
const PLACE: Record<Step['place'], string> = {
  home: 'bottom-2 md:bottom-4 md:right-4 md:left-auto',
  mission: 'top-[52px] md:top-auto md:bottom-[150px] md:left-1/2 md:right-auto md:-translate-x-1/2',
  studio: 'bottom-2 md:bottom-auto md:top-[64px] md:left-1/2 md:right-auto md:-translate-x-1/2',
  brief: 'bottom-2 md:bottom-4 md:right-4 md:left-auto',
}

export function Coach() {
  const { active, step, minimized, lastEvent, stepStartedAt, signals, goto, stop, start, setMinimized } = useDemo()
  const loc = useLocation()
  const nav = useNavigate()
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

  // advance on real events only
  const verdict = active && s.done ? s.done(ctx) : false
  useEffect(() => {
    if (!active || verdict === false) return
    const next = typeof verdict === 'number' ? verdict : step + 1
    goto(Math.min(next, STEPS.length - 1), s.after?.(ctx) ?? null)
    // ctx is derived from the dependencies below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, verdict, step])

  // highlight what to click next (the coach never clicks for the user)
  useEffect(() => {
    if (!active || !s.target) return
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
  }, [active, s.target])

  if (!active) return null
  const n = STEPS.length
  if (minimized)
    return (
      <button className="btn fixed bottom-4 left-4 z-50 !py-1.5 text-xs shadow-lg" onClick={() => setMinimized(false)} data-testid="coach-expand">
        <Icon name="play" size={12} /> Live demo - step {step + 1}/{n}
      </button>
    )
  const last = step === n - 1
  return (
    <div
      className={clsx(
        'glass fixed left-2 right-2 z-50 max-h-[45vh] overflow-y-auto p-3 text-sm shadow-2xl md:max-h-none md:w-[380px]',
        commanderOpen && (s.place === 'mission' || s.place === 'studio') ? 'top-[52px] md:top-auto md:bottom-[150px] md:left-4 md:right-auto' : PLACE[s.place],
        'border-cyan-400/40',
      )}
      role="status"
      aria-live="polite"
      aria-label="Live demo guide"
      data-testid="coach"
      data-step={s.id}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="eyebrow text-cyan-300">
          Live demo - step {step + 1} of {n}
        </div>
        <div className="flex items-center gap-1">
          <button className="btn !px-1.5 !py-0.5 text-[11px]" onClick={() => setMinimized(true)} aria-label="Minimise demo guide">
            _
          </button>
          <button className="btn !p-1" onClick={stop} aria-label="Close demo guide" data-testid="coach-close">
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>
      {lastEvent && (
        <p className="mt-1.5 rounded-md bg-emerald-400/10 px-2 py-1 text-[12px] text-emerald-200" data-testid="coach-last-event">
          <span className="text-[10px] uppercase tracking-wider text-emerald-300/80">Just happened: </span>
          {lastEvent}
        </p>
      )}
      <h3 className="mt-2 font-[family-name:var(--font-display)] text-[15px] font-semibold">{s.title}</h3>
      <p className="mt-0.5 text-[13px] leading-snug text-[var(--hs-dim)]">{s.body(ctx)}</p>
      {s.action && s.action.when(ctx) && (
        <button className="btn mt-2 !py-1 text-xs" onClick={() => s.action!.run(nav)} data-testid="coach-action">
          {s.action.label}
        </button>
      )}
      <div className="mt-2 flex items-center gap-3 border-t border-[var(--hs-line)] pt-2 text-[11px] text-[var(--hs-faint)]">
        {last ? (
          <>
            <button className="hover:text-white" onClick={() => (start(), nav('/home'))} data-testid="coach-restart">
              Restart demo
            </button>
            <button className="hover:text-white" onClick={stop}>
              Finish
            </button>
          </>
        ) : (
          <>
            <span>Advances when the app reports the real event.</span>
            <span className="ml-auto flex gap-2">
              {step > 0 && (
                <button className="hover:text-white" onClick={() => goto(step - 1)}>
                  Back
                </button>
              )}
              <button className="hover:text-white" onClick={() => goto(step + 1)} data-testid="coach-skip">
                Skip
              </button>
            </span>
          </>
        )}
      </div>
    </div>
  )
}
