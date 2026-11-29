import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { apiPost, type LiveWind, type ScenarioParams, type SourceParams, type Station } from '../lib/api'
import { useJobEvents, useMetrics, useRegion, useRun, useRuns, useSession, useStations } from '../lib/queries'
import { useRunFrames } from '../lib/useFrames'
import { useApp, type LayerKey } from '../lib/store'
import { applyOverrides, createAndRun } from '../lib/actions'
import { CONC_SCALE, gradientCss, LUT_INFERNO } from '../lib/colormap'
import { MapView } from '../map/MapView'
import { DRIFT_HOURS_PER_SECOND } from '../map/ParticleLayer'
import { Timeline, usePlayback } from '../components/Timeline'
import { TimeChart } from '../components/charts'
import { JobProgress } from '../components/JobProgress'
import { ParamPanel, effectiveCurrent } from '../components/ParamPanel'
import { StationPanel } from '../components/StationPanel'
import { Badge, ErrorNote, Icon, Panel, fmt } from '../components/ui'
import { FpsChip } from '../components/fx'
import { useGestureMode } from '../lib/useGestureMode'
import { useDemo } from '../lib/demo'
import type { Map as MlMap } from 'maplibre-gl'

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const HandIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11m0-1.5V4a1.5 1.5 0 0 1 3 0v7m0-5.5a1.5 1.5 0 0 1 3 0V12m0-3a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L4.2 15a1.6 1.6 0 0 1 2.6-1.8L8 14.5" />
  </svg>
)

const LAYERS: { key: LayerKey; label: string }[] = [
  { key: 'water', label: 'Water & coastline' },
  { key: 'satellite', label: 'Satellite imagery' },
  { key: 'flow', label: 'Flow particles' },
  { key: 'concentration', label: 'Concentration' },
  { key: 'stations', label: 'Monitoring stations' },
  { key: 'labels', label: 'Place labels' },
]

export function useActiveRun(paramName = 'run') {
  const [sp] = useSearchParams()
  const runs = useRuns()
  const fromUrl = sp.get(paramName)
  const seed = runs.data?.find((r) => r.is_seed)
  return { runId: fromUrl ?? seed?.id ?? null, runs }
}

