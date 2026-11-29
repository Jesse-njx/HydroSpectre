import { create } from 'zustand'

/**
 * Motion and rendering-quality settings.
 * - reduceMotion: user toggle (persisted), defaults to the OS prefers-reduced-motion setting. When on, flow
 *   particles freeze in place (still drawn, still coloured by the solver field) and decorative loops stop.
 *   Playback of solver frames still works: it is user-initiated, not decorative.
 * - lowQuality: set automatically on phones / very high-DPR screens, or when the measured frame rate stays
 *   below 30 fps. Fewer particles are drawn; nothing is faked or removed.
 */
const KEY = 'hs.reduceMotion'

const mq = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null)

function initialReduce(): boolean {
  try {
    const v = localStorage.getItem(KEY)
    if (v === '1') return true
    if (v === '0') return false
  } catch {
    /* storage unavailable */
  }
  return !!mq()?.matches
}

function initialLowQuality(): { low: boolean; reason: string | null } {
  if (typeof window === 'undefined') return { low: false, reason: null }
  const coarse = window.matchMedia?.('(pointer: coarse)').matches
  if (coarse && window.innerWidth < 900) return { low: true, reason: 'mobile device' }
  if ((window.devicePixelRatio || 1) > 2.5) return { low: true, reason: 'high pixel density' }
  return { low: false, reason: null }
}

interface MotionState {
  reduceMotion: boolean
  lowQuality: boolean
  lowQualityReason: string | null
  setReduceMotion: (v: boolean) => void
  setLowQuality: (v: boolean, reason?: string | null) => void
}

const iq = initialLowQuality()

export const useMotion = create<MotionState>((set) => ({
  reduceMotion: initialReduce(),
  lowQuality: iq.low,
  lowQualityReason: iq.reason,
  setReduceMotion: (reduceMotion) => {
    try {
      localStorage.setItem(KEY, reduceMotion ? '1' : '0')
    } catch {
      /* storage unavailable */
    }
    set({ reduceMotion })
  },
  setLowQuality: (lowQuality, reason = null) => set({ lowQuality, lowQualityReason: lowQuality ? reason : null }),
}))

// follow OS changes unless the user has made an explicit choice
mq()?.addEventListener?.('change', (e) => {
  try {
    if (localStorage.getItem(KEY) !== null) return
  } catch {
    /* storage unavailable */
  }
  useMotion.setState({ reduceMotion: e.matches })
})

/** Particle budget for a map, given the current quality level. */
export function particleBudget(compact: boolean | undefined, low: boolean): number {
  const full = compact ? 1800 : 3500
  return low ? Math.round(full * 0.35) : full
}

/**
 * Frame-rate watchdog: samples requestAnimationFrame while the tab is visible. If the average stays below
 * 30 fps for three consecutive 2-second windows, quality drops to low for the rest of the session.
 * Returns a cleanup function.
 */
export function startFpsWatchdog(): () => void {
  let raf = 0
  let frames = 0
  let windowStart = performance.now()
  let slowWindows = 0
  let stopped = false
  const loop = (now: number) => {
    if (stopped) return
    frames++
    const elapsed = now - windowStart
    if (elapsed >= 2000) {
      const fps = (frames * 1000) / elapsed
      frames = 0
      windowStart = now
      // only judge while something is actually animating and the tab is in front
      if (document.visibilityState === 'visible' && !useMotion.getState().reduceMotion) {
        slowWindows = fps < 30 ? slowWindows + 1 : 0
        if (slowWindows >= 3 && !useMotion.getState().lowQuality) {
          useMotion.getState().setLowQuality(true, `measured ${fps.toFixed(0)} fps`)
        }
      }
    }
    raf = requestAnimationFrame(loop)
  }
  raf = requestAnimationFrame(loop)
  const onVis = () => {
    frames = 0
    windowStart = performance.now()
  }
  document.addEventListener('visibilitychange', onVis)
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
    document.removeEventListener('visibilitychange', onVis)
  }
}
