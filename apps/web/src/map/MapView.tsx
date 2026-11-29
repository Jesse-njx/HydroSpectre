import { useEffect, useRef, useState } from 'react'
import { maplibregl } from './maplibre'
import type { CanvasSource, GeoJSONSource, Map as MlMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Region, SourceParams, Station } from '../lib/api'
import { concToT, LUT_INFERNO, lutCss, paintField } from '../lib/colormap'
import { useApp, type ViewKey } from '../lib/store'
import { particleBudget, useMotion } from '../lib/motion'
import { buildStyle } from './style'
import { ParticleLayer } from './ParticleLayer'
import { Fallback2D } from './Fallback2D'

export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}

const SCALE = 4 // field raster upsampling factor

const PLACES = [
  { name: 'Toledo', lon: -83.555, lat: 41.664 },
  { name: 'Detroit', lon: -83.046, lat: 42.331 },
  { name: 'Windsor', lon: -83.0, lat: 42.29 },
  { name: 'Sandusky', lon: -82.708, lat: 41.449 },
  { name: 'Cleveland', lon: -81.694, lat: 41.499 },
  { name: 'Erie, PA', lon: -80.085, lat: 42.129 },
  { name: 'Buffalo', lon: -78.878, lat: 42.886 },
  { name: 'Leamington', lon: -82.6, lat: 42.053 },
  { name: 'Port Stanley', lon: -81.213, lat: 42.665 },
]
const WATER_LABELS = [
  { name: 'Western Basin', lon: -82.95, lat: 41.83 },
  { name: 'Central Basin', lon: -81.35, lat: 41.95 },
  { name: 'Eastern Basin', lon: -79.75, lat: 42.5 },
]

export interface FieldSample {
  data: Float32Array
  key: string
}

export interface MapViewProps {
  region: Region
  stations?: Station[]
  sources?: SourceParams[]
  /** Returns the field to draw for the current store hour (or null while not buffered). */
  getField?: () => FieldSample | null
  fieldMode?: 'conc' | 'diff'
  flow?: { u: number; v: number; seed: number }
  initialView?: ViewKey
  onStationClick?: (s: Station) => void
  onSourceClick?: (s: SourceParams) => void
  onMap?: (m: MlMap) => void
  syncWith?: React.RefObject<MlMap | null>
  compact?: boolean
  label?: string
  /** Offer the 3-D extruded-column view (driven by the store's view3d flag). */
  allow3d?: boolean
  /** false: no on-map attribution control; the page shows MAP_ATTRIBUTION in its own panel instead. */
  attribution?: boolean
}

/** Credits for the bundled basemap sources (also set on the style sources). */
export const MAP_ATTRIBUTION = 'Natural Earth · NASA Blue Marble NG (GIBS) · MapLibre'

/** 3-D columns: 2 x 2 blocks of solver cells, at most ~8 updates per second. Lower resolution, never faked. */
export const BLOCK_3D = 2
const MAX_HEIGHT_M = 32_000
const UPDATE_MS_3D = 125

export function buildColumns(region: Region, mask: Uint8Array, field: Float32Array, block = BLOCK_3D): GeoJSON.FeatureCollection {
  const { nx, ny } = region.grid
  const b = region.bounds
  const dLon = (b.lon_max - b.lon_min) / nx
  const dLat = (b.lat_max - b.lat_min) / ny
  const features: GeoJSON.Feature[] = []
  for (let bj = 0; bj < ny; bj += block)
    for (let bi = 0; bi < nx; bi += block) {
      let sum = 0
      let n = 0
      for (let j = bj; j < Math.min(ny, bj + block); j++)
        for (let i = bi; i < Math.min(nx, bi + block); i++) {
          const k = j * nx + i
          if (mask[k]) {
            sum += field[k]
            n++
          }
        }
      if (!n) continue
      const v = sum / n
      const t = concToT(v)
      if (t <= 0) continue
      const x0 = b.lon_min + bi * dLon
      const x1 = b.lon_min + Math.min(nx, bi + block) * dLon
      const y0 = b.lat_min + bj * dLat // row 0 = south
      const y1 = b.lat_min + Math.min(ny, bj + block) * dLat
      features.push({
        type: 'Feature',
        properties: { h: Math.round(t * MAX_HEIGHT_M), c: lutCss(LUT_INFERNO, 0.18 + 0.82 * t), v: +v.toFixed(3) },
        geometry: { type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] },
      })
    }
  return { type: 'FeatureCollection', features }
}

