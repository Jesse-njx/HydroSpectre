import { useQuery } from '@tanstack/react-query'
import { apiGet, type Observation, type Station } from '../lib/api'
import { useApp } from '../lib/store'
import { AboutData, Badge, Icon, fmt } from './ui'

export const METRIC_LABEL: Record<string, string> = {
  water_temperature: 'Water temperature',
  dissolved_oxygen: 'Dissolved oxygen',
  chlorophyll_a: 'Chlorophyll-a (extracted)',
  particulate_microcystin: 'Particulate microcystin',
  turbidity: 'Turbidity',
  secchi_depth: 'Secchi depth',
  specific_conductance: 'Specific conductance',
  phycocyanin: 'Phycocyanin (extracted)',
  wind_speed: 'Wind speed',
  wind_direction: 'Wind direction (from)',
  ph: 'pH',
}

export interface MediaInfo {
  key: string
  url: string
  attribution: { title: string; author: string; license: string; license_url: string; landing_page: string; captured_at: string }
}

export function useMedia() {
  return useQuery({ queryKey: ['media'], staleTime: Infinity, queryFn: () => apiGet<{ items: MediaInfo[] }>('/api/v1/media').then((r) => r.items) })
}

export function useLatestObs(regionId: string, station: Station | null) {
  return useQuery({
    queryKey: ['latest-obs', station?.id],
    enabled: !!station,
    queryFn: async () => {
      const out: Record<string, Observation> = {}
      await Promise.all(
        station!.metrics.map(async (m) => {
          // pages are ordered oldest -> newest; walk to the last page (small: <= ~50 rows per metric)
          let cursor: string | null = null
          let last: Observation | undefined
          for (let k = 0; k < 10; k++) {
            const qs: string = new URLSearchParams({ region_id: regionId, station_id: station!.id, metric: m, limit: '100', ...(cursor ? { cursor } : {}) }).toString()
            const r: { items: Observation[]; next_cursor: string | null } = await apiGet(`/api/v1/observations?${qs}`)
            const nonNull = r.items.filter((o) => o.value !== null || o.quality_flag === 'below_detection_limit')
            if (nonNull.length) last = nonNull[nonNull.length - 1]
            cursor = r.next_cursor
            if (!cursor) break
          }
          if (last) out[m] = last
        }),
      )
      return out
    },
  })
}

/** Licence credit line for a bundled photo (CC BY photos require visible attribution). */
export function MediaCredit({ media, className, plain }: { media?: MediaInfo; className?: string; plain?: boolean }) {
  if (!media) return null
  const a = media.attribution
  if (plain)
    // inside interactive elements (no nested links)
    return <span className={className}>Photo: {a.author || 'unknown'}, {a.license} via Wikimedia Commons</span>
  return (
    <span className={className ?? 'text-[10px] leading-snug text-[var(--hs-faint)]'}>
      Photo: {a.author || 'unknown'} ({a.captured_at || 'date unknown'}),{' '}
      <a className="underline" href={a.license_url || a.landing_page} target="_blank" rel="noreferrer">
        {a.license}
      </a>{' '}
      via{' '}
      <a className="underline" href={a.landing_page} target="_blank" rel="noreferrer">
        Wikimedia Commons
      </a>
    </span>
  )
}

/** Photo with its credit underneath; `hideCaption` when the caller renders <MediaCredit> elsewhere. */
export function MediaFigure({ media, className, figureClassName, hideCaption }: { media?: MediaInfo; className?: string; figureClassName?: string; hideCaption?: boolean }) {
  if (!media)
    return (
      <div className={`grid place-items-center rounded-lg border border-dashed border-[var(--hs-line-strong)] bg-white/5 text-xs text-[var(--hs-dim)] ${className ?? ''} ${figureClassName ?? ''}`}>
        No licensed photo
      </div>
    )
  const a = media.attribution
  return (
    <figure className={figureClassName}>
      <div className={className}>
        <img src={media.url} alt={a.title.replace(/^File:/, '').replace(/\.\w+$/, '')} loading="lazy" className="h-full w-full rounded-lg object-cover" onError={(e) => ((e.target as HTMLImageElement).style.visibility = 'hidden')} />
      </div>
      {!hideCaption && (
        <figcaption className="mt-1">
          <MediaCredit media={media} />
        </figcaption>
      )}
    </figure>
  )
}

export function StationPanel({ regionId, station, probe, frameInterval = 2, onClose }: { regionId: string; station: Station; probe?: number[]; frameInterval?: number; onClose: () => void }) {
  const obs = useLatestObs(regionId, station)
  const media = useMedia()
  const hour = useApp((s) => s.hour)
  const m = media.data?.find((x) => x.key === station.media_key)
  const probeVal = probe ? probe[Math.min(probe.length - 1, Math.round(hour / frameInterval))] : undefined
  const metrics = [...station.metrics, ...(station.metrics.includes('ph') ? [] : ['ph'])]
  return (
    <div className="flex max-h-full flex-col overflow-hidden" role="dialog" aria-label={`Station ${station.name}`}>
      <div className="flex items-start justify-between gap-2 p-3 pb-2">
        <div>
          <div className="eyebrow">{station.kind === 'buoy' ? 'Buoy' : 'Weekly sampling site'}</div>
          <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold">{station.name}</h3>
          <div className="num text-[11px] text-[var(--hs-dim)]">
            {station.lat.toFixed(4)} N, {Math.abs(station.lon).toFixed(4)} W
          </div>
        </div>
        <button className="btn !p-1.5" onClick={onClose} aria-label="Close station panel">
          <Icon name="close" />
        </button>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto px-3 pb-3">
        <MediaFigure media={m} className="h-36" />
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="eyebrow">Latest observations</span>
            <Badge kind="measured" />
          </div>
          {obs.isLoading && <p className="text-xs text-[var(--hs-dim)]">Loading observations...</p>}
          <table className="w-full text-xs">
            <tbody>
              {metrics.map((k) => {
                const o = obs.data?.[k]
                return (
                  <tr key={k} className="border-t border-[var(--hs-line)]">
                    <td className="py-1 pr-2 text-[var(--hs-dim)]">{METRIC_LABEL[k] ?? k}</td>
                    <td className="num py-1 text-right">
                      {o ? (o.value === null ? 'below detection' : `${fmt(o.value, 2)} ${o.unit}`) : <span className="text-[var(--hs-faint)]">unavailable</span>}
                    </td>
                    <td className="py-1 pl-2 text-right text-[10px] text-[var(--hs-faint)]">{o ? `${o.observed_at.slice(0, 10)} - ${o.quality_flag}` : k === 'ph' ? 'not reported in the GLERL datashare' : 'no record at this station'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>

        </div>
        {probe && (
          <div className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[var(--hs-dim)]">Model value at this cell, T+{hour.toFixed(0)}h</span>
              <Badge kind="simulated" />
            </div>
            <div className="num mt-1 text-base">{fmt(probeVal, 2)} RU</div>
            <p className="text-[11px] text-[var(--hs-faint)]">Model units; not comparable to the measurements above.</p>
          </div>
        )}
        <AboutData>
          <p>
            Observations: {station.source.publisher} ({station.source.license}). Cached snapshot retrieved {station.source.retrieved_at?.slice(0, 10)}.
          </p>
          {m && <p>The photo is representative of the monitoring programme; it is not necessarily taken at this station.</p>}
          {probe && <p>The model value is in relative units (RU) from the transport proxy at this station's grid cell, so it cannot be compared with the measured concentrations.</p>}
        </AboutData>
      </div>
    </div>
  )
}
