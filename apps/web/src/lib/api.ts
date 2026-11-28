// Same-origin API client. The browser never holds provider secrets; it only has an HttpOnly session cookie
// plus a CSRF token returned by /auth/session that is echoed on every state-changing request.

export class ApiError extends Error {
  status: number
  code: string
  retryAfter?: number
  errors?: { loc: string[]; msg: string }[]
  constructor(status: number, code: string, detail: string, retryAfter?: number, errors?: { loc: string[]; msg: string }[]) {
    super(detail)
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
    this.errors = errors
  }
}

let csrfToken: string | null = null
export const setCsrf = (t: string | null) => {
  csrfToken = t
}

async function parse(res: Response) {
  if (res.ok) {
    if (res.status === 204) return null
    return res.json()
  }
  let body: { code?: string; detail?: string; errors?: { loc: string[]; msg: string }[] } = {}
  try {
    body = await res.json()
  } catch {
    /* non-JSON error */
  }
  const ra = res.headers.get('Retry-After')
  if (res.status === 401) window.dispatchEvent(new CustomEvent('hs:unauthorized'))
  throw new ApiError(res.status, body.code ?? 'http_error', body.detail ?? `Request failed (${res.status})`, ra ? Number(ra) : undefined, body.errors)
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', signal, headers: { Accept: 'application/json' } })
  return parse(res)
}

export async function apiPost<T>(path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return parse(res)
}

export async function fetchFrame(url: string, signal?: AbortSignal): Promise<{ data: Float32Array; shape: [number, number] }> {
  const res = await fetch(url, { credentials: 'same-origin', signal })
  if (!res.ok) await parse(res)
  const shape = (res.headers.get('X-Frame-Shape') ?? '0,0').split(',').map(Number) as [number, number]
  const buf = await res.arrayBuffer()
  return { data: new Float32Array(buf), shape }
}

