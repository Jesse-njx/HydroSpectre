import { create } from 'zustand'

export type LayerKey = 'water' | 'satellite' | 'flow' | 'concentration' | 'stations' | 'labels'
export type ViewKey = 'whole_lake' | 'western_basin' | 'central_basin' | 'eastern_basin'

interface AppState {
  hour: number
  playing: boolean
  speed: 0.5 | 1 | 2
  buffering: boolean
  hoverHour: number | null
  layers: Record<LayerKey, boolean>
  viewRequest: { view: ViewKey; nonce: number } | null
  commanderOpen: boolean
  /** Mission Control cinematic playback: chrome fades back while the plume plays. */
  cinema: boolean
  setCinema: (c: boolean) => void
  /** 3-D extruded columns of the concentration field (Mission Control). */
  view3d: boolean
  setView3d: (v: boolean) => void
  active: { runId: string | null; scenarioId: string | null; comparisonId: string | null }
  setActive: (a: Partial<AppState['active']>) => void
  pendingOverrides: { values: Record<string, number>; nonce: number } | null
  setPendingOverrides: (v: Record<string, number> | null) => void
  setHour: (h: number) => void
  setPlaying: (p: boolean) => void
  setSpeed: (s: 0.5 | 1 | 2) => void
  setBuffering: (b: boolean) => void
  setHoverHour: (h: number | null) => void
  setLayer: (k: LayerKey, v: boolean) => void
  requestView: (v: ViewKey) => void
  setCommanderOpen: (o: boolean) => void
}

export const useApp = create<AppState>((set) => ({
  hour: 0,
  playing: false,
  speed: 1,
  buffering: false,
  hoverHour: null,
  layers: { water: true, satellite: false, flow: true, concentration: true, stations: true, labels: true },
  viewRequest: null,
  commanderOpen: false,
  cinema: false,
  setCinema: (cinema) => set({ cinema }),
  view3d: false,
  setView3d: (view3d) => set({ view3d }),
  active: { runId: null, scenarioId: null, comparisonId: null },
  setActive: (a) => set((s) => ({ active: { ...s.active, ...a } })),
  pendingOverrides: null,
  setPendingOverrides: (v) => set({ pendingOverrides: v ? { values: v, nonce: Date.now() } : null }),
  setHour: (hour) => set({ hour }),
  setPlaying: (playing) => set({ playing }),
  setSpeed: (speed) => set({ speed }),
  setBuffering: (buffering) => set({ buffering }),
  setHoverHour: (hoverHour) => set({ hoverHour }),
  setLayer: (k, v) => set((s) => ({ layers: { ...s.layers, [k]: v } })),
  requestView: (view) => set({ viewRequest: { view, nonce: Date.now() } }),
  setCommanderOpen: (commanderOpen) => set({ commanderOpen }),
}))

/** Simulated hours advanced per real second at 1x. 72 h plays in 24 s. */
export const SIM_HOURS_PER_SECOND = 3
