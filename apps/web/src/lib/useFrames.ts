import { useCallback, useEffect, useMemo, useState } from 'react'
import { FrameStore } from './frames'
import { lerpFrames } from './colormap'
import { useApp } from './store'
import type { FieldSample } from '../map/MapView'

/** Loads a run's frames progressively and exposes an interpolating sampler bound to the global timeline. */
export function useRunFrames(runId: string | null | undefined, frameCount: number, frameInterval: number) {
  const store = useMemo(
    () => (runId && frameCount ? new FrameStore((i) => `/api/v1/simulations/${runId}/frames/${i}`, frameCount) : null),
    [runId, frameCount],
  )
  const [buffered, setBuffered] = useState(0)
  useEffect(() => {
    if (!store) return
    setBuffered(0)
    const unsub = store.subscribe(() => setBuffered(store.bufferedCount))
    store.load()
    return () => {
      unsub()
      store.dispose()
    }
  }, [store])

  // one scratch buffer per frame store (a new run gets a fresh buffer)
  const out = useMemo(() => ({ buf: null as Float32Array | null, owner: store }), [store])
  const sampleAt = useCallback(
    (hour: number): FieldSample | null => {
      if (!store) return null
      const s = store.sample(hour / frameInterval)
      if (!s) return null
      if (!out.buf || out.buf.length !== s.a.length) out.buf = new Float32Array(s.a.length)
      lerpFrames(s.a, s.b, s.f, out.buf)
      // key changes when a better frame arrives (fallback -> exact), so the map repaints
      return { data: out.buf, key: `${runId}:${hour.toFixed(3)}:${s.ia}:${s.b ? 1 : 0}` }
    },
    [store, frameInterval, out, runId],
  )
  const getField = useCallback(() => sampleAt(useApp.getState().hour), [sampleAt])
  const isReady = useCallback((i: number) => !!store && (i >= store.count || !!store.frames[Math.max(0, i)]), [store])
  return { store, buffered, getField, sampleAt, isReady, error: store?.error ?? null }
}

/** Difference sampler (B - A) for two runs on the same grid. */
export function useDiffSampler(
  a: ReturnType<typeof useRunFrames>,
  b: ReturnType<typeof useRunFrames>,
): () => FieldSample | null {
  const out = useMemo(() => ({ buf: null as Float32Array | null }), [])
  return useCallback(() => {
    const h = useApp.getState().hour
    const fa = a.sampleAt(h)
    if (!fa) return null
    const copyA = new Float32Array(fa.data)
    const fb = b.sampleAt(h)
    if (!fb) return null
    if (!out.buf || out.buf.length !== copyA.length) out.buf = new Float32Array(copyA.length)
    for (let i = 0; i < copyA.length; i++) out.buf[i] = fb.data[i] - copyA[i]
    return { data: out.buf, key: `diff:${fa.key}:${fb.key}` }
  }, [a, b, out])
}
