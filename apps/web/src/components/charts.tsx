import { useMemo, useRef } from 'react'
import { useApp } from '../lib/store'

export interface Series {
  name: string
  color: string
  values: number[]
  dashed?: boolean
}

/** Small time-series chart. x = hours, linked to the global timeline: hover previews, click seeks. */
export function TimeChart({
  hours,
  series,
  height = 96,
  unit,
  yLabel,
  showNow = true,
}: {
  hours: number[]
  series: Series[]
  height?: number
  unit: string
  yLabel?: string
  showNow?: boolean
}) {
  const hour = useApp((s) => s.hour)
  const hoverHour = useApp((s) => s.hoverHour)
  const setHoverHour = useApp((s) => s.setHoverHour)
  const setHour = useApp((s) => s.setHour)
  const ref = useRef<SVGSVGElement>(null)
  const W = 320
  const H = height
  const pad = { l: 34, r: 8, t: 8, b: 16 }
  const tMax = hours[hours.length - 1] || 1
  const yMax = useMemo(() => Math.max(1e-9, ...series.flatMap((s) => s.values)) * 1.08, [series])
  const x = (t: number) => pad.l + (t / tMax) * (W - pad.l - pad.r)
  const y = (v: number) => H - pad.b - (v / yMax) * (H - pad.t - pad.b)
  const toHour = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect()
    const fx = ((clientX - r.left) / r.width) * W
    return Math.max(0, Math.min(tMax, ((fx - pad.l) / (W - pad.l - pad.r)) * tMax))
  }
  const probe = hoverHour ?? hour
  const k = Math.min(hours.length - 1, Math.max(0, Math.round((probe / tMax) * (hours.length - 1))))
  const ticks = [0, 0.5, 1].map((f) => f * yMax)
  return (
    <div>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full cursor-crosshair select-none"
        role="img"
        aria-label={`${yLabel ?? 'Time series'} over ${tMax} hours`}
        onMouseMove={(e) => setHoverHour(toHour(e.clientX))}
        onMouseLeave={() => setHoverHour(null)}
        onClick={(e) => setHour(toHour(e.clientX))}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="rgba(148,197,255,0.1)" />
            <text x={pad.l - 4} y={y(t) + 3} textAnchor="end" fontSize="8" fill="#8ea3bf" fontFamily="JetBrains Mono">
              {t >= 1000 ? `${(t / 1000).toFixed(1)}k` : t >= 10 ? t.toFixed(0) : t.toFixed(1)}
            </text>
          </g>
        ))}
        {[0, 0.5, 1].map((f) => (
          <text key={f} x={x(f * tMax)} y={H - 4} textAnchor="middle" fontSize="8" fill="#8ea3bf" fontFamily="JetBrains Mono">
            T+{Math.round(f * tMax)}h
          </text>
        ))}
        {series.map((s) => (
          <polyline
            key={s.name}
            fill="none"
            stroke={s.color}
            strokeWidth={1.8}
            strokeDasharray={s.dashed ? '4 3' : undefined}
            points={s.values.map((v, i) => `${x(hours[i])},${y(v)}`).join(' ')}
          />
        ))}
        {showNow && <line x1={x(hour)} x2={x(hour)} y1={pad.t} y2={H - pad.b} stroke="#22d3ee" strokeWidth={1} />}
        {hoverHour !== null && <line x1={x(hoverHour)} x2={x(hoverHour)} y1={pad.t} y2={H - pad.b} stroke="#e6f1ff" strokeOpacity={0.5} strokeDasharray="2 2" />}
        {series.map((s) => (
          <circle key={s.name} cx={x(hours[k])} cy={y(s.values[k] ?? 0)} r={2.6} fill={s.color} />
        ))}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--hs-dim)]">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3" style={{ background: s.color }} />
            {s.name}: <span className="num text-[var(--hs-text)]">{(s.values[k] ?? 0).toFixed(1)}</span> {unit}
          </span>
        ))}
        <span className="num ml-auto">T+{hours[k]?.toFixed(0)}h</span>
      </div>
    </div>
  )
}
