import type { LiveWind } from '../lib/api'
import { Badge } from './ui'

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
export const compass16 = (deg: number) => COMPASS[Math.round(deg / 22.5) % 16]

const hhmm = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`

/** Shows a live wind reading exactly as the API returned it, or says it is unavailable. Never invents a value. */
export function LiveWindReading({ data, compact }: { data: LiveWind; compact?: boolean }) {
  if (!data.available)
    return (
      <div className="text-[11px] text-amber-200" data-testid="live-wind-unavailable">
        Live wind unavailable: {data.detail} The manual value is kept.
      </div>
    )
  return (
    <div className="text-[11px]" data-testid="live-wind-reading">
      <div className="flex flex-wrap items-center gap-2">
        <span className="num text-sm text-[var(--hs-text)]">
          {data.speed_mps.toFixed(1)} m/s from {data.direction_deg} deg ({compass16(data.direction_deg)})
        </span>
        <Badge kind="live" title={data.kind_label} />
      </div>
      <div className="num mt-0.5 text-[10px] text-[var(--hs-faint)]">
        Valid {hhmm(data.observed_at)} ({data.interval_s / 60} min model step) - fetched {hhmm(data.fetched_at)}
        {data.cached ? ` - server cache ${Math.round(data.cache_age_s / 60)} min old` : ''}
      </div>
      {!compact && (
        <div className="mt-0.5 text-[10px] leading-snug text-[var(--hs-faint)]">
          {data.source.name}, 10 m wind at {data.grid_point.lat.toFixed(2)} N {Math.abs(data.grid_point.lon).toFixed(2)} W. Numerical weather model value, not a buoy measurement. {data.source.attribution} ({data.source.license}).
        </div>
      )}
    </div>
  )
}
