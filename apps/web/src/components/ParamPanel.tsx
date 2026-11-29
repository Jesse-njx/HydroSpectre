import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, type LiveWind, type ScenarioParams } from '../lib/api'
import { Icon } from './ui'
import { LiveWindReading } from './LiveWind'

export function effectiveCurrent(p: ScenarioParams): { u: number; v: number } {
  const to = (((p.wind.direction_deg + 180) % 360) * Math.PI) / 180
  return {
    u: p.current.u_mps + p.wind_drift_factor * p.wind.speed_mps * Math.sin(to),
    v: p.current.v_mps + p.wind_drift_factor * p.wind.speed_mps * Math.cos(to),
  }
}

function Field({
  label,
  unit,
  min,
  max,
  step,
  value,
  onChange,
  tip,
  scale = 1,
  testid,
}: {
  label: string
  unit: string
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
  tip: string
  scale?: number
  testid?: string
}) {
  const shown = value / scale
  const [text, setText] = useState(String(+shown.toFixed(4)))
  useEffect(() => setText(String(+shown.toFixed(4))), [shown])
  const invalid = !(Number(text) >= min && Number(text) <= max)
  return (
    <div className="py-1.5">
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="flex items-center gap-1 text-xs text-[var(--hs-dim)]" title={tip}>
          {label}
          <Icon name="info" size={12} className="opacity-60" />
        </label>
        <div className="flex items-center gap-1">
          <input
            className="hs-input"
            aria-label={`${label} (${unit})`}
            data-testid={testid}
            inputMode="decimal"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              const n = Number(e.target.value)
              if (e.target.value !== '' && Number.isFinite(n) && n >= min && n <= max) onChange(n * scale)
            }}
            style={invalid ? { borderColor: '#fb7185' } : undefined}
            aria-invalid={invalid}
          />
          <span className="w-14 text-[10px] text-[var(--hs-faint)]">{unit}</span>
        </div>
      </div>
      <input
        type="range"
        className="hs-range w-full"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, shown))}
        aria-label={`${label} slider`}
        style={{ ['--fill' as string]: `${((shown - min) / (max - min)) * 100}%` }}
        onChange={(e) => onChange(Number(e.target.value) * scale)}
      />
      {invalid && <div className="mt-0.5 text-[10px] text-rose-300">Allowed range {min} - {max} {unit}</div>}
    </div>
  )
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

