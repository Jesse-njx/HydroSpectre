import gsap from 'gsap'
import type { Map as MlMap } from 'maplibre-gl'

/** A camera pose. Every view of the lake is one of these, and the camera flies between them instead of cutting. */
export interface Scene {
  center: [number, number]
  zoom: number
  pitch: number
  bearing: number
}

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const flights = new WeakMap<MlMap, gsap.core.Tween>()
let remembered: Scene | null = null

export const sceneOf = (map: MlMap): Scene => {
  const c = map.getCenter()
  return { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }
}
/** The pose the last map was left in, so the next view can take off from it. */
export const rememberCamera = (map: MlMap) => void (remembered = sceneOf(map))
export const lastCamera = () => remembered
/** Where a first view starts from: straight above the lake, at orbit height. */
export const orbitAbove = (s: Scene): Scene => ({ center: s.center, zoom: s.zoom - 2.4, pitch: 0, bearing: 0 })

export function cancelFlight(map: MlMap) {
  flights.get(map)?.kill()
  flights.delete(map)
}

/**
 * Fly the map camera to a scene along a bowed path: position, bearing and pitch ease together over
 * 1.6-2.2 s (longer for longer hops) and the camera lifts mid-flight, so a hop along the shoreline
 * reads as one move. Any pointer or wheel input takes the camera back at once.
 */
export function flyToScene(map: MlMap, to: Scene, opts: { duration?: number; lift?: number; onDone?: () => void } = {}): void {
  cancelFlight(map)
  if (reduced()) {
    map.jumpTo(to)
    opts.onDone?.()
    return
  }
  const from = sceneOf(map)
  const dx = to.center[0] - from.center[0]
  const dy = to.center[1] - from.center[1]
  const dist = Math.hypot(dx, dy)
  const dz = Math.abs(to.zoom - from.zoom)
  const duration = opts.duration ?? Math.max(1.6, Math.min(2.2, 1.6 + dist * 0.25 + dz * 0.12))
  // control point of the quadratic path: off to one side of the straight line, so the track curves
  const bow = Math.min(0.35, dist * 0.18)
  const cx = (from.center[0] + to.center[0]) / 2 - dy * bow
  const cy = (from.center[1] + to.center[1]) / 2 + dx * bow
  const lift = opts.lift ?? Math.min(1.1, dist * 0.45)
  const dBearing = ((((to.bearing - from.bearing) % 360) + 540) % 360) - 180
  const state = { t: 0 }
  const stop = () => cancelFlight(map)
  const canvas = map.getCanvas()
  const off = () => ['pointerdown', 'wheel', 'touchstart'].forEach((e) => canvas.removeEventListener(e, stop))
  ;['pointerdown', 'wheel', 'touchstart'].forEach((e) => canvas.addEventListener(e, stop, { passive: true, once: true }))
  const tween = gsap.to(state, {
    t: 1,
    duration,
    ease: 'power3.inOut',
    onUpdate: () => {
      const t = state.t
      const u = 1 - t
      map.jumpTo({
        center: [u * u * from.center[0] + 2 * u * t * cx + t * t * to.center[0], u * u * from.center[1] + 2 * u * t * cy + t * t * to.center[1]],
        zoom: from.zoom + (to.zoom - from.zoom) * t - lift * Math.sin(Math.PI * t),
        bearing: from.bearing + dBearing * t,
        pitch: from.pitch + (to.pitch - from.pitch) * t,
      })
    },
    onComplete: () => {
      off()
      flights.delete(map)
      opts.onDone?.()
    },
    onInterrupt: off,
  })
  flights.set(map, tween)
}
