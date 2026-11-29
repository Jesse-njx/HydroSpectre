import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import type { Map as MlMap } from 'maplibre-gl'
import { apiGet, apiPost } from '../lib/api'
import { useComparison, useJobEvents, useRegion, useRun, useRuns, useSession } from '../lib/queries'
import { useRunFrames, useDiffSampler } from '../lib/useFrames'
import { useApp } from '../lib/store'
import { signal } from '../lib/demo'
import { downloadReport, startComparison, type InterventionSpec } from '../lib/actions'
import { gradientCss, LUT_DIVERGING } from '../lib/colormap'
import { MapView } from '../map/MapView'
import { Timeline, usePlayback } from '../components/Timeline'
import { TimeChart } from '../components/charts'
import { JobProgress } from '../components/JobProgress'
import { Legend } from './Mission'
import { AboutData, Badge, ErrorNote, Icon, Panel, fmt, pct } from '../components/ui'
import { useMedia, MediaCredit, MediaFigure } from '../components/StationPanel'

interface CatalogItem {
  kind: InterventionSpec['kind']
  name: string
  targets: string
  effect: string
  description: string
  media_key: string | null
}

const DECK: InterventionSpec['kind'][] = ['agricultural_runoff_reduction', 'wastewater_treatment_upgrade', 'wetland_buffer']

