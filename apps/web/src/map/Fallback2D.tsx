import { useEffect, useRef } from 'react'
import { paintField } from '../lib/colormap'
import type { MapViewProps } from './MapView'

/**
 * 2-D canvas fallback used when WebGL is unavailable. Same data, same colour scale, flat projection
 * (lon/lat scaled by cos(latitude)). Labelled so nobody mistakes it for the 3-D view.
 */
export function Fallback2D({ region, stations, sources, getField, fieldMode = 'conc', onStationClick }: MapViewProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const getRef = useRef(getField)
  getRef.current = getField

  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const { nx, ny } = region.grid
    const fieldCanvas = document.createElement('canvas')
    fieldCanvas.width = nx * 3
    fieldCanvas.height = ny * 3
    const fctx = fieldCanvas.getContext('2d')!
    const b = region.bounds
    const pad = 0.25
    const view = { x0: b.lon_min - pad, x1: b.lon_max + pad, y0: b.lat_min - pad, y1: b.lat_max + pad }
    const k = Math.cos((42.15 * Math.PI) / 180)
    let raf = 0
    let lastKey = ''
    const draw = () => {
      const W = (canvas.width = canvas.clientWidth * devicePixelRatio)
      const H = (canvas.height = canvas.clientHeight * devicePixelRatio)
      const sx = W / ((view.x1 - view.x0) * k)
      const sy = H / (view.y1 - view.y0)
      const s = Math.min(sx, sy)
      const ox = (W - (view.x1 - view.x0) * k * s) / 2
      const oy = (H - (view.y1 - view.y0) * s) / 2
      const P = (lon: number, lat: number): [number, number] => [ox + (lon - view.x0) * k * s, oy + (view.y1 - lat) * s]
      ctx.fillStyle = '#0a1424'
      ctx.fillRect(0, 0, W, H)
      const g = region.water_geometry
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
      ctx.beginPath()
      for (const poly of polys)
        for (const ring of poly) {
          ring.forEach(([x, y], i) => {
            const [px, py] = P(x, y)
            if (i) ctx.lineTo(px, py)
            else ctx.moveTo(px, py)
          })
          ctx.closePath()
        }
      ctx.fillStyle = '#0a2a4a'
      ctx.fill('evenodd')
      ctx.save()
      ctx.clip('evenodd')
      const sample = getRef.current?.()
      if (sample) {
        paintField(fctx, sample.data, nx, ny, 3, fieldMode)
        const [x0, y0] = P(b.lon_min, b.lat_max)
        const [x1, y1] = P(b.lon_max, b.lat_min)
        ctx.drawImage(fieldCanvas, x0, y0, x1 - x0, y1 - y0)
      }
      ctx.restore()
      ctx.strokeStyle = '#5eead4'
      ctx.lineWidth = 1.2 * devicePixelRatio
      ctx.stroke()
      for (const st of stations ?? []) {
        const [x, y] = P(st.lon, st.lat)
        ctx.fillStyle = '#22D3EE'
        ctx.beginPath()
        ctx.arc(x, y, 4 * devicePixelRatio, 0, Math.PI * 2)
        ctx.fill()
      }
      for (const so of sources ?? []) {
        const [x, y] = P(so.lon, so.lat)
        ctx.strokeStyle = '#f59e0b'
        ctx.lineWidth = 2 * devicePixelRatio
        ctx.beginPath()
        ctx.arc(x, y, 7 * devicePixelRatio, 0, Math.PI * 2)
        ctx.stroke()
      }
      lastKey = sample?.key ?? ''
    }
    const tick = () => {
      const key = getRef.current?.()?.key ?? ''
      if (key !== lastKey || canvas.width !== canvas.clientWidth * devicePixelRatio) draw()
      raf = requestAnimationFrame(tick)
    }
    draw()
    raf = requestAnimationFrame(tick)
    const onClick = (ev: MouseEvent) => {
      if (!onStationClick || !stations) return
      const r = canvas.getBoundingClientRect()
      const W = r.width
      const H = r.height
      const s = Math.min(W / ((view.x1 - view.x0) * k), H / (view.y1 - view.y0))
      const ox = (W - (view.x1 - view.x0) * k * s) / 2
      const oy = (H - (view.y1 - view.y0) * s) / 2
      const hit = stations.find((st) => Math.hypot(ox + (st.lon - view.x0) * k * s - (ev.clientX - r.left), oy + (view.y1 - st.lat) * s - (ev.clientY - r.top)) < 10)
      if (hit) onStationClick(hit)
    }
    canvas.addEventListener('click', onClick)
    return () => {
      cancelAnimationFrame(raf)
      canvas.removeEventListener('click', onClick)
    }
  }, [region, stations, sources, fieldMode, onStationClick])

  return (
    <div className="relative h-full w-full bg-[var(--hs-bg)]">
      <canvas ref={ref} className="h-full w-full" data-testid="map-fallback" aria-label="Lake Erie map (2-D fallback)" />
      <div className="absolute left-3 top-3 rounded bg-black/60 px-2 py-1 text-xs text-amber-300">WebGL unavailable - 2-D fallback view (same model data)</div>
    </div>
  )
}
