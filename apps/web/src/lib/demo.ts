import { create } from 'zustand'

/**
 * Guided "Start live demo" mode. The coach never fakes progress: each step advances only when a real event
 * happens in the app (a route change caused by the user, playback starting, a job reaching "succeeded" on the
 * server, the Commander returning a validated plan, ...). Components report UI-only events with `signal()`.
 */
export type DemoSignal = 'commander-plan' | 'diff-on' | 'brief-ready'

interface DemoState {
  active: boolean
  minimized: boolean
  step: number
  stepStartedAt: number
  lastEvent: string | null
  signals: Partial<Record<DemoSignal, number>>
  start: () => void
  stop: () => void
  goto: (step: number, lastEvent?: string | null) => void
  setMinimized: (m: boolean) => void
}

const KEY = 'hs.demo'

function load(): Pick<DemoState, 'active' | 'step' | 'minimized'> {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    if (v && typeof v.step === 'number') return { active: !!v.active, step: v.step, minimized: !!v.minimized }
  } catch {
    /* storage unavailable */
  }
  return { active: false, step: 0, minimized: false }
}

function save(s: Pick<DemoState, 'active' | 'step' | 'minimized'>) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ active: s.active, step: s.step, minimized: s.minimized }))
  } catch {
    /* storage unavailable */
  }
}

export const useDemo = create<DemoState>((set, get) => ({
  ...load(),
  stepStartedAt: Date.now(),
  lastEvent: null,
  signals: {},
  start: () => {
    set({ active: true, step: 0, minimized: false, stepStartedAt: Date.now(), lastEvent: null })
    save(get())
  },
  stop: () => {
    set({ active: false })
    save(get())
  },
  goto: (step, lastEvent = null) => {
    set({ step, stepStartedAt: Date.now(), lastEvent })
    save(get())
  },
  setMinimized: (minimized) => {
    set({ minimized })
    save(get())
  },
}))

export function signal(name: DemoSignal) {
  useDemo.setState((s) => ({ signals: { ...s.signals, [name]: Date.now() } }))
}
