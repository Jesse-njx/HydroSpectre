import { fetchFrame } from './api'

/**
 * Progressive loader for the solver's float32 frames. Frames are fetched in order with bounded concurrency;
 * `buffered` tells the timeline which frames are ready. Nothing here invents data: a missing frame is
 * simply not drawn until it arrives.
 */
export class FrameStore {
  readonly frames: (Float32Array | null)[]
  nx = 0
  ny = 0
  private listeners = new Set<() => void>()
  private abort = new AbortController()
  error: string | null = null

  constructor(
    readonly urlFor: (i: number) => string,
    readonly count: number,
  ) {
    this.frames = new Array(count).fill(null)
  }

  get bufferedCount() {
    return this.frames.filter(Boolean).length
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit() {
    this.listeners.forEach((l) => l())
  }

  async load(concurrency = 4) {
    // restartable: React StrictMode (dev) disposes and re-runs the effect on mount, and a run whose
    // metadata is already cached mounts with this store ready
    if (this.abort.signal.aborted) this.abort = new AbortController()
    const signal = this.abort.signal
    let next = 0
    const worker = async () => {
      while (next < this.count && !signal.aborted) {
        const i = next++
        if (this.frames[i]) continue
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const { data, shape } = await fetchFrame(this.urlFor(i), signal)
            this.ny = shape[0]
            this.nx = shape[1]
            this.frames[i] = data
            this.emit()
            break
          } catch (e) {
            if (signal.aborted) return
            if (attempt === 2) {
              this.error = e instanceof Error ? e.message : 'frame load failed'
              this.emit()
            }
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
          }
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
  }

  /** Nearest available frames around continuous index `x`, for interpolation. */
  sample(x: number): { a: Float32Array; b: Float32Array | null; f: number; ia: number } | null {
    const i = Math.max(0, Math.min(this.count - 1, Math.floor(x)))
    const a = this.frames[i]
    if (!a) {
      // fall back to the closest earlier loaded frame
      for (let k = i - 1; k >= 0; k--) if (this.frames[k]) return { a: this.frames[k]!, b: null, f: 0, ia: k }
      return null
    }
    const b = i + 1 < this.count ? this.frames[i + 1] : null
    return { a, b, f: b ? x - i : 0, ia: i }
  }

  dispose() {
    this.abort.abort()
    this.listeners.clear()
  }
}

/** Mulberry32 deterministic PRNG (used only for visual particle seeding). */
export function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
