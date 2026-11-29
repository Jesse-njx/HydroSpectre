export interface GestureHand {
  /** Palm centre, 0..1, mirrored like the preview. */
  x: number
  y: number
  dx: number
  dy: number
  /** Pinch point (between thumb and index tips), 0..1. */
  px: number
  py: number
  open: boolean
  pinch: boolean
  pinchStart: boolean
  pinchEnd: boolean
  ratio: number
}
export interface GestureFrame {
  lost: boolean
  hands: GestureHand[]
  spread?: number | null
  dSpread?: number
  reacquired?: boolean
}
export interface GestureOptions {
  loadVision: () => Promise<unknown>
  wasmUrl: string
  modelUrl: string
  legend: [string, string][]
  privacy?: string
  onFrame: (f: GestureFrame) => void
  onStop?: (reason?: string) => void
}
export function gestureSupported(): boolean
export function startGestures(opts: GestureOptions): Promise<{ stop: (reason?: string) => void }>
