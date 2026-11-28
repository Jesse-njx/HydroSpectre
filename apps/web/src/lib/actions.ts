import { apiPost, uuid, type JobAccepted, type Scenario, type ScenarioParams } from './api'

/** Create a scenario from params and start a simulation job (Idempotency-Key protects double clicks). */
export async function createAndRun(params: ScenarioParams, seed: number, name?: string) {
  const scen = await apiPost<Scenario>('/api/v1/scenarios', { ...params, name: name ?? params.name, seed })
  const job = await apiPost<JobAccepted>('/api/v1/simulations', { scenario_id: scen.id }, { 'Idempotency-Key': uuid() })
  return { scenario: scen, job }
}

export interface InterventionSpec {
  kind: 'agricultural_runoff_reduction' | 'wastewater_treatment_upgrade' | 'wetland_buffer' | 'source_reduction'
  reduction_fraction: number
  area_id?: 'maumee_bay' | 'sandusky_bay'
  source_ids?: string[]
}

export async function startComparison(baselineScenarioId: string, interventions: InterventionSpec[]) {
  return apiPost<JobAccepted>('/api/v1/comparisons', { baseline_scenario_id: baselineScenarioId, interventions }, { 'Idempotency-Key': uuid() })
}

export async function downloadReport(body: { run_id?: string; comparison_id?: string; format: 'json' | 'csv' | 'md' }) {
  const r = await apiPost<{ download_url: string; sha256: string }>('/api/v1/reports', body)
  const a = document.createElement('a')
  a.href = r.download_url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return r
}

/** Apply AI-commander overrides to a copy of the scenario parameters. */
export function applyOverrides(p: ScenarioParams, o: Record<string, number>): ScenarioParams {
  const n = structuredClone(p)
  if (o.wind_speed_mps !== undefined) n.wind.speed_mps = o.wind_speed_mps
  if (o.wind_direction_deg !== undefined) n.wind.direction_deg = o.wind_direction_deg
  if (o.current_u_mps !== undefined) n.current.u_mps = o.current_u_mps
  if (o.current_v_mps !== undefined) n.current.v_mps = o.current_v_mps
  if (o.diffusion_m2s !== undefined) n.diffusion_m2s = o.diffusion_m2s
  if (o.decay_per_s !== undefined) n.decay_per_s = o.decay_per_s
  if (o.duration_hours !== undefined) {
    n.duration_hours = o.duration_hours
    n.frame_interval_hours = o.duration_hours % 2 === 0 ? (o.duration_hours > 96 ? (o.duration_hours % 3 === 0 ? 3 : 2) : 2) : 1
  }
  if (o.source_intensity_factor !== undefined) {
    n.source.intensity = +(n.source.intensity * o.source_intensity_factor).toFixed(3)
    n.additional_sources = n.additional_sources.map((s) => ({ ...s, intensity: +(s.intensity * o.source_intensity_factor).toFixed(3) }))
  }
  return n
}
