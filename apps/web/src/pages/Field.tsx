import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import clsx from 'clsx'
import { apiGet, type Observation, type Region, type Station } from '../lib/api'
import { useRegion, useStations } from '../lib/queries'
import { Badge, ErrorNote, Panel, fmt } from '../components/ui'
import { METRIC_LABEL, MediaCredit, MediaFigure, StationPanel, useMedia } from '../components/StationPanel'

async function allObs(regionId: string, stationId: string, metric: string) {
  const out: Observation[] = []
  let cursor: string | null = null
  for (let k = 0; k < 20; k++) {
    const qs: string = new URLSearchParams({ region_id: regionId, station_id: stationId, metric, limit: '100', ...(cursor ? { cursor } : {}) }).toString()
    const r: { items: Observation[]; next_cursor: string | null } = await apiGet(`/api/v1/observations?${qs}`)
    out.push(...r.items)
    cursor = r.next_cursor
    if (!cursor) break
  }
  return out
}

function ObsChart({ obs, unit }: { obs: Observation[]; unit: string }) {
  const pts = obs.filter((o) => o.value !== null)
  if (pts.length < 2) return <p className="text-xs text-[var(--hs-dim)]">Not enough measured values for a trend.</p>
  const W = 960
  const H = 220
  const p = { l: 44, r: 12, t: 10, b: 24 }
  const t = pts.map((o) => Date.parse(o.observed_at))
  const t0 = Math.min(...t)
  const t1 = Math.max(...t)
  const vs = pts.map((o) => o.value!)
  const vmin = Math.min(0, ...vs)
  const vmax = Math.max(...vs) * 1.08 || 1
  const X = (x: number) => p.l + ((x - t0) / (t1 - t0 || 1)) * (W - p.l - p.r)
  const Y = (v: number) => H - p.b - ((v - vmin) / (vmax - vmin)) * (H - p.t - p.b)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Measured trend in ${unit}`}>
      {[vmin, (vmin + vmax) / 2, vmax].map((v) => (
        <g key={v}>
          <line x1={p.l} x2={W - p.r} y1={Y(v)} y2={Y(v)} stroke="rgba(148,197,255,0.1)" />
          <text x={p.l - 4} y={Y(v) + 3} fontSize="11" textAnchor="end" fill="#8ea3bf" fontFamily="JetBrains Mono">
            {v.toFixed(v < 10 ? 1 : 0)}
          </text>
        </g>
      ))}
      <polyline fill="none" stroke="#34d399" strokeWidth="1.6" points={pts.map((o, i) => `${X(t[i])},${Y(o.value!)}`).join(' ')} />
      {pts.map((o, i) => (
        <circle key={o.id} cx={X(t[i])} cy={Y(o.value!)} r="2.6" fill="#34d399">
          <title>{`${o.observed_at.slice(0, 10)}: ${o.value} ${o.unit} (${o.quality_flag})`}</title>
        </circle>
      ))}
      {[t0, t1].map((x) => (
        <text key={x} x={X(x)} y={H - 6} fontSize="11" textAnchor={x === t0 ? 'start' : 'end'} fill="#8ea3bf" fontFamily="JetBrains Mono">
          {new Date(x).toISOString().slice(0, 10)}
        </text>
      ))}
    </svg>
  )
}

function Locator({ region, stations, selected, onPick }: { region: Region; stations: Station[]; selected: Station | null; onPick: (s: Station) => void }) {
  const b = { x0: -83.6, x1: -82.2, y0: 41.35, y1: 42.15 }
  const k = Math.cos((41.8 * Math.PI) / 180)
  const W = 300
  const H = (W * (b.y1 - b.y0)) / ((b.x1 - b.x0) * k)
  const P = (lon: number, lat: number) => [((lon - b.x0) / (b.x1 - b.x0)) * W, ((b.y1 - lat) / (b.y1 - b.y0)) * H]
  const g = region.water_geometry
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
  const d = polys.flatMap((poly) => poly.map((ring) => 'M' + ring.map(([x, y]) => P(x, y).map((v) => v.toFixed(1)).join(',')).join('L') + 'Z')).join('')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg bg-[#0a1424]" role="img" aria-label="Western basin locator map">
      <path d={d} fill="#0a2a4a" stroke="#5eead4" strokeWidth="0.8" fillRule="evenodd" />
      {stations.map((s) => {
        const [x, y] = P(s.lon, s.lat)
        if (x < 0 || x > W || y < 0 || y > H) return null
        return (
          <g key={s.id} className="cursor-pointer" onClick={() => onPick(s)}>
            <circle cx={x} cy={y} r={selected?.id === s.id ? 6 : 4} fill={s.kind === 'buoy' ? '#a78bfa' : '#22d3ee'} stroke="#fff" strokeWidth={selected?.id === s.id ? 1.5 : 0} />
            <text x={x + 6} y={y + 3} fontSize="8" fill="#cffafe" fontFamily="JetBrains Mono">
              {s.external_id}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

export default function Field() {
  const region = useRegion()
  const stations = useStations(region.data?.id)
  const media = useMedia()
  const [sp, setSp] = useSearchParams()
  const [sel, setSel_] = useState<Station | null>(null)
  // the station is part of the URL so console rows and map clicks deep-link to a station's detail
  const setSel = (s: Station | null) => {
    setSel_(s)
    setSp(s ? { station: s.external_id } : {}, { replace: true })
  }
  const [metric, setMetric] = useState(() => sp.get('metric') ?? 'water_temperature')
  const wanted = sp.get('station') ?? 'WE2'
  // a deep link (console row, map click) scrolls straight to that station's measurements
  const detailRef = useRef<HTMLDivElement>(null)
  const deepLinked = useRef(!!sp.get('station'))
  const listReady = !!stations.data
  useEffect(() => {
    if (deepLinked.current && listReady && detailRef.current) {
      deepLinked.current = false
      detailRef.current.scrollIntoView({ block: 'start' })
    }
  }, [listReady])
  const station = sel ?? stations.data?.find((s) => s.external_id === wanted) ?? stations.data?.find((s) => s.external_id === 'WE2') ?? null
  const metrics = useMemo(() => [...new Set((stations.data ?? []).flatMap((s) => s.metrics))].sort(), [stations.data])
  const obs = useQuery({
    queryKey: ['obs-all', station?.id, metric],
    enabled: !!station && !!region.data,
    queryFn: () => allObs(region.data!.id, station!.id, metric),
  })

  if (region.isError || stations.isError) return <div className="p-6"><ErrorNote error={region.error ?? stations.error} /></div>
  if (!region.data || !stations.data) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading stations...</div>
  const unit = obs.data?.find((o) => o.unit)?.unit ?? ''

  return (
    <div className="absolute inset-0 overflow-y-auto p-2" data-testid="field">
      <div className="grid gap-2 xl:grid-cols-[1fr_360px]">
        <div className="space-y-2">
          <Panel className="p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="eyebrow">Field Operations</div>
                <h1 className="font-[family-name:var(--font-display)] text-lg font-semibold">Western Lake Erie monitoring network</h1>
                <p className="text-xs text-[var(--hs-dim)]">NOAA GLERL weekly HAB sampling (current-season, provisional) and NDBC buoy 45005 on historical bloom dates. Cached snapshots; not live feeds. Photos are representative of the programme, not necessarily of each site.</p>
              </div>
              <Badge kind="measured" />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {stations.data.map((s) => (
                <button key={s.id} onClick={() => setSel(s)} className={clsx('overflow-hidden rounded-xl border text-left', station?.id === s.id ? 'border-cyan-400/70' : 'border-[var(--hs-line)]')} data-testid={`station-${s.external_id}`}>
                  <MediaFigure media={media.data?.find((m) => m.key === s.media_key)} className="h-24 [&_img]:rounded-none" hideCaption />
                  <div className="p-2">
                    <div className="text-sm font-semibold">{s.name}</div>
                    <div className="num text-[10px] text-[var(--hs-faint)]">
                      {s.metrics.length} metrics - last {s.last_observed_at?.slice(0, 10) ?? 'n/a'}
                    </div>
                    <MediaCredit media={media.data?.find((m) => m.key === s.media_key)} className="mt-0.5 block text-[8.5px] leading-tight text-[var(--hs-faint)]" plain />
                  </div>
                </button>
              ))}
            </div>
          </Panel>
          <Panel className="scroll-mt-2 p-3" ref={detailRef} data-testid="station-detail">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow">Observation timeline</span>
              <select className="hs-input !w-auto" value={station?.id ?? ''} onChange={(e) => setSel(stations.data!.find((s) => s.id === e.target.value) ?? null)} aria-label="Station filter">
                {stations.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select className="hs-input !w-auto" value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="Metric filter">
                {metrics.map((m) => (
                  <option key={m} value={m}>
                    {METRIC_LABEL[m] ?? m}
                  </option>
                ))}
              </select>
              <span className="ml-auto text-xs text-[var(--hs-dim)]">{obs.data?.length ?? 0} records</span>
            </div>
            <div className="mt-2">
              {obs.isLoading ? <p className="text-xs text-[var(--hs-dim)]">Loading...</p> : obs.data && obs.data.length ? <ObsChart obs={obs.data} unit={unit} /> : <p className="text-xs text-[var(--hs-dim)]">No {METRIC_LABEL[metric] ?? metric} data at this station: unavailable.</p>}
            </div>
            {obs.data && obs.data.length > 0 && (
              <div className="mt-2 max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[var(--hs-panel-solid)] text-left text-[var(--hs-dim)]">
                    <tr>
                      <th className="py-1">Date (UTC)</th>
                      <th>Value</th>
                      <th>Unit</th>
                      <th>Quality flag</th>
                    </tr>
                  </thead>
                  <tbody>
                    {obs.data.slice(-80).map((o) => (
                      <tr key={o.id} className="border-t border-[var(--hs-line)]">
                        <td className="num py-0.5">{o.observed_at.slice(0, 16).replace('T', ' ')}</td>
                        <td className="num">{o.value === null ? 'BDL' : fmt(o.value, 3)}</td>
                        <td>{o.unit}</td>
                        <td className="text-[var(--hs-faint)]">{o.quality_flag}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
        <div className="space-y-2">
          <Panel className="p-3">
            <div className="eyebrow mb-2">Locator</div>
            <Locator region={region.data} stations={stations.data} selected={station} onPick={setSel} />
          </Panel>
          {station && (
            <Panel>
              <StationPanel regionId={region.data.id} station={station} onClose={() => setSel(null)} />
            </Panel>
          )}
          <Panel className="p-3 text-[11px] text-[var(--hs-dim)]">
            <Badge kind="illustrative">Not implemented</Badge>
            <p className="mt-1" title="HydroSpectre has no access to live field cameras, so none are shown. pH is not reported in the GLERL datashare and is shown as unavailable.">No live camera feeds; pH is not in the GLERL datashare.</p>
          </Panel>
        </div>
      </div>
    </div>
  )
}
