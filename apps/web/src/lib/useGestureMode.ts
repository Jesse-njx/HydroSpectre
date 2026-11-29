import { useCallback, useEffect, useRef, useState } from 'react'
import { BASE } from './basePath'
import { gestureSupported, startGestures, type GestureFrame } from './gesture'

/**
 * Opt-in webcam gesture mode. MediaPipe's runtime is imported only when the mode is switched on, and its
 * WASM and model are served from this app (public/vendor/mediapipe), so nothing is fetched from a CDN and
 * no frame leaves the browser. Escape, the preview's close button or a refused camera all leave the mode off.
 */
export function useGestureMode(legend: [string, string][], onFrame: (f: GestureFrame) => void) {
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const handle = useRef<{ stop: (reason?: string) => void } | null>(null)
  const frame = useRef(onFrame)
  frame.current = onFrame
  const supported = gestureSupported()

  useEffect(() => () => handle.current?.stop('unmount'), [])

  const toggle = useCallback(async () => {
    if (handle.current) return handle.current.stop('button')
    setBusy(true)
    setError(null)
    try {
      handle.current = await startGestures({
        loadVision: () => import('@mediapipe/tasks-vision'),
        wasmUrl: `${location.origin}${BASE}/vendor/mediapipe/wasm`,
        modelUrl: `${location.origin}${BASE}/vendor/mediapipe/hand_landmarker.task`,
        legend,
        privacy: 'Camera processed locally — never uploaded.',
        onFrame: (f) => frame.current(f),
        onStop: () => {
          handle.current = null
          setOn(false)
        },
      })
      setOn(true)
    } catch (e) {
      handle.current = null
      setError((e as Error)?.name === 'NotAllowedError' ? 'Camera permission was refused; gesture mode stays off.' : `Gesture mode could not start: ${(e as Error)?.message ?? e}`)
    } finally {
      setBusy(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { on, busy, error, supported, toggle }
}