function regionMask(region: Region): Uint8Array {
  const bin = atob(region.mask.data)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Rasterise the lake outline at field resolution so the smoothed field is clipped exactly at the coastline. */
function buildClip(region: Region, W: number, H: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  const b = region.bounds
  const tx = (lon: number) => ((lon - b.lon_min) / (b.lon_max - b.lon_min)) * W
  const ty = (lat: number) => ((b.lat_max - lat) / (b.lat_max - b.lat_min)) * H
  const g = region.water_geometry
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  for (const poly of polys)
    for (const ring of poly) {
      ring.forEach(([x, y], k) => (k ? ctx.lineTo(tx(x), ty(y)) : ctx.moveTo(tx(x), ty(y))))
      ctx.closePath()
    }
  ctx.fill('evenodd')
  return c
}

export function MapView(props: MapViewProps) {
  const [gl] = useState(webglAvailable)
  if (!gl) return <Fallback2D {...props} />
  return <MapGL {...props} />
}

/** Region presets are tuned for a ~1000 px wide map (800 px for the twin maps); zoom out on narrower screens. */
function zoomFor(z: number, width: number, compact?: boolean) {
  return z + Math.max(-2, Math.min(0, Math.log2(width / (compact ? 800 : 1000))))
}

function MapGL({ region, stations, sources, getField, fieldMode = 'conc', flow, initialView = 'western_basin', onStationClick, onSourceClick, onMap, syncWith, compact, label, allow3d, attribution = true }: MapViewProps) {
  const el = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MlMap | null>(null)
  const particles = useRef<ParticleLayer | null>(null)
  const offscreen = useRef(false)
  const getFieldRef = useRef(getField)
  const flowRef = useRef(flow)
  flowRef.current = flow
  const modeRef = useRef(fieldMode)
  const markers = useRef<{ stations: maplibregl.Marker[]; sources: maplibregl.Marker[]; labels: maplibregl.Marker[] }>({ stations: [], sources: [], labels: [] })
  const [loaded, setLoaded] = useState(false)
  getFieldRef.current = getField
  modeRef.current = fieldMode

  // create map once per region
  useEffect(() => {
    if (!el.current) return
    const v = region.presets.views[initialView]
    const container = el.current
    const map = new maplibregl.Map({
      container,
      style: buildStyle(region.water_geometry),
      center: v.center,
      zoom: zoomFor(v.zoom, container.clientWidth, compact),
      pitch: v.pitch,
      bearing: v.bearing,
      maxPitch: 70,
      attributionControl: attribution ? { compact: true } : false,
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: false },
      fadeDuration: 0,
    })
    mapRef.current = map
    if (import.meta.env.DEV) ((window as unknown as { __hsMaps?: MlMap[] }).__hsMaps ??= []).push(map)
    // no on-map zoom buttons: the bottom-right corner belongs to the timeline; region presets live in the left rail
    const { nx, ny } = region.grid
    const canvas = document.createElement('canvas')
    canvas.width = nx * SCALE
    canvas.height = ny * SCALE
    const ctx = canvas.getContext('2d', { willReadFrequently: false })!
    const clip = buildClip(region, canvas.width, canvas.height)
    let image: ImageData | undefined
    let raf = 0
    let idleTimer = 0
    let lastKey: string | null = null
    let lastField: Float32Array | null = null
    const mask = regionMask(region)
    let pending3d = true
    let last3d = 0
    let shown3d = false

    map.on('load', () => {
      const b = region.bounds
      map.addSource('field', {
        type: 'canvas',
        canvas,
        // not animated: the texture is re-uploaded only when the painted field changes (see uploadField)
        animate: false,
        coordinates: [
          [b.lon_min, b.lat_max],
          [b.lon_max, b.lat_max],
          [b.lon_max, b.lat_min],
          [b.lon_min, b.lat_min],
        ],
      })
      map.addLayer({ id: 'field', type: 'raster', source: 'field', paint: { 'raster-opacity': 0.95, 'raster-resampling': 'linear', 'raster-fade-duration': 0 } }, 'erie-glow')
      if (allow3d) {
        map.addSource('field3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
        map.addLayer({
          id: 'field3d',
          type: 'fill-extrusion',
          source: 'field3d',
          layout: { visibility: 'none' },
          paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.88, 'fill-extrusion-vertical-gradient': true },
        })
      }
      setLoaded(true)
      onMap?.(map)
      const fieldSrc = map.getSource('field') as CanvasSource
      let uploadRenders = 0
      const onRender = () => {
        // count only renders where the source has its texture (before its tiles exist, prepare() is a no-op)
        if (uploadRenders > 0 && (fieldSrc as unknown as { texture?: unknown }).texture && --uploadRenders === 0) fieldSrc.pause()
      }
      map.on('render', onRender)
      // play() makes the next renders re-upload the canvas; pause() after two renders does a final upload and stops
      const uploadField = () => {
        uploadRenders = 3
        fieldSrc.play()
        particles.current?.wake()
      }
      const tick = () => {
        // off-screen or hidden tab: check four times a second instead of every frame
        if (offscreen.current) {
          idleTimer = window.setTimeout(() => (raf = requestAnimationFrame(tick)), 250)
          return
        }
        const sample = getFieldRef.current?.() ?? null
        const key = sample ? `${modeRef.current}:${sample.key}` : null
        if (key !== lastKey) {
          lastKey = key
          const f = sample?.data ?? null
          if (f) {
            ctx.globalCompositeOperation = 'source-over'
            image = paintField(ctx, f, nx, ny, SCALE, modeRef.current, 5, image)
            ctx.globalCompositeOperation = 'destination-in'
            ctx.drawImage(clip, 0, 0)
          } else ctx.clearRect(0, 0, canvas.width, canvas.height)
          lastField = modeRef.current === 'conc' ? f : null
          pending3d = true
          uploadField()
        }
        if (allow3d) {
          const want = useApp.getState().view3d && useApp.getState().layers.concentration
          if (want !== shown3d) {
            shown3d = want
            map.setLayoutProperty('field3d', 'visibility', want ? 'visible' : 'none')
            map.setLayoutProperty('field', 'visibility', want || !useApp.getState().layers.concentration ? 'none' : 'visible')
            pending3d = true
          }
          const now = performance.now()
          if (want && pending3d && now - last3d >= UPDATE_MS_3D) {
            pending3d = false
            last3d = now
            const src = map.getSource('field3d') as GeoJSONSource | undefined
            src?.setData(lastField ? buildColumns(region, mask, lastField) : { type: 'FeatureCollection', features: [] })
          }
        }
        // particles may be created after the field was painted; always hand them the current field
        if (particles.current) particles.current.field = lastField
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    })
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(idleTimer)
      ;(map.getSource('field') as CanvasSource | undefined)?.pause?.()
      map.remove()
      mapRef.current = null
      particles.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region.id])

  // flow particles: created once the map is loaded AND the scenario's flow is known (it usually arrives later),
  // then updated in place when the effective current changes
  const hasFlow = !!flow
  const flowSeed = flow?.seed ?? 0
  useEffect(() => {
    const map = mapRef.current
    if (!loaded || !map || !hasFlow) return
    const f = flowRef.current!
    if (!particles.current) {
      const { nx, ny } = region.grid
      const pl = new ParticleLayer({ mask: regionMask(region), nx, ny, bounds: region.bounds, dx: region.grid.dx_m, dy: region.grid.dy_m, u: f.u, v: f.v, seed: flowSeed, count: particleBudget(compact, false) })
      const motion = useMotion.getState()
      pl.setCount(particleBudget(compact, motion.lowQuality))
      pl.frozen = motion.reduceMotion
      pl.paused = offscreen.current
      const layers = useApp.getState().layers
      pl.showFlow = layers.flow
      pl.visible = layers.flow || layers.concentration
      particles.current = pl
      map.addLayer(pl, 'erie-coast')
    }
  }, [loaded, hasFlow, flowSeed, region, compact])
  useEffect(() => {
    if (flow && particles.current) particles.current.setFlow(flow.u, flow.v)
  }, [flow?.u, flow?.v, flow, loaded])

  // quality auto-degrade + reduced motion
  useEffect(
    () =>
      useMotion.subscribe((m, prev) => {
        const pl = particles.current
        if (!pl) return
        if (m.lowQuality !== prev.lowQuality) pl.setCount(particleBudget(compact, m.lowQuality))
        if (m.reduceMotion !== prev.reduceMotion) {
          pl.frozen = m.reduceMotion
          pl.wake()
        }
      }),
    [compact],
  )

  // pause the particle loop while the map is scrolled out of view or the tab is hidden
  useEffect(() => {
    const node = el.current
    if (!node) return
    let visible = true
    const apply = () => {
      offscreen.current = !visible || document.visibilityState === 'hidden'
      const pl = particles.current
      if (!pl) return
      const was = pl.paused
      pl.paused = offscreen.current
      if (was && !pl.paused) pl.wake()
    }
    const io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((e) => ((visible = e[0]?.isIntersecting ?? true), apply())) : null
    io?.observe(node)
    document.addEventListener('visibilitychange', apply)
    return () => {
      io?.disconnect()
      document.removeEventListener('visibilitychange', apply)
    }
  }, [])

  // layer visibility + view requests from the global store (no React re-render per frame)
  useEffect(() => {
    if (!loaded) return
    const map = mapRef.current!
    const apply = () => {
      const { layers } = useApp.getState()
      const vis = (id: string, on: boolean) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
      vis('sat-erie', layers.satellite)
      map.setPaintProperty('bm-world', 'raster-opacity', layers.satellite ? 0.9 : 0.22)
      map.setPaintProperty('land', 'fill-opacity', layers.satellite ? 0 : 0.72)
      map.setPaintProperty('lakes', 'fill-opacity', layers.satellite ? 0 : 0.95)
      vis('erie-water', layers.water && !layers.satellite)
      vis('erie-glow', layers.water)
      vis('erie-coast', layers.water)
      vis('field', layers.concentration && !(allow3d && useApp.getState().view3d))
      if (particles.current) {
        particles.current.showFlow = layers.flow
        particles.current.visible = layers.flow || layers.concentration
      }
      markers.current.stations.forEach((m) => (m.getElement().style.display = layers.stations ? '' : 'none'))
      markers.current.labels.forEach((m) => (m.getElement().style.display = layers.labels ? '' : 'none'))
    }
    apply()
    let lastNonce = 0
    const unsub = useApp.subscribe((s, prev) => {
      if (s.layers !== prev.layers) apply()
      if (allow3d && s.view3d !== prev.view3d) {
        const v = region.presets.views[initialView]
        map.easeTo({ pitch: s.view3d ? 62 : v.pitch, bearing: s.view3d ? -20 : v.bearing, duration: 1200, essential: true })
      }
      if (s.viewRequest && s.viewRequest.nonce !== lastNonce) {
        lastNonce = s.viewRequest.nonce
        const v = region.presets.views[s.viewRequest.view]
        if (v) map.flyTo({ center: v.center, zoom: zoomFor(v.zoom, map.getContainer().clientWidth, compact), pitch: v.pitch, bearing: v.bearing, duration: 2200, essential: true })
      }
    })
    return unsub
  }, [loaded, region, compact, allow3d, initialView])

  // camera sync between twin maps
  useEffect(() => {
    if (!loaded || !syncWith) return
    const map = mapRef.current!
    // Each twin runs this effect, so a flag held here cannot stop the echo: MapLibre delivers the other map's
    // 'move' after jumpTo has returned (events are queued during a drag or an eased frame), and the two maps
    // would then answer each other forever and freeze the tab. Skip when the other camera already matches.
    const handler = () => {
      const other = syncWith.current
      if (!other) return
      const c = map.getCenter()
      const o = other.getCenter()
      const same =
        Math.abs(c.lng - o.lng) < 1e-9 &&
        Math.abs(c.lat - o.lat) < 1e-9 &&
        Math.abs(map.getZoom() - other.getZoom()) < 1e-9 &&
        Math.abs(map.getBearing() - other.getBearing()) < 1e-9 &&
        Math.abs(map.getPitch() - other.getPitch()) < 1e-9
      if (same) return
      other.jumpTo({ center: c, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() })
    }
    map.on('move', handler)
    return () => {
      map.off('move', handler)
    }
  }, [loaded, syncWith])

  // DOM markers: labels, stations, sources
  useEffect(() => {
    if (!loaded) return
    const map = mapRef.current!
    const all = markers.current
    ;[...all.labels, ...all.stations, ...all.sources].forEach((m) => m.remove())
    all.labels = []
    all.stations = []
    all.sources = []
    if (!compact) {
      for (const p of PLACES) {
        const e = document.createElement('div')
        e.className = 'hs-place'
        e.textContent = p.name
        all.labels.push(new maplibregl.Marker({ element: e, anchor: 'left' }).setLngLat([p.lon, p.lat]).addTo(map))
      }
    }
    for (const w of WATER_LABELS) {
      const e = document.createElement('div')
      e.className = 'hs-water-label'
      e.textContent = w.name
      all.labels.push(new maplibregl.Marker({ element: e }).setLngLat([w.lon, w.lat]).addTo(map))
    }
    for (const s of stations ?? []) {
      const e = document.createElement('button')
      e.className = `hs-station ${s.kind === 'buoy' ? 'is-buoy' : ''}`
      e.setAttribute('aria-label', `Monitoring station ${s.name}`)
      e.title = `${s.name} - measured observations (${s.source.publisher.split('(')[0].trim()})`
      e.innerHTML = `<span class="dot"></span>${compact ? '' : `<span class="lbl">${s.external_id}</span>`}`
      e.onclick = (ev) => {
        ev.stopPropagation()
        onStationClick?.(s)
      }
      all.stations.push(new maplibregl.Marker({ element: e }).setLngLat([s.lon, s.lat]).addTo(map))
    }
    for (const s of sources ?? []) {
      const e = document.createElement('button')
      e.className = 'hs-source'
      e.setAttribute('aria-label', `Pollution source ${s.name}`)
      e.title = `${s.name}: ${s.intensity} RU*km2/h`
      e.innerHTML = `<span class="ring"></span><span class="core"></span>`
      e.onclick = (ev) => {
        ev.stopPropagation()
        onSourceClick?.(s)
      }
      all.sources.push(new maplibregl.Marker({ element: e }).setLngLat([s.lon, s.lat]).addTo(map))
    }
    const { layers } = useApp.getState()
    all.stations.forEach((m) => (m.getElement().style.display = layers.stations ? '' : 'none'))
    all.labels.forEach((m) => (m.getElement().style.display = layers.labels ? '' : 'none'))
  }, [loaded, stations, sources, compact, onStationClick, onSourceClick])

  return (
    <div className="relative h-full w-full">
      <div ref={el} className="absolute inset-0" data-testid="map" role="region" aria-label={label ?? 'Lake Erie map'} />
      {!loaded && <div className="absolute inset-0 grid place-items-center text-sm text-[var(--hs-dim)]">Loading offline basemap...</div>}
    </div>
  )
}
