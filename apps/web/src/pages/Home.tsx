import { useCallback, useMemo, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import type { ConsoleKpi, Station } from '../lib/api'
import { useConsole, useLiveWind, useRegion, useRun, useSession, useStations } from '../lib/queries'
import { useRunFrames } from '../lib/useFrames'
import { useDemo } from '../lib/demo'
import { MapView } from '../map/MapView'
import { Legend } from './Mission'
import { LiveWindReading } from '../components/LiveWind'
import { AboutData, Badge, ErrorNote, Icon, Panel, ProvBadge, fmt } from '../components/ui'

function greeting(d = new Date()) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

const SEV: Record<string, string> = { high: 'bg-rose-400', medium: 'bg-amber-300', info: 'bg-slate-400' }

const unitPretty = (u: string) => u.replace('km2', 'km²').replace('RU*km2', 'RU·km²')

/** KPI card: the number dominates; "how it is computed" lives in the provenance badge's popover. */
function KpiCard({ k, baselineMass }: { k: ConsoleKpi; baselineMass: number | null }) {
  const empty = k.value === null
  const onlyBaseline = k.id === 'runs' && (k.value ?? 0) <= 1
  let value: string
  let unit: string
  let caption: ReactNode = null
  if (k.id === 'best_reduction') {
    if (empty) {
      // no dead dash: show what a comparison would be measured against, and the action that produces one
      value = baselineMass === null ? 'Baseline' : fmt(baselineMass, 0)
      unit = baselineMass === null ? '' : 'RU·km² baseline mass'
      caption = (
        <span className="font-medium text-cyan-300 group-hover:text-cyan-200" data-testid="kpi-cta-best_reduction">
          No comparison yet - run two scenarios →
        </span>
      )
    } else {
      value = `${k.value! > 0 ? '+' : ''}${k.value!.toFixed(1)}%`
      unit = 'mass proxy'
    }
  } else {
    value = fmt(k.value, 0)
    unit = unitPretty(k.unit)
    if (onlyBaseline)
      caption = (
        <span className="font-medium text-cyan-300 group-hover:text-cyan-200" data-testid="kpi-cta-runs">
          Baseline ready - change one input →
        </span>
      )
  }
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-h-[26px] text-[11px] font-semibold uppercase leading-tight tracking-[0.1em] text-[var(--hs-dim)]">{k.label}</div>
        <span className="relative z-10 shrink-0">
          <ProvBadge kind={k.kind} how={k.how} testId={`kpi-how-${k.id}`} />
        </span>
      </div>
      <div className="mt-2 flex items-baseline gap-2" data-testid={`kpi-value-${k.id}`}>
        <span className={clsx('num font-medium leading-none tracking-tight', empty ? 'text-[32px] text-white/75' : 'text-[44px] text-white')}>{value}</span>
        <span className="text-[12px] text-[var(--hs-faint)]">{unit}</span>
        {empty && <span className="sr-only">No comparison yet</span>}
      </div>
      <div className="mt-2 min-h-[16px] text-[12px] leading-tight">{caption}</div>
    </>
  )
  return (
    <Panel className="group relative p-4 transition-colors hover:border-cyan-400/40" data-testid={`kpi-${k.id}`}>
      {k.link && <Link to={k.link} className="absolute inset-0 z-0 rounded-[inherit]" aria-label={`${k.label}: open details`} />}
      <div className="pointer-events-none relative [&_.hs-prov]:pointer-events-auto">{body}</div>
    </Panel>
  )
}