export default function Interventions() {
  const [sp, setSp] = useSearchParams()
  const qc = useQueryClient()
  const session = useSession()
  const region = useRegion()
  const runs = useRuns()
  const media = useMedia()
  const catalog = useQuery({ queryKey: ['interventions'], staleTime: Infinity, queryFn: () => apiGet<{ items: CatalogItem[]; combination_rule: string }>('/api/v1/interventions') })
  const jobId = sp.get('job')
  // With no comparison in the URL, open the workspace's newest finished one (the demo seeds one), so the
  // studio, its chart and the brief never start blank. Running a new comparison replaces it in the URL.
  const latest = useQuery({
    queryKey: ['comparisons', 'latest'],
    enabled: !sp.get('cmp') && !jobId && !sp.get('base'),
    queryFn: () => apiGet<{ items: { id: string; status: string }[] }>('/api/v1/comparisons?limit=10'),
  })
  const cmpId = sp.get('cmp') ?? (jobId || sp.get('base') ? null : latest.data?.items.find((c) => c.status === 'succeeded')?.id ?? null)
  const cmp = useComparison(cmpId)
  const job = useJobEvents(jobId)
  const seedRun = runs.data?.find((r) => r.is_seed)
  const activeScenario = useApp((s) => s.active.scenarioId)
  const baseScenarioId = cmp.data?.baseline_scenario_id ?? sp.get('base') ?? activeScenario ?? seedRun?.scenario_id
  const baseRunId = cmp.data?.baseline_run_id ?? (baseScenarioId === seedRun?.scenario_id ? seedRun?.id : runs.data?.find((r) => r.scenario_id === baseScenarioId && r.status === 'succeeded')?.id)
  const baseRun = useRun(baseRunId)
  const ivRun = useRun(cmp.data?.status === 'succeeded' ? cmp.data.intervention_run_id : null)
  const params = baseRun.data?.scenario?.params
  const fi = params?.frame_interval_hours ?? 2
  const duration = params?.duration_hours ?? 72
  const bReady = baseRun.data?.status === 'succeeded'
  const iReady = ivRun.data?.status === 'succeeded'
  const A = useRunFrames(bReady ? baseRunId : null, bReady ? baseRun.data!.frame_count : 0, fi)
  const B = useRunFrames(iReady ? ivRun.data!.id : null, iReady ? ivRun.data!.frame_count : 0, fi)
  const diff = useDiffSampler(A, B)
  const isReady = useMemo(() => (i: number) => A.isReady(i) && (!iReady || B.isReady(i)), [A, B, iReady])
  usePlayback(duration, fi, isReady)
  const [showDiff, setShowDiff] = useState(false)
  const [sel, setSel] = useState<Record<string, { on: boolean; r: number; area: 'maumee_bay' | 'sandusky_bay' }>>({
    agricultural_runoff_reduction: { on: true, r: 0.4, area: 'maumee_bay' },
    wastewater_treatment_upgrade: { on: false, r: 0.3, area: 'maumee_bay' },
    wetland_buffer: { on: false, r: 0.5, area: 'maumee_bay' },
  })
  const [err, setErr] = useState<unknown>(null)
  const [exporting, setExporting] = useState<string | null>(null)
  const leftMap = useRef<MlMap | null>(null)
  const rightMap = useRef<MlMap | null>(null)

  useEffect(() => {
    useApp.getState().setActive({ comparisonId: cmpId, ...(baseScenarioId ? { scenarioId: baseScenarioId } : {}) })
  }, [cmpId, baseScenarioId])
  // finished results (no live job) open on the final frame; a new job rewinds to T+0 and autoplays when done
  const opened = useRef<string | null>(null)
  useEffect(() => {
    const key = `${cmpId}:${baseRunId}`
    if (opened.current === key) return
    useApp.getState().setPlaying(false)
    if (bReady && !jobId) {
      opened.current = key
      useApp.getState().setHour(duration)
    } else {
      useApp.getState().setHour(0)
    }
  }, [cmpId, baseRunId, bReady, jobId, duration])
  useEffect(() => {
    if (job.done) {
      qc.invalidateQueries({ queryKey: ['comparison', cmpId] })
      if (job.last?.status === 'succeeded') {
        const t = setTimeout(() => {
          useApp.getState().setHour(0)
          useApp.getState().setPlaying(true)
        }, 900)
        return () => clearTimeout(t)
      }
    }
  }, [job.done, job.last?.status, qc, cmpId])

  const chosen: InterventionSpec[] = DECK.filter((k) => sel[k].on).map((k) => ({ kind: k, reduction_fraction: sel[k].r, ...(k === 'wetland_buffer' ? { area_id: sel[k].area } : {}) }))
  const run = async () => {
    if (!baseScenarioId) return
    setErr(null)
    try {
      const j = await startComparison(baseScenarioId, chosen)
      setSp({ cmp: j.comparison_id!, job: j.job_id })
    } catch (e) {
      setErr(e)
    }
  }
  const exportAs = async (format: 'json' | 'csv' | 'md') => {
    if (!cmpId) return
    setExporting(format)
    try {
      await downloadReport({ comparison_id: cmpId, format })
    } catch (e) {
      setErr(e)
    } finally {
      setExporting(null)
    }
  }

  const aligned = cmp.data?.result.aligned
  const summary = cmp.data?.result.summary
  const sources = useMemo(() => (params ? [params.source, ...params.additional_sources] : []), [params])
  const ivParams = ivRun.data?.scenario?.params
  const ivSources = useMemo(() => (ivParams ? [ivParams.source, ...ivParams.additional_sources] : sources), [ivParams, sources])
  const canRun = session.data?.user.role !== 'viewer'
  const running = !!jobId && !job.done

  if (region.isError) return <div className="p-6"><ErrorNote error={region.error} onRetry={() => region.refetch()} /></div>
  if (!region.data || !catalog.data) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading Intervention Studio...</div>

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-2 lg:flex-row lg:overflow-hidden" data-testid="interventions">
      {/* deck */}
      <Panel className="flex w-full shrink-0 flex-col lg:w-[340px]">
        <div className="border-b border-[var(--hs-line)] p-3">
          <div className="eyebrow">Intervention Studio</div>
          <h1 className="font-[family-name:var(--font-display)] text-lg font-semibold">Compare treatment scenarios</h1>
          <p className="text-[11px] text-[var(--hs-dim)]">
            Baseline: <span className="text-[var(--hs-text)]">{baseRun.data?.scenario?.name ?? '...'}</span>. Same initial state, weather, seed and threshold on both sides.
          </p>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
          {DECK.map((k) => {
            const c = catalog.data.items.find((x) => x.kind === k)!
            const s = sel[k]
            const m = media.data?.find((x) => x.key === c.media_key)
            return (
              <div key={k} className={clsx('rounded-xl border p-2 transition-colors', s.on ? 'border-cyan-400/50 bg-cyan-400/[0.06]' : 'border-[var(--hs-line)] bg-black/20')} data-testid={`card-${k}`}>
                <div className="flex gap-2">
                  <MediaFigure media={m} className="h-[68px] w-[92px]" figureClassName="shrink-0" hideCaption />
                  <div className="min-w-0 flex-1">
                    <label className="flex cursor-pointer items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{c.name}</span>
                      <input type="checkbox" className="accent-cyan-400" checked={s.on} onChange={(e) => setSel({ ...sel, [k]: { ...s, on: e.target.checked } })} aria-label={`Include ${c.name}`} />
                    </label>
                    <p className="text-[10px] leading-snug text-[var(--hs-dim)]">{c.description}</p>
                  </div>
                </div>
                <MediaCredit media={m} className="mt-1 block text-[9px] leading-snug text-[var(--hs-faint)]" />
                {s.on && (
                  <div className="mt-2 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--hs-dim)]">{k === 'wetland_buffer' ? 'Removal strength' : 'Load reduction'}</span>
                      <span className="num">{Math.round(s.r * 100)}%</span>
                    </div>
                    <input type="range" className="hs-range w-full" min={0.05} max={0.9} step={0.05} value={s.r} aria-label={`${c.name} fraction`} style={{ ['--fill' as string]: `${((s.r - 0.05) / 0.85) * 100}%` }} onChange={(e) => setSel({ ...sel, [k]: { ...s, r: Number(e.target.value) } })} />
                    {k === 'wetland_buffer' && (
                      <select className="hs-input !w-full !text-left" value={s.area} onChange={(e) => setSel({ ...sel, [k]: { ...s, area: e.target.value as 'maumee_bay' } })} aria-label="Wetland zone">
                        {region.data!.presets.wetland_zones.map((z) => (
                          <option key={z.id} value={z.id}>
                            {z.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="text-[10px] text-[var(--hs-faint)]">
                      Acts on: {c.targets}. Effect: <code className="num">{c.effect}</code>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          <p className="text-[11px] text-[var(--hs-faint)]">Fractions are your assumptions; costs are not modelled.</p>
          <AboutData>
            <p>{catalog.data.combination_rule}</p>
            <p>Reduction fractions are user assumptions, not measured treatment efficiencies. Cost estimates are not modelled.</p>
          </AboutData>
        </div>
        <div className="border-t border-[var(--hs-line)] p-3">
          <button className="btn btn-primary w-full justify-center" onClick={run} disabled={!canRun || !chosen.length || running || !baseScenarioId} data-testid="run-comparison">
            <Icon name="spark" /> {running ? 'Comparison running...' : 'Run comparison'}
          </button>
          {!canRun && <p className="mt-1 text-[11px] text-amber-300">Viewer role cannot run comparisons.</p>}
          {canRun && !chosen.length && <p className="mt-1 text-[11px] text-amber-300">Select at least one intervention card to compare.</p>}
          {!!err && <div className="mt-2"><ErrorNote error={err} onRetry={run} /></div>}
        </div>
      </Panel>

      {/* twin maps + bottom */}
      <div className="flex min-h-[640px] min-w-0 flex-1 flex-col gap-2 lg:min-h-0">
        <div className="relative grid min-h-[420px] flex-1 grid-cols-1 gap-2 md:grid-cols-2">
          <Panel className="relative overflow-hidden !p-0">
            <MapView region={region.data} sources={sources} getField={A.getField} initialView="western_basin" compact onMap={(m) => (leftMap.current = m)} syncWith={rightMap} label="Baseline map" />
            <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-2">
              <span className="chip bg-black/60">Baseline</span>
              <Badge kind="simulated" />
            </div>
          </Panel>
          <Panel className="relative overflow-hidden !p-0">
            <MapView
              region={region.data}
              sources={ivSources}
              getField={iReady ? (showDiff ? diff : B.getField) : undefined}
              fieldMode={showDiff ? 'diff' : 'conc'}
              initialView="western_basin"
              compact
              onMap={(m) => (rightMap.current = m)}
              syncWith={leftMap}
              label="Intervention map"
            />
            <div className="absolute left-2 top-2 flex flex-wrap items-center gap-2">
              <span className="chip bg-black/60">{showDiff ? 'Difference (intervention - baseline)' : 'With intervention'}</span>
              <Badge kind={showDiff ? 'derived' : 'simulated'} />
            </div>
            {iReady && (
              <button className={clsx('btn absolute right-2 top-2 !py-1 text-xs', showDiff && '!border-cyan-400/60')} onClick={() => {
                  if (!showDiff) signal('diff-on')
                  setShowDiff(!showDiff)
                }} data-testid="toggle-diff" aria-pressed={showDiff}>
                Difference overlay
              </button>
            )}
            {!cmpId && (
              <div className="absolute inset-0 grid place-items-center bg-black/40 p-6 text-center text-sm text-[var(--hs-dim)]">
                Choose interventions and press Run comparison. Both runs use the same seed, weather and colour scale.
              </div>
            )}
            {showDiff && (
              <div className="absolute bottom-2 left-2 w-56 rounded-lg bg-black/60 p-2 text-[10px]">
                <div className="h-2 rounded" style={{ background: gradientCss(LUT_DIVERGING) }} />
                <div className="num mt-0.5 flex justify-between text-[var(--hs-faint)]">
                  <span>-5 RU (less)</span>
                  <span>0</span>
                  <span>+5 (more)</span>
                </div>
              </div>
            )}
          </Panel>
          {jobId && !(job.done && job.last?.status === 'succeeded') && (
            <div className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
              <JobProgress events={job.events} transport={job.transport} title="Comparison job (baseline + intervention)" onCancel={() => apiPost(`/api/v1/jobs/${jobId}/cancel`).catch(() => undefined)} />
            </div>
          )}
        </div>
        <Panel className="shrink-0">
          <Timeline duration={duration} frameInterval={fi} buffered={Math.min(A.buffered, iReady ? B.buffered : A.buffered)} frameCount={baseRun.data?.frame_count ?? 0} />
          <div className="grid gap-3 border-t border-[var(--hs-line)] p-3 md:grid-cols-[1.3fr_1fr]">
            <div data-testid="comparison-chart">
              {aligned ? (
                <TimeChart
                  hours={aligned.map((r) => r.time_h)}
                  unit="km2"
                  yLabel="Area above threshold"
                  height={92}
                  series={[
                    { name: 'Baseline area', color: '#f59e0b', values: aligned.map((r) => r.baseline_area_km2) },
                    { name: 'Intervention area', color: '#22d3ee', values: aligned.map((r) => r.intervention_area_km2) },
                  ]}
                />
              ) : (
                <div className="text-xs text-[var(--hs-dim)]">
                  <Legend flow={false} />
                  <p className="mt-2">Curves and differences appear when a comparison has run.</p>
                </div>
              )}
            </div>
            <div className="text-xs">
              {summary ? (
                <>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="eyebrow">Modelled change at T+{summary.final_time_h}h</span>
                    <Badge kind="derived" />
                  </div>
                  <div className="grid grid-cols-3 gap-2" data-testid="summary">
                    {[
                      ['Mass proxy', summary.final_mass_pct_change],
                      ['Area >= threshold', summary.final_area_pct_change],
                      ['Peak conc.', summary.final_max_pct_change],
                    ].map(([l, v]) => (
                      <div key={l as string} className="rounded-lg border border-[var(--hs-line)] bg-black/20 p-2">
                        <div className="text-[10px] text-[var(--hs-dim)]">{l}</div>
                        <div className={clsx('num text-lg', (v as number) < 0 ? 'text-cyan-300' : 'text-amber-300')}>{pct(v as number | null)}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-1 text-[10px] text-[var(--hs-faint)]">
                    Peak area {fmt(summary.peak_area_baseline_km2, 0)} {'->'} {fmt(summary.peak_area_intervention_km2, 0)} km2 (threshold {cmp.data?.result.threshold_ru} RU). {cmp.data?.result.note}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Link to={`/brief?cmp=${cmpId}`} className="btn btn-primary !px-2 !py-1 text-xs" data-testid="open-brief">
                      <Icon name="download" size={12} /> Decision brief
                    </Link>
                    <span className="eyebrow">Scenario manifest</span>
                    {(['json', 'csv', 'md'] as const).map((f) => (
                      <button key={f} className="btn !px-2 !py-1 text-xs" onClick={() => exportAs(f)} disabled={!!exporting} data-testid={`export-${f}`}>
                        <Icon name="download" size={12} /> {f.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-[var(--hs-dim)]">{cmp.data && cmp.data.status !== 'succeeded' ? `Comparison ${cmp.data.status}...` : 'No comparison yet.'}</p>
              )}
            </div>
          </div>
        </Panel>
      </div>
    </div>
  )
}
