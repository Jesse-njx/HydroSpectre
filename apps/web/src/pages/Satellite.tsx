import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { apiGet, type DataSourceRef } from '../lib/api'
import { useRegion } from '../lib/queries'
import { buildLut, gradientCss } from '../lib/colormap'
import { AboutData, Badge, ErrorNote, Icon, Panel, fmt } from '../components/ui'

interface ImageryItem {
  id: string
  product: string
  captured_at: string
  date: string
  url?: string
  metadata: Record<string, unknown> & { event_title?: string; event_summary?: string; sensor?: string; product?: string; resolution?: string; bbox?: Record<string, number> }
  source: DataSourceRef
  grid?: { time: string; lats: number[]; lons: number[]; values: (number | null)[][]; unit: string; valid_cells: number; stats: { min: number; max: number; median: number } | null }
  limitations?: string
}

// Chlorophyll palette (dark blue -> teal -> green -> yellow), log scale 0.5 - 100 mg m-3
const CHL_LUT = buildLut([
  [0, [20, 30, 90]],
  [0.3, [20, 120, 160]],
  [0.55, [40, 180, 90]],
  [0.8, [200, 220, 40]],
  [1, [255, 245, 160]],
])
const CHL_MIN = 0.5
const CHL_MAX = 100
const chlT = (v: number) => Math.max(0, Math.min(1, Math.log10(v / CHL_MIN) / Math.log10(CHL_MAX / CHL_MIN)))
const ASPECT = (4.8 * Math.cos((42.15 * Math.PI) / 180)) / 1.6 // true-distance aspect of the bbox

function ChlCanvas({ grid, opacity }: { grid: NonNullable<ImageryItem['grid']>; opacity: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const ny = grid.lats.length
    const nx = grid.lons.length
    c.width = nx
    c.height = ny
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(nx, ny)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const v = grid.values[j][i]
        const o = (j * nx + i) * 4
        if (v === null) {
          img.data[o + 3] = 0
          continue
        }
        const li = Math.round(chlT(v) * 255) * 3
        img.data[o] = CHL_LUT[li]
        img.data[o + 1] = CHL_LUT[li + 1]
        img.data[o + 2] = CHL_LUT[li + 2]
        img.data[o + 3] = 235
      }
    ctx.putImageData(img, 0, 0)
  }, [grid])
  // ERDDAP grid cell centres span lat 42.9375..41.354, lon -83.604..-78.8; the image bbox is 41.35-42.95 / -83.6 - -78.8
  return <canvas ref={ref} className="absolute inset-0 h-full w-full" style={{ imageRendering: 'pixelated', opacity }} aria-label={`MODIS chlorophyll-a grid, ${grid.valid_cells} valid cells`} />
}