export const uuid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`

// ---------------------------------------------------------------- types
export type Role = 'viewer' | 'analyst' | 'admin'
export interface SessionInfo {
  user: { id: string; display_name: string; role: Role }
  workspace: { id: string; name: string }
  csrf_token: string
  expires_at: string
  ai_requests_used?: number
  ai_requests_limit?: number
}
export interface SourcePreset {
  id: string
  name: string
  kind: 'agricultural_tributary' | 'municipal_point' | 'generic'
  lat: number
  lon: number
  default_intensity: number
  radius_m: number
  note: string
}
export interface Region {
  id: string
  slug: string
  name: string
  bounds: { lon_min: number; lat_min: number; lon_max: number; lat_max: number }
  grid: { nx: number; ny: number; dx_m: number; dy_m: number; water_cells: number; cell_area_km2: number }
  projection: { name: string; definition: string }
  water_geometry: GeoJSON.Geometry
  source: DataSourceRef
  mask: { nx: number; ny: number; data: string }
  presets: {
    sources: SourcePreset[]
    wetland_zones: { id: string; name: string; bbox: { lon_min: number; lat_min: number; lon_max: number; lat_max: number } }[]
    views: Record<string, { center: [number, number]; zoom: number; pitch: number; bearing: number }>
  }
}
export interface DataSourceRef {
  id: string
  external_id: string
  title: string
  publisher: string
  url: string
  license: string
  license_url: string
  retrieved_at: string | null
  checksum: string
}
export interface SourceParams {
  id: string
  name: string
  kind: SourcePreset['kind']
  lat: number
  lon: number
  intensity: number
  radius_m: number
}
export interface ScenarioParams {
  region_id: string
  name: string
  source: SourceParams
  additional_sources: SourceParams[]
  initial_condition_id: string | null
  wind: { speed_mps: number; direction_deg: number }
  wind_drift_factor: number
  current: { u_mps: number; v_mps: number }
  diffusion_m2s: number
  decay_per_s: number
  duration_hours: number
  frame_interval_hours: 1 | 2 | 3 | 6
  threshold_ru: number
  wetland_zones: { zone_id: string; removal_fraction: number }[]
}
export interface Scenario {
  id: string
  name: string
  region_id: string
  params: ScenarioParams
  seed: number
  is_seed: boolean
  derived: { effective_u_mps: number; effective_v_mps: number; note: string }
  created_at: string
}
export interface Metrics {
  time_h: number[]
  mass_proxy: number[]
  mean: number[]
  max: number[]
  affected_area_km2: number[]
  centroid_ij: ([number, number] | null)[]
  threshold: number
  cell_area_km2: number
  water_cells: number
  units: Record<string, string>
  probes: Record<string, number[]>
}
export interface Run {
  id: string
  scenario_id: string
  status: string
  model_version: string
  input_hash: string
  frame_count: number
  job_id: string | null
  is_seed: boolean
  created_at: string
  finished_at: string | null
  diagnostics: Record<string, number | string | number[]>
  stats?: { final_mass_proxy: number; peak_max: number; peak_affected_area_km2: number; threshold_ru: number; time_h: number[] }
  scenario?: Scenario
}
export interface JobAccepted {
  job_id: string
  status: string
  events_url: string
  run_id?: string
  comparison_id?: string
}
export interface JobEvent {
  id: string
  job_id: string
  seq: number
  stage: string
  status: string
  progress: number
  message: string
  ts: string
}
export interface AlignedRow {
  time_h: number
  baseline_mass: number
  intervention_mass: number
  mass_diff: number
  mass_pct_change: number | null
  baseline_area_km2: number
  intervention_area_km2: number
  area_diff_km2: number
  area_pct_change: number | null
  baseline_max: number
  intervention_max: number
}
export interface Comparison {
  id: string
  status: string
  baseline_scenario_id: string
  intervention_scenario_id: string
  baseline_run_id: string
  intervention_run_id: string
  interventions: { kind: string; reduction_fraction: number; area_id?: string | null }[]
  metric_definition: Record<string, string | number>
  result: {
    applied?: Record<string, unknown>[]
    aligned?: AlignedRow[]
    summary?: {
      final_time_h: number
      final_mass_pct_change: number | null
      final_area_pct_change: number | null
      final_max_pct_change: number | null
      peak_area_baseline_km2: number
      peak_area_intervention_km2: number
      peak_area_pct_change: number | null
    }
    threshold_ru?: number
    note?: string
    baseline_run_reused?: boolean
  }
  assumptions: string[]
  job_id: string | null
}
export interface Station {
  id: string
  external_id: string
  name: string
  kind: string
  lat: number
  lon: number
  source: DataSourceRef
  metrics: string[]
  last_observed_at: string | null
  media_key: string | null
}
export interface Observation {
  id: string
  station_id: string
  station: string
  metric: string
  value: number | null
  unit: string
  observed_at: string
  quality_flag: string
}
export interface Capabilities {
  ai: {
    mode: string
    live_available: boolean
    model: string | null
    primary?: { configured: boolean; requested_model: string | null; timeout_s: number }
    fallback_model?: { configured: boolean; requested_model: string | null; timeout_s: number }
    /** Server-side reachability probe of the model endpoint; absent when the probe is off. */
    endpoint_probe?: { ok: boolean | null; latency_ms?: number | null; checked_at?: number | null } | null
  }
  database: string
  model_version: string
  demo_login: boolean
}
export interface ConsoleKpi {
  id: string
  label: string
  value: number | null
  unit: string
  kind: 'measured' | 'simulated' | 'derived' | 'workspace'
  how: string
  link: string | null
  breakdown?: Record<string, number>
}
export interface AttentionItem {
  id: string
  severity: 'high' | 'medium' | 'info'
  kind: 'measured' | 'simulated' | 'workspace'
  title: string
  detail: string
  link: string
}
export interface ConsoleSummary {
  generated_at: string
  user: { display_name: string; role: Role }
  baseline: { run_id: string; peak_area_km2: number; final_mass_proxy: number; duration_h: number; threshold_ru: number; frame_count: number } | null
  kpis: ConsoleKpi[]
  attention: AttentionItem[]
}
export type LiveWind =
  | {
      available: true
      speed_mps: number
      direction_deg: number
      observed_at: string
      fetched_at: string
      interval_s: number
      grid_point: { lat: number; lon: number }
      location: { lat: number; lon: number; name: string }
      source: { name: string; url: string; license: string; attribution: string }
      kind: 'model_analysis'
      kind_label: string
      cached: boolean
      cache_age_s: number
    }
  | {
      available: false
      reason: string
      detail: string
      fetched_at: string
      source: { name: string; url: string; license: string; attribution: string }
    }