export function ParamPanel({
  base,
  draft,
  setDraft,
  onRun,
  canRun,
  busy,
  onLiveWind,
}: {
  base: ScenarioParams
  draft: ScenarioParams
  setDraft: (p: ScenarioParams) => void
  onRun: () => void
  canRun: boolean
  busy: boolean
  /** Called with the reading that was applied to the draft (for provenance in the run name). */
  onLiveWind?: (w: Extract<LiveWind, { available: true }>) => void
}) {
  const qc = useQueryClient()
  const [wind, setWind] = useState<LiveWind | null>(null)
  const [windBusy, setWindBusy] = useState(false)
  const [windErr, setWindErr] = useState<string | null>(null)
  const applyLiveWind = async () => {
    setWindBusy(true)
    setWindErr(null)
    try {
      const w = await qc.fetchQuery({ queryKey: ['live-wind'], staleTime: 60_000, queryFn: () => apiGet<LiveWind>('/api/v1/weather/wind') })
      setWind(w)
      if (w.available && w.speed_mps <= 25) {
        const n = structuredClone(draft)
        n.wind = { speed_mps: w.speed_mps, direction_deg: w.direction_deg }
        setDraft(n)
        onLiveWind?.(w)
      } else if (w.available) setWindErr(`Live wind ${w.speed_mps} m/s is above the model's 25 m/s limit; not applied.`)
    } catch (e) {
      setWindErr(`Could not reach the HydroSpectre API for live wind (${e instanceof Error ? e.message : 'error'}). The manual value is kept.`)
    } finally {
      setWindBusy(false)
    }
  }
  const liveApplied = !!wind?.available && draft.wind.speed_mps === wind.speed_mps && draft.wind.direction_deg === wind.direction_deg
  const upd = (f: (p: ScenarioParams) => void) => {
    const n = structuredClone(draft)
    f(n)
    setDraft(n)
  }
  // same query key as Satellite Intel, so the cached imagery list is shared
  const imagery = useQuery({
    queryKey: ['imagery', draft.region_id],
    staleTime: Infinity,
    queryFn: () => apiGet<{ items: { date: string; metadata: { event_title?: string } }[] }>(`/api/v1/imagery?region_id=${draft.region_id}`).then((r) => r.items),
  })
  const icDates = useMemo(() => {
    const m = new Map<string, string>()
    for (const it of imagery.data ?? []) if (!m.has(it.date)) m.set(it.date, it.metadata.event_title ?? '')
    return [...m.entries()].sort()
  }, [imagery.data])
  const eff = effectiveCurrent(draft)
  const sources = [draft.source, ...draft.additional_sources]
  const changed = JSON.stringify(base) !== JSON.stringify(draft)
  return (
    <div className="flex h-full flex-col" data-testid="param-panel">
      <div className="flex items-center justify-between px-3 pt-3">
        <div>
          <div className="eyebrow">Scenario parameters</div>
          <div className="text-[11px] text-[var(--hs-faint)]">Particles preview the flow instantly; Run computes the field.</div>
        </div>
        <button className="btn !px-2 !py-1 text-xs" onClick={() => setDraft(structuredClone(base))} disabled={!changed}>
          Reset
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3">
        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="eyebrow">Weather</span>
          <button className="btn !px-2 !py-0.5 text-[11px]" onClick={applyLiveWind} disabled={windBusy} data-testid="use-live-wind" title="Fetch the current 10 m wind for the western basin (Open-Meteo, via the HydroSpectre server) and put it into the draft">
            {windBusy ? 'Fetching...' : 'Use live wind'}
          </button>
        </div>
        {(wind || windErr) && (
          <div className="mt-1 rounded-md border border-cyan-400/20 bg-cyan-400/[0.05] px-2 py-1.5">
            {wind && <LiveWindReading data={wind} />}
            {windErr && <div className="text-[11px] text-amber-200">{windErr}</div>}
            {wind?.available && (
              <div className="mt-1 text-[10px] text-cyan-200">{liveApplied ? 'Applied to the draft below. Press Apply & run to rerun the solver with it.' : 'Draft edited since; the live value is no longer applied.'}</div>
            )}
          </div>
        )}
        <Field label="Wind speed" unit="m/s" min={0} max={25} step={0.5} value={draft.wind.speed_mps} onChange={(v) => upd((p) => (p.wind.speed_mps = v))} tip="10 m wind speed. Surface drift = drift factor x wind speed, blowing downwind." testid="wind-speed" />
        <Field
          label={`Wind from (${COMPASS[Math.round(draft.wind.direction_deg / 45) % 8]})`}
          unit="deg"
          min={0}
          max={360}
          step={5}
          value={draft.wind.direction_deg}
          onChange={(v) => upd((p) => (p.wind.direction_deg = v))}
          tip="Meteorological convention: the direction the wind blows FROM (225 = south-west)."
          testid="wind-dir"
        />
        <div className="eyebrow mt-3">Background current</div>
        <Field label="Eastward (u)" unit="m/s" min={-1} max={1} step={0.01} value={draft.current.u_mps} onChange={(v) => upd((p) => (p.current.u_mps = v))} tip="Uniform background current, positive = east. Simplification: real Lake Erie circulation is 3-D and variable." testid="cur-u" />
        <Field label="Northward (v)" unit="m/s" min={-1} max={1} step={0.01} value={draft.current.v_mps} onChange={(v) => upd((p) => (p.current.v_mps = v))} tip="Positive = north." testid="cur-v" />
        <div className="mt-1 rounded-md bg-white/5 px-2 py-1.5 text-[11px] text-[var(--hs-dim)]">
          Effective drift (derived): <span className="num text-[var(--hs-text)]">u {eff.u.toFixed(3)}, v {eff.v.toFixed(3)} m/s</span>
          <div className="text-[10px] text-[var(--hs-faint)]">= current + {draft.wind_drift_factor * 100}% of wind (disclosed simplification)</div>
        </div>
        <div className="eyebrow mt-3">Sources (load, RU*km2/h)</div>
        {sources.map((s, k) => (
          <Field
            key={s.id}
            label={s.name.replace(/ \(.+\)$/, '')}
            unit="RU*km2/h"
            min={0}
            max={1000}
            step={5}
            value={s.intensity}
            onChange={(v) => upd((p) => (k === 0 ? (p.source.intensity = v) : (p.additional_sources[k - 1].intensity = v)))}
            tip={`${s.kind.replace('_', ' ')} source. Continuous input in mass-proxy units per hour, spread over a Gaussian of ${s.radius_m / 1000} km.`}
            testid={`src-${s.id}`}
          />
        ))}
        <div className="eyebrow mt-3">Transport</div>
        <Field label="Horizontal diffusivity" unit="m2/s" min={1} max={1000} step={1} value={draft.diffusion_m2s} onChange={(v) => upd((p) => (p.diffusion_m2s = v))} tip="Eddy diffusivity D. Typical large-lake values 10-100 m2/s at km scales." />
        <Field label="Decay rate" unit="x1e-6 /s" min={0} max={100} step={0.5} scale={1e-6} value={draft.decay_per_s} onChange={(v) => upd((p) => (p.decay_per_s = v))} tip="First-order loss k. 2e-6 /s ~ 5.8-day e-folding time." />
        <div className="eyebrow mt-3">Initial state</div>
        <div className="py-1.5">
          <select
            id="ic"
            aria-label="Initial state"
            data-testid="initial-condition"
            className="hs-input !w-full !text-left"
            value={draft.initial_condition_id ?? ''}
            onChange={(e) => upd((p) => (p.initial_condition_id = e.target.value || null))}
          >
            <option value="">Clean lake (C = 0 everywhere)</option>
            {icDates.map(([d, title]) => (
              <option key={d} value={`modis-chl-${d}`}>
                MODIS chl-a 8-day, {d}{title ? ` - ${title}` : ''}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[10px] leading-snug text-[var(--hs-faint)]" title={draft.initial_condition_id ? 'Satellite-derived start: C0 = chl-a / 10 (mg m-3 to RU) on water cells; cloud gaps start at 0. A visual analogue, not a calibrated nutrient field.' : undefined}>
            {draft.initial_condition_id
              ? 'C0 = chl-a / 10 on water cells (visual analogue, not calibrated).'
              : 'Start from zero, so every unit of RU comes from the sources you set.'}
          </p>
        </div>
        <div className="py-1.5">
          <label className="mb-1 block text-xs text-[var(--hs-dim)]" htmlFor="dur">
            Duration
          </label>
          <select
            id="dur"
            className="hs-input !w-full !text-left"
            value={draft.duration_hours}
            onChange={(e) =>
              upd((p) => {
                p.duration_hours = Number(e.target.value)
                p.frame_interval_hours = p.duration_hours > 96 ? 3 : 2
              })
            }
          >
            {[24, 48, 72, 96, 120, 168].map((h) => (
              <option key={h} value={h}>
                {h} h
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="border-t border-[var(--hs-line)] p-3">
        <button className="btn btn-primary w-full justify-center" onClick={onRun} disabled={!canRun || busy} data-testid="run-sim">
          <Icon name="play" /> {busy ? 'Running...' : changed ? 'Apply & run simulation' : 'Re-run simulation'}
        </button>
        {!canRun && <p className="mt-1 text-[11px] text-amber-300">Viewer role: running simulations requires the analyst role.</p>}
      </div>
    </div>
  )
}