export default function Satellite() {
  const region = useRegion()
  const imagery = useQuery({
    queryKey: ['imagery', region.data?.id],
    enabled: !!region.data,
    staleTime: Infinity,
    queryFn: () => apiGet<{ items: ImageryItem[] }>(`/api/v1/imagery?region_id=${region.data!.id}`).then((r) => r.items),
  })
  const dates = useMemo(() => [...new Set((imagery.data ?? []).map((i) => i.date))], [imagery.data])
  const [date, setDate] = useState<string | null>(null)
  const [product, setProduct] = useState<'modis_aqua_chl_daily' | 'modis_aqua_chl_8day'>('modis_aqua_chl_daily')
  const [split, setSplit] = useState(50)
  const [opacity, setOpacity] = useState(0.9)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [drawer, setDrawer] = useState(true)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ kind: 'split' | 'pan'; x: number; y: number; px: number; py: number } | null>(null)
  const d = date ?? dates[0]
  const tc = imagery.data?.find((i) => i.date === d && i.product === 'modis_aqua_truecolor')
  const chl = imagery.data?.find((i) => i.date === d && i.product === product)

  if (imagery.isError) return <div className="p-6"><ErrorNote error={imagery.error} onRetry={() => imagery.refetch()} /></div>
  if (!imagery.data || !tc) return <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading cached satellite products...</div>

  const onDown = (e: React.PointerEvent, kind: 'split' | 'pan') => {
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { kind, x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
    e.stopPropagation()
  }
  const onMove = (e: React.PointerEvent) => {
    const g = drag.current
    if (!g) return
    if (g.kind === 'split') {
      const r = frame.current!.getBoundingClientRect()
      setSplit(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)))
    } else setPan({ x: g.px + (e.clientX - g.x), y: g.py + (e.clientY - g.y) })
  }

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-2 lg:flex-row lg:overflow-hidden" data-testid="satellite">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Panel className="flex flex-wrap items-center gap-2 p-2">
          <span className="eyebrow px-1">Historical event</span>
          {dates.map((x) => {
            const t = imagery.data!.find((i) => i.date === x && i.product === 'modis_aqua_truecolor')
            return (
              <button key={x} className={clsx('btn !px-2 !py-1 text-xs', x === d && '!border-cyan-400/60 !bg-cyan-400/10')} onClick={() => setDate(x)}>
                <span className="num">{x}</span>
                <span className="hidden text-[var(--hs-dim)] xl:inline">{t?.metadata.event_title}</span>
              </button>
            )
          })}
          <select className="hs-input !w-auto" value={product} onChange={(e) => setProduct(e.target.value as typeof product)} aria-label="Data product">
            <option value="modis_aqua_chl_daily">Chl-a daily (MODIS Aqua)</option>
            <option value="modis_aqua_chl_8day">Chl-a 8-day composite</option>
          </select>
          <label className="ml-auto flex items-center gap-2 text-xs text-[var(--hs-dim)]">
            Overlay opacity
            <input type="range" className="hs-range w-24" min={0.2} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} style={{ ['--fill' as string]: `${((opacity - 0.2) / 0.8) * 100}%` }} />
          </label>
          <button className="btn !p-1.5" onClick={() => frame.current?.requestFullscreen?.()} aria-label="Fullscreen viewer">
            <Icon name="expand" />
          </button>
        </Panel>
        <Panel className="relative min-h-[260px] flex-1 overflow-hidden !p-0">
          <div
            ref={frame}
            className="absolute inset-0 cursor-grab overflow-hidden bg-black"
            onPointerDown={(e) => onDown(e, 'pan')}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
            onWheel={(e) => setZoom((z) => Math.max(1, Math.min(6, z * (e.deltaY < 0 ? 1.12 : 0.89))))}
            onDoubleClick={() => (setZoom(1), setPan({ x: 0, y: 0 }))}
            data-testid="split-viewer"
          >
            <div className="absolute left-1/2 top-1/2 w-[min(100%,calc((100vh-200px)*2.22))]" style={{ aspectRatio: `${ASPECT}`, transform: `translate(-50%,-50%) translate(${pan.x}px,${pan.y}px) scale(${zoom})` }}>
              <img src={tc.url} alt={`MODIS Aqua true colour, ${d}`} className="absolute inset-0 h-full w-full object-fill" draggable={false} />
              {chl?.grid && (
                <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
                  <img src={tc.url} alt="" className="absolute inset-0 h-full w-full object-fill opacity-40 grayscale" draggable={false} />
                  <ChlCanvas grid={chl.grid} opacity={opacity} />
                </div>
              )}
            </div>
            <div className="absolute inset-y-0 z-10 w-0" style={{ left: `${split}%` }}>
              <div className="absolute inset-y-0 -left-px w-0.5 bg-white/80 shadow-[0_0_12px_#22d3ee]" />
              <button className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border border-white/70 bg-black/70 px-2 py-1 text-[10px]" onPointerDown={(e) => onDown(e, 'split')} aria-label="Drag to compare imagery and data overlay" data-testid="split-handle">
                {'<>'}
              </button>
            </div>
            <span className="chip absolute left-2 top-2 bg-black/60">True colour (visual reference)</span>
            <span className="chip absolute right-2 top-2 bg-black/60">Chlorophyll-a {product.includes('8day') ? '8-day' : 'daily'} (mg m-3)</span>
            <div className="absolute bottom-2 right-2 w-60 rounded-lg bg-black/70 p-2 text-[10px]">
              <div className="h-2 rounded" style={{ background: gradientCss(CHL_LUT) }} />
              <div className="num mt-0.5 flex justify-between text-[var(--hs-faint)]">
                <span>{CHL_MIN}</span>
                <span>5</span>
                <span>{CHL_MAX} mg m-3 (log)</span>
              </div>
              <div className="mt-1 text-[var(--hs-faint)]" title="Scroll to zoom, drag to pan, double-click resets.">Grey/empty = cloud, land or no retrieval</div>
            </div>
          </div>
        </Panel>
      </div>
      {drawer && (
        <Panel className="w-full shrink-0 overflow-y-auto p-3 text-xs lg:w-[300px]" aria-label="Evidence drawer" data-testid="evidence">
          <div className="flex items-start justify-between">
            <div>
              <div className="eyebrow">Evidence</div>
              <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold leading-tight">{tc.metadata.event_title}</h2>
              <div className="num text-[var(--hs-dim)]">{d}</div>
            </div>
            <button className="btn !p-1.5 lg:hidden" onClick={() => setDrawer(false)} aria-label="Close evidence">
              <Icon name="close" />
            </button>
          </div>
          <p className="mt-2 leading-relaxed text-[var(--hs-dim)]">{tc.metadata.event_summary}</p>
          {chl?.grid && (
            <div className="mt-3 grid grid-cols-2 gap-2" data-testid="chl-stats">
              <div className="rounded-lg border border-[var(--hs-line)] bg-black/20 p-2">
                <div className="text-[10px] text-[var(--hs-dim)]">Median chl-a</div>
                <div className="num text-[20px] leading-tight text-white">
                  {fmt(chl.grid.stats?.median, 2)} <span className="text-[10px] text-[var(--hs-faint)]">mg m-3</span>
                </div>
              </div>
              <div className="rounded-lg border border-[var(--hs-line)] bg-black/20 p-2">
                <div className="text-[10px] text-[var(--hs-dim)]">Max chl-a</div>
                <div className="num text-[20px] leading-tight text-white">
                  {fmt(chl.grid.stats?.max, 1)} <span className="text-[10px] text-[var(--hs-faint)]">mg m-3</span>
                </div>
              </div>
            </div>
          )}
          <dl className="mt-3 divide-y divide-[var(--hs-line)] rounded-lg border border-[var(--hs-line)] bg-black/20" data-testid="evidence-meta">
            {[tc, chl].filter(Boolean).map((it) => {
              const isTc = it!.product === 'modis_aqua_truecolor'
              return (
                <div key={it!.id} className="px-2 py-1.5">
                  <div className="mb-0.5 flex items-center justify-between gap-2">
                    <dt className="font-semibold">{isTc ? 'True-colour image' : 'Chlorophyll-a grid'}</dt>
                    <Badge kind={isTc ? 'cached' : 'measured'} title={isTc ? 'Uncalibrated visual reference' : 'Satellite retrieval (remote-sensing measurement)'}>
                      {isTc ? 'Visual reference' : 'Satellite-derived'}
                    </Badge>
                  </div>
                  <dd className="num text-[11px] text-[var(--hs-dim)]">
                    {String(it!.metadata.sensor ?? 'unknown')} · {String(it!.metadata.resolution ?? 'unknown')} · {it!.captured_at.slice(0, 16).replace('T', ' ')} UTC
                    {it!.grid ? ` · ${it!.grid.valid_cells} valid px` : ''}
                  </dd>
                </div>
              )
            })}
          </dl>
          <p className="mt-2 text-[11px] text-[var(--hs-faint)]">Colour is a visual reference, not a chlorophyll measurement.</p>
          <AboutData className="mt-2">
            {[tc, chl].filter(Boolean).map((it) => (
              <div key={it!.id}>
                <div className="font-semibold text-[var(--hs-dim)]">{it!.product === 'modis_aqua_truecolor' ? 'True-colour image' : 'Chlorophyll-a grid'}</div>
                <dl className="mt-0.5 grid grid-cols-[76px_1fr] gap-x-2 gap-y-0.5 text-[10px]">
                  <dt className="text-[var(--hs-faint)]">Product</dt>
                  <dd>{String(it!.metadata.product ?? it!.product)}</dd>
                  <dt className="text-[var(--hs-faint)]">Metric</dt>
                  <dd>{it!.grid ? `chlor_a, ${it!.grid.unit}; median ${fmt(it!.grid.stats?.median, 2)}, max ${fmt(it!.grid.stats?.max, 1)} (${it!.grid.valid_cells} valid px)` : 'RGB reflectance (no physical unit)'}</dd>
                  <dt className="text-[var(--hs-faint)]">Licence</dt>
                  <dd>{it!.source.license}</dd>
                  <dt className="text-[var(--hs-faint)]">Source</dt>
                  <dd className="break-all">
                    <a className="text-cyan-300 underline" href={String((it!.source as DataSourceRef & { url: string }).url)} target="_blank" rel="noreferrer">
                      {it!.source.publisher}
                    </a>
                  </dd>
                  <dt className="text-[var(--hs-faint)]">Retrieved</dt>
                  <dd className="num">{it!.source.retrieved_at?.slice(0, 10)} (cached snapshot)</dd>
                </dl>
                {it!.limitations && <p className="mt-1 text-[10px] text-amber-200/80">Limitations: {it!.limitations}</p>}
              </div>
            ))}
            <p className="text-[10px] text-amber-200/80">No RGB thresholds are used anywhere in HydroSpectre.</p>
            <p className="text-[10px]">Event summaries are our own wording based on NOAA/NASA public reporting.</p>
          </AboutData>
        </Panel>
      )}
    </div>
  )
}
