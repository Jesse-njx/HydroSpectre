import { useCallback, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import type { ConsoleKpi, Station } from '../lib/api'
import { useConsole, useLiveWind, useRegion, useRun, useSession, useStations } from '../lib/queries'
import { useRunFrames } from '../lib/useFrames'
import { useDemo } from '../lib/demo'
import { MapView } from '../map/MapView'
import { Legend } from './Mission'
import { LiveWindReading } from '../components/LiveWind'
import { Badge, ErrorNote, Icon, Panel, fmt } from '../components/ui'
import { CountUp } from '../components/fx'

function greeting(d = new Date()) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

const SEV: Record<string, string> = { high: 'bg-rose-400', medium: 'bg-amber-300', info: 'bg-slate-400' }

function KpiCard({ k }: { k: ConsoleKpi }) {
  const format = (v: number) => (k.id === 'best_reduction' ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : fmt(v, 0))
  const value = k.value === null ? '-' : <CountUp value={k.value} format={format} />
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--hs-dim)]">{k.label}</div>
        <Badge kind={k.kind} />
      </div>
      <div className="num mt-1 text-2xl leading-tight" data-testid={`kpi-value-${k.id}`}>
        {value} <span className="text-[11px] text-[var(--hs-faint)]">{k.id === 'best_reduction' ? (k.value === null ? 'no comparison yet' : 'mass proxy') : k.unit}</span>
      </div>
      <p className="mt-1 line-clamp-3 text-[10px] leading-snug text-[var(--hs-faint)]">{k.how}</p>
    </>
  )
  return k.link ? (
    <Link to={k.link} className="glass block p-3 transition-colors hover:border-cyan-400/40" title={k.how} data-testid={`kpi-${k.id}`}>
      {body}
    </Link>
  ) : (
    <Panel className="p-3" title={k.how} data-testid={`kpi-${k.id}`}>
      {body}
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
  const demoActive = useDemo((s) => s.active)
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
    <div className={clsx('absolute inset-0 overflow-y-auto p-3 sm:p-4', demoActive && 'pb-64 md:pb-4')} data-testid="home">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="eyebrow">Operator console - Lake Erie western basin</div>
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold" data-testid="greeting">
              {greeting()}, {session.data?.user.display_name.replace(' (sample role)', '')}.
            </h1>
            <p className="text-xs text-[var(--hs-dim)]">
              {today}. {d.attention.filter((a) => a.severity !== 'info').length} items need attention. Observations are cached snapshots; simulations run live on this server.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" onClick={() => (startDemo(), nav('/home'))} data-testid="start-demo" disabled={demoActive}>
              <Icon name="play" /> {demoActive ? 'Live demo running' : 'Start live demo'}
            </button>
            <Link to="/mission" className="btn" data-testid="console-open-mission">
              Open Mission Control
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="console-kpis">
          {d.kpis.map((k) => (
            <KpiCard key={k.id} k={k} />
          ))}
        </div>

        <div className="grid gap-3 lg:grid-cols-[1.7fr_1fr]">
          <Panel className="relative h-[300px] overflow-hidden !p-0 sm:h-[440px]">
            <MapView region={region.data} stations={stations.data} sources={sources} getField={getField} initialView="western_basin" compact onStationClick={onStation} label="Baseline plume at its final frame" />
            <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-2">
              <span className="chip bg-black/60">Baseline at T+{duration}h</span>
              <Badge kind="simulated" />
            </div>
            <div className="absolute bottom-2 left-2 hidden w-60 rounded-lg bg-black/60 p-2 sm:block">
              <Legend flow={false} />
            </div>
            <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/50 px-2 py-0.5 text-[10px] text-[var(--hs-faint)]">Click a station to open it</div>
          </Panel>

          <div className="flex min-w-0 flex-col gap-3">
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
                <ul className="max-h-[360px] divide-y divide-[var(--hs-line)] overflow-y-auto">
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
        <p className="text-[10px] text-[var(--hs-faint)]">
          Educational transport proxy in relative units (RU), not a forecast. Microcystin rule: US EPA 2019 recreational criterion of 8 ug/L for total microcystins applied to GLERL particulate microcystin (a part of the total).
        </p>
      </div>
    </div>
  )
}
