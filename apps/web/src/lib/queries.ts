import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  apiGet,
  setCsrf,
  type Capabilities,
  type Comparison,
  type ConsoleSummary,
  type LiveWind,
  type JobEvent,
  type Metrics,
  type Region,
  type Run,
  type SessionInfo,
  type Station,
} from './api'

export function useSession() {
  return useQuery({
    queryKey: ['session'],
    queryFn: async ({ signal }) => {
      try {
        const s = await apiGet<SessionInfo>('/api/v1/auth/session', signal)
        setCsrf(s.csrf_token)
        return s
      } catch (e) {
        if ((e as { status?: number }).status === 401) {
          setCsrf(null)
          return null
        }
        throw e
      }
    },
    staleTime: 60_000,
    retry: 1,
  })
}

export const useCapabilities = () =>
  useQuery({ queryKey: ['capabilities'], queryFn: ({ signal }) => apiGet<Capabilities>('/api/v1/capabilities', signal), staleTime: 300_000 })

/** Real API reachability: a light public endpoint polled every 20 s (no retries, so failures show quickly). */
export const useApiReachable = () =>
  useQuery({ queryKey: ['api-ping'], queryFn: ({ signal }) => apiGet<Capabilities>('/api/v1/capabilities', signal), refetchInterval: 20_000, retry: false, staleTime: 0 })

export function useRegion(enabled = true) {
  return useQuery({
    queryKey: ['region'],
    enabled,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const list = await apiGet<{ items: { id: string }[] }>('/api/v1/regions', signal)
      return apiGet<Region>(`/api/v1/regions/${list.items[0].id}`, signal)
    },
  })
}

export const useStations = (regionId?: string) =>
  useQuery({
    queryKey: ['stations', regionId],
    enabled: !!regionId,
    staleTime: Infinity,
    queryFn: ({ signal }) => apiGet<{ items: Station[] }>(`/api/v1/regions/${regionId}/stations`, signal).then((r) => r.items),
  })

export const useRuns = (enabled = true) =>
  useQuery({ queryKey: ['runs'], enabled, queryFn: ({ signal }) => apiGet<{ items: Run[] }>('/api/v1/simulations', signal).then((r) => r.items) })

export const useRun = (id?: string | null) =>
  useQuery({
    queryKey: ['run', id],
    enabled: !!id,
    queryFn: ({ signal }) => apiGet<Run>(`/api/v1/simulations/${id}`, signal),
    refetchInterval: (q) => (q.state.data && ['queued', 'running'].includes(q.state.data.status) ? 1500 : false),
  })

export const useMetrics = (id?: string | null, ready = true) =>
  useQuery({
    queryKey: ['metrics', id],
    enabled: !!id && ready,
    staleTime: Infinity,
    queryFn: ({ signal }) => apiGet<{ metrics: Metrics }>(`/api/v1/simulations/${id}/metrics`, signal).then((r) => r.metrics),
  })

export const useComparison = (id?: string | null) =>
  useQuery({
    queryKey: ['comparison', id],
    enabled: !!id,
    queryFn: ({ signal }) => apiGet<Comparison>(`/api/v1/comparisons/${id}`, signal),
    refetchInterval: (q) => (q.state.data && ['queued', 'running'].includes(q.state.data.status) ? 1500 : false),
  })

/**
 * Follows a job through Server-Sent Events. Falls back to 2 s polling of /events.json if EventSource
 * errors repeatedly. Progress shown in the UI comes only from these server events.
 */
export function useJobEvents(jobId: string | null | undefined) {
  const [events, setEvents] = useState<JobEvent[]>([])
  const [transport, setTransport] = useState<'sse' | 'polling' | null>(null)
  const lastSeq = useRef(0)

  useEffect(() => {
    setEvents([])
    lastSeq.current = 0
    if (!jobId) return
    let closed = false
    let es: EventSource | null = null
    let poll: number | null = null
    let errors = 0
    const push = (e: JobEvent) => {
      if (e.seq <= lastSeq.current) return // de-duplicate on reconnect
      lastSeq.current = e.seq
      setEvents((prev) => [...prev, e])
      if (['succeeded', 'failed', 'cancelled'].includes(e.status)) stop()
    }
    const stop = () => {
      closed = true
      es?.close()
      if (poll) window.clearInterval(poll)
    }
    const startPolling = () => {
      setTransport('polling')
      poll = window.setInterval(async () => {
        try {
          const r = await apiGet<{ items: JobEvent[] }>(`/api/v1/jobs/${jobId}/events.json?after_seq=${lastSeq.current}`)
          r.items.forEach(push)
        } catch {
          /* keep polling */
        }
      }, 2000)
    }
    if (typeof EventSource !== 'undefined') {
      setTransport('sse')
      es = new EventSource(`/api/v1/jobs/${jobId}/events`, { withCredentials: true })
      es.addEventListener('job', (m) => push(JSON.parse((m as MessageEvent).data)))
      es.onerror = () => {
        errors++
        if (errors >= 3 && !closed) {
          es?.close()
          startPolling()
        }
      }
    } else startPolling()
    return stop
  }, [jobId])

  const last = events[events.length - 1]
  return { events, last, transport, done: !!last && ['succeeded', 'failed', 'cancelled'].includes(last.status) }
}

export const useConsole = () =>
  useQuery({ queryKey: ['console'], queryFn: ({ signal }) => apiGet<ConsoleSummary>('/api/v1/console', signal), refetchInterval: 30_000 })

/** Live wind (Open-Meteo model value, fetched and cached by the API server). Never invented: may be unavailable. */
export const useLiveWind = (enabled: boolean) =>
  useQuery({ queryKey: ['live-wind'], enabled, staleTime: 60_000, retry: false, queryFn: ({ signal }) => apiGet<LiveWind>('/api/v1/weather/wind', signal) })
