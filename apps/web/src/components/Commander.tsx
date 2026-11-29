import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { apiGet, apiPost, ApiError, type Scenario, type SessionInfo } from '../lib/api'
import { useApiReachable, useCapabilities, useJobEvents, useRegion, useRuns } from '../lib/queries'
import { useApp, type LayerKey, type ViewKey } from '../lib/store'
import { applyOverrides, createAndRun, startComparison, type InterventionSpec } from '../lib/actions'
import { Icon } from './ui'
import { signal } from '../lib/demo'

interface Action {
  tool: string
  args: Record<string, unknown>
  status: 'ready' | 'invalid' | 'forbidden' | 'done' | 'executed' | 'failed'
  errors: string[]
  effect: 'client' | 'server' | null
  requires_confirmation: boolean
  result_text?: string
  references?: { type: string; id: string; title?: string }[]
}
interface Turn {
  id: number
  who: 'user' | 'ai' | 'system'
  text: string
  mode?: string
  note?: string | null
  actions?: Action[]
  refs?: { type: string; id: string; title?: string }[]
}

const PRESETS = [
  'Show the western basin',
  'Run a 72-hour simulation with stronger westward currents',
  'Compare a 30% source reduction against the baseline',
  'Explain the assumptions',
]

type SpeechRec = {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error: string }) => void) | null
  start: () => void
  stop: () => void
}

function getRecognizer(): SpeechRec | null {
  const W = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }
  const C = W.SpeechRecognition ?? W.webkitSpeechRecognition
  return C ? new C() : null
}

function Waveform({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const ctx = c.getContext('2d')!
    let raf = 0
    let ac: AudioContext | null = null
    let an: AnalyserNode | null = null
    if (stream) {
      ac = new AudioContext()
      an = ac.createAnalyser()
      an.fftSize = 256
      ac.createMediaStreamSource(stream).connect(an)
    }
    const buf = new Uint8Array(128)
    const draw = () => {
      c.width = c.clientWidth * devicePixelRatio
      c.height = c.clientHeight * devicePixelRatio
      ctx.clearRect(0, 0, c.width, c.height)
      const n = 48
      const w = c.width / n
      if (an) an.getByteTimeDomainData(buf)
      for (let i = 0; i < n; i++) {
        const v = an ? Math.abs(buf[Math.floor((i / n) * buf.length)] - 128) / 128 : 0
        const h = Math.max(2, v * c.height * 1.6)
        ctx.fillStyle = an ? `rgba(34,211,238,${0.4 + v})` : 'rgba(142,163,191,0.25)'
        ctx.fillRect(i * w + 1, (c.height - h) / 2, w - 2, h)
      }
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => {
      cancelAnimationFrame(raf)
      ac?.close()
    }
  }, [stream])
  return <canvas ref={ref} className="h-8 w-full" aria-hidden="true" />
}

/** Which engine produced a reply, as a large unmissable banner. `mode` is the server's label string. */
function EngineLabel({ mode }: { mode: string }) {
  const rules = mode.startsWith('Deterministic')
  const grounded = mode.startsWith('grounded')
  return (
    <div
      className={clsx(
        'mb-2 flex items-center gap-2 rounded-md border px-2 py-1 text-[12px] font-semibold',
        grounded ? 'border-sky-300/40 bg-sky-400/10 text-sky-100' : rules ? 'border-amber-300/50 bg-amber-400/15 text-amber-100' : 'border-emerald-300/50 bg-emerald-400/15 text-emerald-100',
      )}
      data-testid="engine-label"
    >
      <span className="text-[9px] uppercase tracking-[0.14em] opacity-80">{grounded ? 'Written by' : 'Answered by'}</span>
      <span className="min-w-0 break-words">{mode}</span>
    </div>
  )
}

const AUTO_TOOLS = 'map view, layer on/off, timeline seek, loading a draft into the parameter panel'
const EXECUTE_TOOLS = 'running a simulation, running a comparison'