export function Legend({ flow }: { flow: boolean }) {
  return (
    <div className="text-[11px]" aria-label="Concentration legend">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[var(--hs-dim)]">{CONC_SCALE.label}</span>
        <Badge kind="simulated" />
      </div>
      <div className="h-2 rounded" style={{ background: gradientCss(LUT_INFERNO) }} />
      <div className="num mt-0.5 flex justify-between text-[10px] text-[var(--hs-faint)]">
        <span>{CONC_SCALE.min}</span>
        <span>1</span>
        <span>10</span>
        <span>{CONC_SCALE.max}+</span>
      </div>
      {flow && <div className="mt-1 text-[10px] text-[var(--hs-faint)]">Particles follow the model's effective current; animation 1 s = {DRIFT_HOURS_PER_SECOND} h drift. Visual only.</div>}
    </div>
  )
}

export function Legend3D() {
  return (
    <div className="mt-2 rounded-md border border-cyan-400/20 bg-cyan-400/[0.05] px-2 py-1.5 text-[10px] leading-snug text-[var(--hs-dim)]" data-testid="legend-3d">
      <span className="font-semibold text-cyan-200">3D: height = relative concentration</span>, on the same log scale and colours as above (taller = more RU). Each column is a 2 x 2 block of solver cells (about 4 km), averaged over its water cells; driven by the same frames as the 2D layer.
    </div>
  )
}

export default function Mission() {
  const [sp, setSp] = useSearchParams()
  const qc = useQueryClient()
  const session = useSession()
  const region = useRegion()
  const stations = useStations(region.data?.id)
  const { runId, runs } = useActiveRun()
  const run = useRun(runId)
  const ready = run.data?.status === 'succeeded'
  const metrics = useMetrics(runId, ready)
  const scenario = run.data?.scenario
  const params = scenario?.params
  const frameInterval = params?.frame_interval_hours ?? 2
  const duration = params?.duration_hours ?? 72
  const frames = useRunFrames(ready ? runId : null, ready ? run.data!.frame_count : 0, frameInterval)
  usePlayback(duration, frameInterval, frames.isReady)
  const jobId = sp.get('job')
  const job = useJobEvents(jobId)
  const [draft, setDraft] = useState<ScenarioParams | null>(null)
  const [panel, setPanel] = useState<'params' | 'layers' | null>(() => (window.innerWidth > 900 ? 'params' : null))
  const [station, setStation] = useState<Station | null>(null)
  const [source, setSource] = useState<SourceParams | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [liveWind, setLiveWind] = useState<Extract<LiveWind, { available: true }> | null>(null)
  const view3d = useApp((s) => s.view3d)
  const layers = useApp((s) => s.layers)
  const hour = useApp((s) => s.hour)
  const role = session.data?.user.role
  const playing = useApp((s) => s.playing)
  const cinema = useApp((s) => s.cinema)
  const mapRef = useRef<MlMap | null>(null)
  const onMap = useCallback((m: MlMap) => void (mapRef.current = m), [])

  // Cinematic mode: pressing play fades the chrome back and lets the camera drift around the plume.
  // Any pointer, wheel or key input restores the chrome at once; playback itself carries on.
  // It stays off during the guided demo (the coach needs the controls visible) and under reduced motion.
  useEffect(() => {
    if (!playing || reducedMotion() || useDemo.getState().active) {
      useApp.getState().setCinema(false)
      return
    }
    const t = window.setTimeout(() => useApp.getState().setCinema(true), 700)
    return () => window.clearTimeout(t)
  }, [playing])
  useEffect(() => {
    document.body.classList.toggle('hs-cinema', cinema)
    if (!cinema) return
    let moved = 0
    const end = () => useApp.getState().setCinema(false)
    const onMove = (e: PointerEvent) => {
      moved += Math.abs(e.movementX) + Math.abs(e.movementY)
      if (moved > 24) end()
    }
    const evs = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const
    evs.forEach((e) => window.addEventListener(e, end, { passive: true }))
    window.addEventListener('pointermove', onMove, { passive: true })
    let raf = 0
    let last = performance.now()
    const drift = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const map = mapRef.current
      if (map && !map.isMoving()) map.jumpTo({ bearing: map.getBearing() + 1.6 * dt })
      raf = requestAnimationFrame(drift)
    }
    raf = requestAnimationFrame(drift)
    return () => {
      cancelAnimationFrame(raf)
      evs.forEach((e) => window.removeEventListener(e, end))
      window.removeEventListener('pointermove', onMove)
      document.body.classList.remove('hs-cinema')
    }
  }, [cinema])

  // Gesture mode: an open palm orbits the map, a pinch grabs the timeline and scrubs the plume through
  // simulated time, two hands spread to zoom. A lost hand freezes everything where it was.
  const durationRef = useRef(duration)
  durationRef.current = duration
  const gesture = useGestureMode(
    [['Open palm', 'move to orbit the map'], ['Pinch + move', 'scrub the plume through time'], ['Two hands', 'spread or close to zoom']],
    (f) => {
      const map = mapRef.current
      if (f.lost || !f.hands.length || !map) return
      if (f.hands.length === 2) return void map.jumpTo({ zoom: Math.max(5.5, Math.min(12, map.getZoom() + (f.dSpread ?? 0) * 6)) })
      const h = f.hands[0]
      if (f.reacquired) return
      const st = useApp.getState()
      if (h.pinch) {
        if (st.playing) st.setPlaying(false)
        // a hand sweep across the camera's view covers most of the run
        st.setHour(Math.max(0, Math.min(durationRef.current, st.hour + h.dx * durationRef.current * 1.5)))
      } else if (h.open) map.jumpTo({ bearing: map.getBearing() - h.dx * 140, pitch: Math.max(0, Math.min(68, map.getPitch() + h.dy * 60)) })
    },
  )

  useEffect(() => {
    if (params) setDraft(structuredClone(params))
  }, [params])
  // AI Commander "propose_scenario": load overrides into the draft (nothing runs until the user applies)
  const pending = useApp((s) => s.pendingOverrides)
  useEffect(() => {
    if (pending && params) {
      setDraft(applyOverrides(params, pending.values))
      setPanel('params')
      useApp.getState().setPendingOverrides(null)
    }
  }, [pending, params])
  useEffect(() => {
    useApp.getState().setActive({ runId, scenarioId: scenario?.id ?? null })
  }, [runId, scenario?.id])
  // new run -> rewind. A finished run opened without a live job (e.g. the precomputed baseline) opens on its
  // final frame so the outcome is visible immediately; Play restarts it from T+0.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    useApp.getState().setPlaying(false)
    if (ready && !jobId && runId && opened.current !== runId) {
      opened.current = runId
      useApp.getState().setHour(duration)
    } else if (opened.current !== runId) {
      useApp.getState().setHour(0)
    }
  }, [runId, ready, jobId, duration])
  // job finished -> refresh run, autoplay
  useEffect(() => {
    if (job.done) {
      qc.invalidateQueries({ queryKey: ['run', runId] })
      qc.invalidateQueries({ queryKey: ['runs'] })
      if (job.last?.status === 'succeeded') {
        const t = setTimeout(() => useApp.getState().setPlaying(true), 600)
        return () => clearTimeout(t)
      }
    }
  }, [job.done, job.last?.status, qc, runId])

  const run_ = async () => {
    if (!draft || !scenario) return
    setSubmitting(true)
    setErr(null)
    try {
      const live = liveWind && draft.wind.speed_mps === liveWind.speed_mps && draft.wind.direction_deg === liveWind.direction_deg
      const name = `Mission run ${new Date().toISOString().slice(11, 19)} UTC${live ? ` (live wind, Open-Meteo ${liveWind.observed_at.slice(11, 16)} UTC)` : ''}`
      const { job: j } = await createAndRun(draft, scenario.seed, name)
      setSp({ run: j.run_id!, job: j.job_id })
    } catch (e) {
      setErr(e)
    } finally {
      setSubmitting(false)
    }
  }

  const sources = useMemo(() => (params ? [params.source, ...params.additional_sources] : []), [params])
  const preview = draft ? effectiveCurrent(draft) : null
  const flow = useMemo(() => (preview && scenario ? { u: preview.u, v: preview.v, seed: scenario.seed } : undefined), [preview?.u, preview?.v, scenario?.seed]) // eslint-disable-line react-hooks/exhaustive-deps
  const onStation = useCallback((s: Station) => {
    setSource(null)
    setStation(s)
  }, [])
  const onSource = useCallback((s: SourceParams) => {
    setStation(null)
    setSource(s)
  }, [])

  const m = metrics.data
  const k = m ? Math.min(m.time_h.length - 1, Math.round(hour / frameInterval)) : 0
  const kpis = m
    ? [
        { label: 'Modelled affected area', value: fmt(m.affected_area_km2[k], 0), unit: 'km2', kind: 'derived' as const, tip: `Water cells with C >= ${m.threshold} RU x cell area (${m.cell_area_km2.toFixed(2)} km2)` },
        { label: 'Total mass proxy', value: fmt(m.mass_proxy[k], 0), unit: 'RU*km2', kind: 'simulated' as const, tip: 'Sum of C x cell area' },
        { label: 'Peak concentration', value: fmt(m.max[k], 2), unit: 'RU', kind: 'simulated' as const, tip: 'Maximum cell value in this frame' },
        { label: 'Monitoring stations', value: String(stations.data?.length ?? 0), unit: 'sites', kind: 'measured' as const, tip: 'NOAA GLERL weekly sites + NDBC buoy 45005 (cached observations)' },
      ]
    : []

  const sourceCard = source && region.data ? (
          <Panel className="p-3" role="dialog" aria-label={`Source ${source.name}`}>
            <div className="flex items-start justify-between">
              <div>
                <div className="eyebrow">Pollution source (scenario input)</div>
                <h3 className="font-[family-name:var(--font-display)] font-semibold">{source.name}</h3>
              </div>
              <button className="btn !p-1.5" onClick={() => setSource(null)} aria-label="Close source card">
                <Icon name="close" />
              </button>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-1 text-xs">
              <dt className="text-[var(--hs-dim)]">Type</dt>
              <dd>{source.kind.replace('_', ' ')}</dd>
              <dt className="text-[var(--hs-dim)]">Load</dt>
              <dd className="num">{source.intensity} RU*km2/h</dd>
              <dt className="text-[var(--hs-dim)]">Footprint</dt>
              <dd className="num">sigma {source.radius_m / 1000} km</dd>
              <dt className="text-[var(--hs-dim)]">Location</dt>
              <dd className="num">
                {source.lat.toFixed(3)}, {source.lon.toFixed(3)}
              </dd>
            </dl>
            <p className="mt-2 text-[11px] text-[var(--hs-faint)]">{region.data.presets.sources.find((p) => p.id === source.id)?.note} Load is a user assumption in relative units, not a measured tributary load.</p>
          </Panel>
  ) : null

  if (region.isError || runs.isError) return <div className="p-6"><ErrorNote error={region.error ?? runs.error} onRetry={() => { region.refetch(); runs.refetch() }} /></div>
  if (!region.data || !runId) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading Lake Erie grid and baseline run...</div>

  return (
    <div className="absolute inset-0 overflow-hidden" data-testid="mission">
      <MapView
        region={region.data}
        stations={stations.data}
        sources={sources}
        getField={frames.getField}
        flow={flow}
        initialView="western_basin"
        allow3d
        onMap={onMap}
        readoutClass="right-[304px] top-3 hidden lg:block"
        onStationClick={onStation}
        onSourceClick={onSource}
        label="Mission Control map of Lake Erie with simulated concentration"
      />

      {/* scenario header */}
      <div className="pointer-events-none absolute left-3 right-3 top-3 flex flex-wrap items-start gap-2 md:left-[72px]">
        <Panel className="pointer-events-auto max-w-[min(560px,100%)] px-3 py-2">
          <div className="eyebrow">Lake Erie - SDG 6.3 nutrient-transport twin</div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-[family-name:var(--font-display)] text-base font-semibold sm:text-lg" data-testid="scenario-name">{scenario?.name ?? 'Loading scenario...'}</h1>
            <Badge kind="simulated">{run.data?.is_seed ? 'Simulation (precomputed baseline)' : 'Simulation'}</Badge>
            {run.data && run.data.status !== 'succeeded' && <span className="chip">{run.data.status}</span>}
          </div>
          {run.data && (
            <div className="num mt-0.5 hidden text-[10px] text-[var(--hs-faint)] sm:block">
              run {run.data.id.slice(0, 8)} - seed {scenario?.seed} - {run.data.model_version} - dt {Number(run.data.diagnostics.dt_s ?? 0).toFixed(0)} s, Courant {Number(run.data.diagnostics.courant_number ?? 0).toFixed(2)}
            </div>
          )}
        </Panel>
      </div>

      {/* left rail */}
      <div className="absolute bottom-[132px] left-3 top-[104px] z-10 flex gap-2 md:top-3">
        <div className="glass flex h-fit flex-col gap-1 p-1">
          <button className={clsx('btn !p-2', panel === 'params' && '!border-cyan-400/60 !bg-cyan-400/10')} onClick={() => setPanel(panel === 'params' ? null : 'params')} aria-label="Scenario parameters" aria-pressed={panel === 'params'} data-testid="toggle-params">
            <Icon name="sliders" size={18} />
          </button>
          <button className={clsx('btn !p-2', panel === 'layers' && '!border-cyan-400/60 !bg-cyan-400/10')} onClick={() => setPanel(panel === 'layers' ? null : 'layers')} aria-label="Map layers" aria-pressed={panel === 'layers'}>
            <Icon name="layers" size={18} />
          </button>
          <button className="btn !p-2" onClick={() => useApp.getState().requestView('western_basin')} aria-label="Reset view to western basin" title="Reset view">
            <Icon name="target" size={18} />
          </button>
          <button
            className={clsx('btn !px-1 !py-2 text-[11px] font-semibold', view3d && '!border-cyan-400/60 !bg-cyan-400/10 text-cyan-200')}
            onClick={() => useApp.getState().setView3d(!view3d)}
            aria-label="3D view of the concentration field"
            aria-pressed={view3d}
            title="3D: extrude the solver's concentration field as columns (height = relative concentration)"
            data-testid="toggle-3d"
          >
            3D
          </button>
          {gesture.supported && (
            <button
              className={clsx('btn !p-2', gesture.on && '!border-cyan-400/60 !bg-cyan-400/10 text-cyan-200')}
              onClick={gesture.toggle}
              disabled={gesture.busy}
              aria-label="Gesture mode: control the map and the timeline with your hand"
              aria-pressed={gesture.on}
              title="Gesture mode (webcam, processed locally, never uploaded): palm orbits, pinch scrubs time, two hands zoom. Esc turns it off."
              data-testid="toggle-gesture"
            >
              <HandIcon />
            </button>
          )}
        </div>
        {panel === 'params' && draft && params && (
          <Panel className="w-[300px] max-w-[calc(100vw-80px)] overflow-hidden md:mt-[76px]">
            <ParamPanel base={params} draft={draft} setDraft={setDraft} onRun={run_} canRun={role !== 'viewer'} busy={submitting || (!!jobId && !job.done)} onLiveWind={setLiveWind} />
          </Panel>
        )}
        {panel === 'layers' && (
          <Panel className="h-fit w-[240px] p-3 md:mt-[76px]">
            <div className="eyebrow mb-2">Map layers</div>
            {LAYERS.map((l) => (
              <label key={l.key} className="flex cursor-pointer items-center justify-between py-1.5 text-sm">
                {l.label}
                <input type="checkbox" checked={layers[l.key]} onChange={(e) => useApp.getState().setLayer(l.key, e.target.checked)} className="accent-cyan-400" />
              </label>
            ))}
            <div className="mt-2 border-t border-[var(--hs-line)] pt-2 text-[10px] text-[var(--hs-faint)]">
              Basemap: Natural Earth (public domain) + NASA Blue Marble NG via GIBS. Bundled offline.
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {(['whole_lake', 'western_basin', 'central_basin', 'eastern_basin'] as const).map((v) => (
                <button key={v} className="btn !px-2 !py-0.5 text-[11px]" onClick={() => useApp.getState().requestView(v)}>
                  {v.replace('_', ' ')}
                </button>
              ))}
            </div>
          </Panel>
        )}
      </div>

      {/* right column: KPIs / cards */}
      <div className="absolute bottom-[132px] right-3 top-3 z-10 hidden w-[288px] flex-col gap-2 md:flex">
        <Panel className="p-3" data-testid="kpis">
          <div className="mb-2 flex items-center justify-between">
            <span className="eyebrow">Situation at T+{hour.toFixed(0)}h</span>
            <span className="flex items-center gap-1.5">
              <FpsChip className="!px-1.5 !py-0 !text-[9px]" />
              <span className="num text-[10px] text-[var(--hs-faint)]">/{duration}h</span>
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {kpis.map((x) => (
              <div key={x.label} className="rounded-lg border border-[var(--hs-line)] bg-black/20 p-2" title={x.tip}>
                <div className="text-[10px] leading-tight text-[var(--hs-dim)]">{x.label}</div>
                <div className="num mt-0.5 text-lg leading-tight">
                  {x.value} <span className="text-[10px] text-[var(--hs-faint)]">{x.unit}</span>
                </div>
                <div className="mt-1">
                  <Badge kind={x.kind} />
                </div>
              </div>
            ))}
            {!m && <div className="col-span-2 text-xs text-[var(--hs-dim)]">{ready ? 'Loading metrics...' : 'Waiting for the solver...'}</div>}
          </div>
          <div className="mt-3">
            <Legend flow={layers.flow} />
            {view3d && <Legend3D />}
          </div>
        </Panel>
        {station && (
          <Panel className="min-h-0 flex-1">
            <StationPanel regionId={region.data.id} station={station} probe={m?.probes[station.external_id]} frameInterval={frameInterval} onClose={() => setStation(null)} />
          </Panel>
        )}
        {source && sourceCard}
      </div>

      {gesture.error && (
        <div className="glass absolute left-1/2 top-16 z-20 -translate-x-1/2 px-3 py-2 text-xs text-amber-200" role="status">
          {gesture.error}
        </div>
      )}
      {/* cinematic playback: letterbox and a large clock; both show real simulated time */}
      <div className="hs-letterbox top-0" aria-hidden="true" />
      <div className="hs-letterbox bottom-0" aria-hidden="true" />
      <div className="hs-cinema-clock num" aria-hidden="true">
        T+{hour.toFixed(1)}h
        <span>
          {m ? `${fmt(m.affected_area_km2[k], 0)} km2 modelled affected area · ` : ''}simulated, {duration} h run · move to restore controls
        </span>
      </div>

      {/* job progress */}
      {jobId && !(job.done && job.last?.status === 'succeeded') && (
        <div className="absolute left-1/2 top-24 z-20 -translate-x-1/2">
          <JobProgress events={job.events} transport={job.transport} title="Simulation job" onCancel={() => apiPost(`/api/v1/jobs/${jobId}/cancel`).catch(() => undefined)} />
        </div>
      )}
      {!!err && (
        <div className="absolute left-1/2 top-24 z-20 w-[360px] -translate-x-1/2">
          <ErrorNote error={err} onRetry={run_} />
        </div>
      )}

      {/* bottom timeline (+ mobile sheet: the right column is hidden below md) */}
      <div className="absolute bottom-3 left-3 right-3 z-10">
        <div className="mb-2 space-y-2 md:hidden">
          {view3d && !station && !source && (
            <Panel className="p-1">
              <Legend3D />
            </Panel>
          )}
          {station && (
            <Panel className="max-h-[42vh] overflow-y-auto">
              <StationPanel regionId={region.data.id} station={station} probe={m?.probes[station.external_id]} frameInterval={frameInterval} onClose={() => setStation(null)} />
            </Panel>
          )}
          {sourceCard}
          {m && !station && !source && (
            <Panel className="grid grid-cols-3 gap-1 p-2" data-testid="kpis-compact">
              {kpis.slice(0, 3).map((x) => (
                <div key={x.label} title={x.tip}>
                  <div className="truncate text-[9px] leading-tight text-[var(--hs-dim)]">{x.label.replace('Modelled affected', 'Affected').replace('Total mass proxy', 'Mass proxy').replace('Peak concentration', 'Peak')}</div>
                  <div className="num text-sm leading-tight">
                    {x.value} <span className="text-[9px] text-[var(--hs-faint)]">{x.unit}</span>
                  </div>
                  <div className="text-[9px] uppercase tracking-wide text-[var(--hs-faint)]">{x.kind} - T+{hour.toFixed(0)}h</div>
                </div>
              ))}
            </Panel>
          )}
        </div>
        <Panel className="flex flex-col lg:flex-row lg:items-stretch">
          <div className="min-w-0 flex-1">
            <Timeline duration={duration} frameInterval={frameInterval} buffered={frames.buffered} frameCount={run.data?.frame_count ?? 0} />
            <div className="hidden px-3 pb-2 text-[10px] text-[var(--hs-faint)] sm:block">
              Space play/pause - arrow keys step {frameInterval} h frames - click the chart to seek. Frames are the solver's float32 output, interpolated between saved steps.
            </div>
          </div>
          {m && (
            <div className="hidden w-[340px] border-l border-[var(--hs-line)] p-2 lg:block" data-testid="mini-chart">
              <TimeChart hours={m.time_h} unit="km2" yLabel="Affected area" height={70} series={[{ name: 'Area >= threshold', color: '#f59e0b', values: m.affected_area_km2 }]} />
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}