/** Operator console: greeting, KPI cards from /api/v1/console, the baseline map and a needs-attention list. */
export default function Home() {
  const session = useSession()
  const summary = useConsole()
  const region = useRegion()
  const stations = useStations(region.data?.id)
  const wind = useLiveWind(true)
  const nav = useNavigate()
  const startDemo = useDemo((s) => s.start)
  const demoRunning = useDemo((s) => s.active && !s.hidden)
  const base = summary.data?.baseline
  const run = useRun(base?.run_id)
  const fi = run.data?.scenario?.params.frame_interval_hours ?? 2
  const frames = useRunFrames(run.data?.status === 'succeeded' ? base!.run_id : null, run.data?.frame_count ?? 0, fi)
  const duration = base?.duration_h ?? 72
  // the console map shows the baseline's final stored frame (no playback here)
  const getField = useCallback(() => frames.sampleAt(duration), [frames, duration])
  const sources = useMemo(() => (run.data?.scenario ? [run.data.scenario.params.source, ...run.data.scenario.params.additional_sources] : []), [run.data])
  const onStation = useCallback((s: Station) => nav(`/field?station=${s.external_id}`), [nav])

  if (summary.isError) return <div className="p-6"><ErrorNote error={summary.error} onRetry={() => summary.refetch()} /></div>
  if (!summary.data || !region.data) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading operator console...</div>
  const d = summary.data
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

  return (
    <div className="absolute inset-0 overflow-y-auto p-3 sm:p-4" data-testid="home">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-3 lg:min-h-full">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="eyebrow">Operator console - Lake Erie western basin</div>
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold" data-testid="greeting">
              {greeting()}, {session.data?.user.display_name.replace(' (sample role)', '')}.
            </h1>
            <p className="text-xs text-[var(--hs-dim)]">
              {today}. {d.attention.filter((a) => a.severity !== 'info').length} items need attention.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" onClick={() => (startDemo(), nav('/home'))} data-testid="start-demo" disabled={demoRunning}>
              <Icon name="play" /> {demoRunning ? 'Live demo running' : 'Start live demo'}
            </button>
            <Link to="/mission" className="btn" data-testid="console-open-mission">
              Open Mission Control
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="console-kpis">
          {d.kpis.map((k) => (
            <KpiCard key={k.id} k={k} baselineMass={base?.final_mass_proxy ?? null} />
          ))}
        </div>

        {/* on wide screens the map row takes whatever height is left, so the console fills the viewport */}
        <div className="grid gap-3 lg:min-h-[440px] lg:flex-1 lg:grid-cols-[1.7fr_1fr] lg:grid-rows-[minmax(0,1fr)]">
          <Panel className="relative h-[300px] overflow-hidden !p-0 sm:h-[440px] lg:h-auto">
            <MapView region={region.data} stations={stations.data} sources={sources} getField={getField} initialView="western_basin" compact onStationClick={onStation} label="Baseline plume at its final frame" />
            <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-2">
              <span className="chip bg-black/60">Baseline at T+{duration}h</span>
              <Badge kind="simulated" />
            </div>
            <div className="absolute bottom-2 left-2 hidden w-60 rounded-lg bg-black/60 p-2 sm:block">
              <Legend flow={false} />
            </div>
            <div className="pointer-events-none absolute right-2 top-2 rounded bg-black/50 px-2 py-0.5 text-[10px] text-[var(--hs-faint)]">Click a station to open it</div>
          </Panel>

          {/* out of flow on wide screens: the row height comes from the viewport, and the list scrolls inside it */}
          <div className="relative min-w-0">
            <div className="flex min-h-0 min-w-0 flex-col gap-3 lg:absolute lg:inset-0">
              <Panel className="p-3" data-testid="console-wind">
                <div className="mb-1 flex items-center justify-between">
                  <span className="eyebrow">Wind now, western basin</span>
                </div>
                {wind.data ? (
                  <LiveWindReading data={wind.data} />
                ) : wind.isError ? (
                  <p className="text-[11px] text-amber-200">Live wind unavailable: the API did not answer. Scenarios keep their manual wind.</p>
                ) : (
                  <p className="text-[11px] text-[var(--hs-dim)]">Fetching live wind via the server...</p>
                )}
                <p className="mt-1 text-[10px] text-[var(--hs-faint)]">Apply it to a scenario with Use live wind in Mission Control, then rerun the solver.</p>
              </Panel>
  
              <Panel className="flex min-h-0 flex-1 flex-col" data-testid="attention">
                <div className="flex items-center justify-between border-b border-[var(--hs-line)] px-3 py-2">
                  <span className="eyebrow">Needs attention</span>
                  <span className="num text-[10px] text-[var(--hs-faint)]">{d.attention.length} items - computed {d.generated_at.slice(11, 16)} UTC</span>
                </div>
                {d.attention.length === 0 ? (
                  <p className="p-3 text-xs text-[var(--hs-dim)]">Nothing needs attention: no criterion exceedances, failed jobs or uncompared runs.</p>
                ) : (
                  <ul className="max-h-[360px] divide-y divide-[var(--hs-line)] overflow-y-auto lg:max-h-none lg:min-h-0 lg:flex-1">
                    {d.attention.map((a) => (
                      <li key={a.id}>
                        <Link to={a.link} className="flex gap-2.5 px-3 py-2 hover:bg-white/[0.04]" data-testid={`attention-${a.id}`}>
                          <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', SEV[a.severity])} aria-label={`severity ${a.severity}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] leading-snug">{a.title}</span>
                            <span className="block text-[11px] leading-snug text-[var(--hs-faint)]">{a.detail}</span>
                          </span>
                          <span className="shrink-0 self-start">
                            <Badge kind={a.kind} />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
          <p className="text-[11px] text-[var(--hs-faint)]">Educational transport proxy in relative units (RU), not a forecast.</p>
          <AboutData>
            <p>Observations (GLERL weekly sampling, NDBC buoy, MODIS imagery) are cached snapshots bundled with the app; simulations run live on this server. Hover or focus a card's badge to see exactly how its number is computed.</p>
            <p>Microcystin rule: US EPA 2019 recommended recreational criterion of 8 ug/L for total microcystins, applied to GLERL particulate microcystin (a part of the total), so exceedances are conservative.</p>
          </AboutData>
        </div>
      </div>
    </div>
  )
}