export function Commander({ session }: { session: SessionInfo }) {
  const open = useApp((s) => s.commanderOpen)
  const setOpen = useApp((s) => s.setCommanderOpen)
  const caps = useCapabilities()
  const probe = useApiReachable()
  const region = useRegion()
  const runs = useRuns()
  const nav = useNavigate()
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [lastEngine, setLastEngine] = useState<string | null>(null)
  const [busySince, setBusySince] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (busySince === null) return
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - busySince) / 1000)), 250)
    return () => clearInterval(t)
  }, [busySince])
  const [listening, setListening] = useState(false)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [sttConsent, setSttConsent] = useState(() => sessionStorage.getItem('hs.sttConsent') === '1')
  const [askConsent, setAskConsent] = useState(false)
  const [muted, setMuted] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [watchJob, setWatchJob] = useState<{ id: string; kind: 'run' | 'cmp'; target: string } | null>(null)
  const job = useJobEvents(watchJob?.id)
  const recRef = useRef<SpeechRec | null>(null)
  const idRef = useRef(1)
  const listRef = useRef<HTMLDivElement>(null)
  const sttAvailable = typeof window !== 'undefined' && !!getRecognizer()
  const ttsAvailable = typeof window !== 'undefined' && 'speechSynthesis' in window

  const add = (t: Omit<Turn, 'id'>) => setTurns((prev) => [...prev, { ...t, id: idRef.current++ }])
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  // When a job launched from the commander finishes, fetch a grounded description of the real result.
  useEffect(() => {
    if (!job.done || !watchJob) return
    const w = watchJob
    setWatchJob(null)
    if (job.last?.status !== 'succeeded') {
      add({ who: 'system', text: `Job ${job.last?.status}. ${job.last?.message ?? ''}` })
      return
    }
    apiPost<{ text: string; references: Turn['refs'] }>('/api/v1/ai/describe', w.kind === 'run' ? { topic: 'current_run', run_id: w.target } : { topic: 'comparison', comparison_id: w.target })
      .then((d) => add({ who: 'ai', text: d.text, refs: d.references, mode: 'grounded summary (template + stored statistics)' }))
      .catch((e) => add({ who: 'system', text: e instanceof Error ? e.message : 'Could not describe the result.' }))
  }, [job.done]) // eslint-disable-line react-hooks/exhaustive-deps

  const speak = (t: string) => {
    if (!ttsAvailable || muted) return
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(t)
    u.lang = 'en-US'
    u.rate = 1.02
    u.onend = () => setSpeaking(false)
    setSpeaking(true)
    speechSynthesis.speak(u)
  }
  const stopSpeaking = () => {
    if (ttsAvailable) speechSynthesis.cancel()
    setSpeaking(false)
  }

  const runClientAction = (a: Action) => {
    const st = useApp.getState()
    if (a.tool === 'set_map_view') st.requestView(a.args.region as ViewKey)
    if (a.tool === 'set_layer') st.setLayer(a.args.layer as LayerKey, a.args.visible as boolean)
    if (a.tool === 'seek_time') {
      st.setPlaying(false)
      st.setHour(a.args.hour as number)
    }
    if (a.tool === 'propose_scenario') {
      st.setPendingOverrides(a.args as Record<string, number>)
      if (!location.pathname.startsWith('/mission')) nav('/mission' + location.search)
    }
  }

  const currentScenario = async (): Promise<Scenario> => {
    const sid = useApp.getState().active.scenarioId ?? runs.data?.find((r) => r.is_seed)?.scenario_id
    if (!sid) throw new Error('No active scenario')
    return apiGet<Scenario>(`/api/v1/scenarios/${sid}`)
  }

  const executeServer = async (turnId: number, actions: Action[]) => {
    for (const a of actions) {
      if (a.status !== 'ready' || a.effect !== 'server') continue
      try {
        const base = await currentScenario()
        if (a.tool === 'run_simulation') {
          const p = applyOverrides(base.params, a.args as Record<string, number>)
          const { job: j } = await createAndRun(p, base.seed, `Commander: ${Object.entries(a.args).map(([k, v]) => `${k}=${v}`).join(', ') || 'rerun'}`.slice(0, 120))
          setWatchJob({ id: j.job_id, kind: 'run', target: j.run_id! })
          nav(`/mission?run=${j.run_id}&job=${j.job_id}`)
        } else if (a.tool === 'compare_interventions') {
          const j = await startComparison(base.id, (a.args.interventions as InterventionSpec[]) ?? [])
          setWatchJob({ id: j.job_id, kind: 'cmp', target: j.comparison_id! })
          nav(`/interventions?cmp=${j.comparison_id}&job=${j.job_id}`)
        }
        a.status = 'executed'
      } catch (e) {
        a.status = 'failed'
        a.errors = [e instanceof Error ? e.message : 'failed']
      }
    }
    setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, actions: [...actions] } : t)))
    // the job's live progress is shown on the page it opened; get the drawer out of the way of the maps
    if (actions.some((a) => a.status === 'executed') && window.innerWidth < 1800) setOpen(false)
  }

  const send = async (msg: string, prefer: 'auto' | 'deterministic' = 'auto') => {
    const m = msg.trim()
    if (!m || busy) return
    setText('')
    add({ who: 'user', text: m })
    setBusy(true)
    setElapsed(0)
    setBusySince(Date.now())
    try {
      const st = useApp.getState()
      // Pages without an explicit selection (console, satellite, ...) still show the precomputed baseline,
      // so fall back to it rather than telling the operator that no run is selected.
      const seed = runs.data?.find((x) => x.is_seed && x.status === 'succeeded')
      const runId = st.active.runId ?? seed?.id ?? null
      const scenarioId = st.active.scenarioId ?? (st.active.runId ? null : seed?.scenario_id) ?? null
      const r = await apiPost<{ mode: string; text: string; note: string | null; actions: Action[]; labels: { mode: string } }>('/api/v1/ai/command', {
        message: m,
        prefer,
        context: { region_id: region.data?.id ?? '', scenario_id: scenarioId, run_id: runId, comparison_id: st.active.comparisonId },
      })
      r.actions.filter((a) => a.status === 'ready' && a.effect === 'client').forEach((a) => {
        runClientAction(a)
        a.status = 'executed'
      })
      if (r.actions.some((a) => a.status === 'ready' && a.effect === 'server')) signal('commander-plan')
      setLastEngine(r.labels.mode)
      const said = [r.text, ...r.actions.filter((a) => a.result_text).map((a) => a.result_text!)].filter(Boolean).join(' ')
      const usable = r.actions.some((a) => a.status === 'ready' || a.status === 'done' || a.status === 'executed')
      const fallback = !r.actions.length ? 'No action.' : usable ? 'Plan ready.' : 'Could not carry that out; see the reason below.'
      add({ who: 'ai', text: said || fallback, mode: r.labels.mode, note: r.note, actions: r.actions, refs: r.actions.flatMap((a) => a.references ?? []) })
    } catch (e) {
      add({ who: 'system', text: e instanceof ApiError && e.status === 429 ? `Rate limited, retry in ${e.retryAfter ?? 5}s.` : e instanceof Error ? e.message : 'Command failed.' })
    } finally {
      setBusy(false)
      setBusySince(null)
    }
  }

  const startListening = async () => {
    if (!sttConsent) {
      setAskConsent(true)
      return
    }
    const rec = getRecognizer()
    if (!rec) return
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true })
      setStream(s)
    } catch {
      add({ who: 'system', text: 'Microphone permission denied. Use the text box instead.' })
      return
    }
    rec.lang = 'en-US'
    rec.interimResults = true
    rec.continuous = false
    rec.onresult = (e) => {
      const t = Array.from(e.results)
        .map((r) => r[0].transcript)
        .join(' ')
      setText(t) // dictation goes into the box for confirmation; nothing is sent automatically
    }
    const end = () => {
      setListening(false)
      setStream((s) => {
        s?.getTracks().forEach((t) => t.stop())
        return null
      })
    }
    rec.onend = end
    rec.onerror = (e) => {
      add({ who: 'system', text: `Speech recognition error: ${e.error}. Type the command instead.` })
      end()
    }
    recRef.current = rec
    rec.start()
    setListening(true)
  }
  const stopListening = () => recRef.current?.stop()

  const live = caps.data?.ai.live_available
  // The server probes the model endpoint itself; this poll only reads the result (shared with the header's API check).
  const modelPaused = !!live && probe.data?.ai.endpoint_probe?.ok === false
  return (
    <aside
      className={clsx(
        'fixed bottom-[var(--hs-coach-bottom,0px)] right-[var(--hs-coach-right,0px)] top-12 z-40 w-[420px] max-w-full flex-col border-l border-[var(--hs-line)] bg-[rgba(5,12,24,0.94)] backdrop-blur-xl',
        // display:none when closed (an off-canvas translated drawer would widen the mobile layout viewport)
        open ? 'flex' : 'hidden',
      )}
      aria-label="AI Commander"
      aria-hidden={!open}
      data-testid="commander"
    >
      <div className="flex items-center justify-between border-b border-[var(--hs-line)] px-4 py-3">
        <div>
          <div className="eyebrow">AI Commander</div>
          <div className="mt-0.5 flex items-center gap-2 text-xs">
            <span
              className={clsx('chip', live ? 'badge-measured' : 'badge-cached')}
              data-testid="ai-mode"
              title={live ? `Chain: primary (${caps.data?.ai.primary?.configured ? caps.data?.ai.primary?.requested_model : 'not configured'}) -> fallback (${caps.data?.ai.fallback_model?.configured ? caps.data?.ai.fallback_model?.requested_model : 'not configured'}) -> rule parser. Each reply names the model id the provider actually reported.` : undefined}
            >
              {live ? `LLM chain: primary${caps.data?.ai.fallback_model?.configured ? ' + fallback' : ''} + rules` : 'Rule parser (no LLM configured)'}
            </span>
            <span className="text-[var(--hs-faint)]">tools validated server-side</span>
          </div>
          <div className="mt-1 text-xs">
            {modelPaused && (
              <span className="chip badge-cached" data-testid="ai-paused" title="The server checks the model endpoint every few seconds. While it does not answer, commands go straight to the rule parser instead of waiting.">
                Model not answering right now: rules answer until it recovers
              </span>
            )}
          </div>
          {lastEngine && (
            <div className="mt-1 text-[11px] text-[var(--hs-dim)]" data-testid="last-engine">
              Last reply: <span className={clsx('font-semibold', lastEngine.startsWith('Deterministic') ? 'text-amber-200' : 'text-emerald-200')}>{lastEngine}</span>
            </div>
          )}
        </div>
        <button className="btn !p-1.5" onClick={() => setOpen(false)} aria-label="Close commander">
          <Icon name="close" />
        </button>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
        {turns.length === 0 && (
          <div className="text-sm text-[var(--hs-dim)]">
            <p>Speak or type an operational command. The model only proposes whitelisted tool calls; the API validates every argument and your role, and jobs run only after you confirm.</p>
            <p className="mt-2 text-xs text-[var(--hs-faint)]">Signed in as {session.user.role}. Results are described from stored run statistics, never from the model's imagination.</p>
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className={clsx('rounded-xl p-3 text-sm', t.who === 'user' ? 'ml-8 bg-cyan-400/10' : t.who === 'ai' ? 'mr-4 border border-[var(--hs-line)] bg-white/[0.03]' : 'bg-amber-400/10 text-amber-200')}>
            {t.mode && <EngineLabel mode={t.mode} />}
            <p className="leading-relaxed">{t.text}</p>
            {t.note && <p className="mt-1 text-[11px] text-amber-300">{t.note}</p>}
            {t.actions && t.actions.length > 0 && (
              <ul className="mt-2 space-y-1">
                {t.actions.map((a, i) => (
                  <li key={i} className="rounded-lg bg-black/30 px-2 py-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <code className="num text-cyan-200">{a.tool}</code>
                      {a.effect && (
                        <span className={clsx('ml-auto text-[10px]', a.effect === 'client' ? 'text-[var(--hs-faint)]' : 'font-semibold text-amber-200')}>
                          {a.effect === 'client' ? 'automatic' : a.status === 'executed' ? 'approved by you' : a.status === 'done' ? 'read-only, answered' : a.status === 'ready' ? 'needs Execute' : 'not run'}
                        </span>
                      )}
                      <span className={clsx('chip', a.status === 'invalid' || a.status === 'forbidden' || a.status === 'failed' ? 'badge-illustrative' : a.status === 'ready' ? 'badge-cached' : 'badge-measured')}>{a.status}</span>
                    </div>
                    <div className="num mt-0.5 break-all text-[10px] text-[var(--hs-dim)]">{JSON.stringify(a.args)}</div>
                    {a.errors.map((e) => (
                      <div key={e} className="mt-0.5 text-[11px] text-rose-300">
                        {e}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {t.actions?.some((a) => a.status === 'ready' && a.effect === 'server') && (
              <button className="btn btn-primary mt-2 !py-1 text-xs" data-testid="execute-plan" onClick={() => executeServer(t.id, t.actions!)}>
                <Icon name="play" /> Execute: run {t.actions.filter((a) => a.status === 'ready' && a.effect === 'server').length} job(s)
              </button>
            )}
            {t.refs && t.refs.length > 0 && (
              <div className="mt-2 text-[10px] text-[var(--hs-faint)]">
                References: {t.refs.map((r) => `${r.type}:${r.id.slice(0, 8)}${r.title ? ` (${r.title})` : ''}`).join(', ')}
              </div>
            )}
            {t.who === 'ai' && ttsAvailable && (
              <button className="mt-2 text-[11px] text-[var(--hs-dim)] hover:text-white" onClick={() => speak(t.text)} disabled={muted}>
                <Icon name="speaker" size={12} className="mr-1 inline" />
                Read aloud
              </button>
            )}
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-[var(--hs-dim)]" data-testid="ai-pending" role="status">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-300" />
            {live ? (
              <span>
                Waiting for the model... <span className="num">{elapsed}s</span>
                {elapsed >= (caps.data?.ai.primary?.timeout_s ?? 12) && caps.data?.ai.fallback_model?.configured ? ' - primary slow, trying fallback model' : ''}
                <span className="text-[var(--hs-faint)]"> (rule parser takes over if no model answers)</span>
              </span>
            ) : (
              <span>Parsing with rules... <span className="num">{elapsed}s</span></span>
            )}
          </div>
        )}
        {watchJob && !job.done && <div className="text-xs text-cyan-200">Job running: {job.last?.stage ?? 'queued'} {Math.round((job.last?.progress ?? 0) * 100)}%</div>}
      </div>

      {askConsent && (
        <div className="mx-4 mb-2 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-xs" role="dialog" aria-label="Speech recognition consent">
          Voice input uses your browser's speech recognition. In Chrome this sends audio to Google's speech service. Allow for this session?
          <div className="mt-2 flex gap-2">
            <button
              className="btn !py-1 text-xs"
              onClick={() => {
                sessionStorage.setItem('hs.sttConsent', '1')
                setSttConsent(true)
                setAskConsent(false)
              }}
            >
              Allow
            </button>
            <button className="btn !py-1 text-xs" onClick={() => setAskConsent(false)}>
              Use text only
            </button>
          </div>
        </div>
      )}

      <div className="border-t border-[var(--hs-line)] p-3">
        <div className="mb-2 grid grid-cols-2 gap-2 text-[10px] leading-snug" data-testid="hitl-boundary">
          <div className="rounded-md border border-[var(--hs-line)] bg-white/[0.03] p-1.5">
            <div className="font-semibold uppercase tracking-wider text-[var(--hs-dim)]">Runs automatically</div>
            <div className="text-[var(--hs-faint)]">{AUTO_TOOLS}. Nothing is computed or saved.</div>
          </div>
          <div className="rounded-md border border-amber-300/30 bg-amber-400/[0.06] p-1.5">
            <div className="font-semibold uppercase tracking-wider text-amber-200">Needs your Execute</div>
            <div className="text-[var(--hs-faint)]">{EXECUTE_TOOLS}. Starts server jobs only after you press Execute.</div>
          </div>
        </div>
        <div className="mb-2 flex flex-wrap gap-1">
          {PRESETS.map((p) => (
            <button key={p} className="chip text-[var(--hs-dim)] hover:text-white" onClick={() => send(p)} disabled={busy} data-testid={p.startsWith('Compare') ? 'preset-compare' : undefined}>
              {p}
            </button>
          ))}
        </div>
        {listening && <Waveform stream={stream} />}
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            send(text)
          }}
        >
          <button
            type="button"
            className={clsx('btn !p-2', listening && '!border-rose-400 !bg-rose-500/20')}
            onClick={listening ? stopListening : startListening}
            disabled={!sttAvailable}
            aria-label={listening ? 'Stop listening' : 'Push to talk'}
            title={sttAvailable ? 'Push to talk (dictation is placed in the box for you to confirm)' : 'Speech recognition not available in this browser'}
          >
            <Icon name="mic" />
          </button>
          <input
            className="min-w-0 flex-1 rounded-lg border border-[var(--hs-line-strong)] bg-black/40 px-3 py-2 text-sm outline-none focus:border-cyan-400"
            placeholder="e.g. Compare a 30% source reduction"
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            aria-label="Command text"
            data-testid="commander-input"
          />
          <button className="btn btn-primary !p-2" type="submit" disabled={busy || !text.trim()} aria-label="Send command">
            <Icon name="send" />
          </button>
        </form>
        <div className="mt-2 flex items-center gap-3 text-[11px] text-[var(--hs-faint)]">
          {ttsAvailable ? (
            <>
              <button onClick={stopSpeaking} disabled={!speaking} className="hover:text-white disabled:opacity-40">
                <Icon name="stop" size={10} className="mr-1 inline" />
                Stop voice
              </button>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={muted} onChange={(e) => (setMuted(e.target.checked), e.target.checked && stopSpeaking())} /> Mute
              </label>
            </>
          ) : (
            <span>Text-to-speech not available</span>
          )}
          {live && (
            <button className="ml-auto hover:text-white" onClick={() => send(text || PRESETS[0], 'deterministic')} title="Bypass the LLM">
              Use deterministic parser
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
