/**
 * Auto-quality governor. Samples the real frame rate and steps rendering cost down when the machine cannot
 * hold 30 fps for two seconds: first fewer particles and no shimmer, then a device pixel ratio of 1.
 * It only steps down (a level never flickers back), and frames from a hidden tab are ignored.
 */
export type QualityLevel = 0 | 1 | 2
export const QUALITY: { particles: number; shimmer: boolean; pixelRatio: number | null; label: string }[] = [
  { particles: 1, shimmer: true, pixelRatio: null, label: 'full' },
  { particles: 0.55, shimmer: false, pixelRatio: null, label: 'reduced: fewer particles, no shimmer' },
  { particles: 0.3, shimmer: false, pixelRatio: 1, label: 'low: pixel ratio 1' },
]

type Listener = (q: { level: QualityLevel; fps: number }) => void
const listeners = new Set<Listener>()
export const quality = { level: 0 as QualityLevel, fps: 60 }
let users = 0
let raf = 0

function loop(last: number, slow: number, sinceNotify: number) {
  raf = requestAnimationFrame((now) => {
    const dt = (now - last) / 1000
    if (dt > 0 && dt < 0.25 && !document.hidden) {
      quality.fps = quality.fps * 0.92 + (1 / dt) * 0.08
      slow = quality.fps < 30 ? slow + dt : 0
      if (slow > 2 && quality.level < 2) {
        quality.level = (quality.level + 1) as QualityLevel
        slow = 0
        quality.fps = 45 // give the new level a fair start
        sinceNotify = 1
      }
      sinceNotify += dt
      if (sinceNotify >= 0.5) {
        sinceNotify = 0
        listeners.forEach((l) => l(quality))
      }
    } else slow = 0
    loop(now, slow, sinceNotify)
  })
}

/** Subscribe to fps / level updates (about twice a second). The sampler runs only while someone listens. */
export function watchQuality(l: Listener): () => void {
  listeners.add(l)
  if (users++ === 0) loop(performance.now(), 0, 0)
  return () => {
    listeners.delete(l)
    if (--users === 0) cancelAnimationFrame(raf)
  }
}
