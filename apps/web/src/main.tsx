import './lib/basePath' // first: patches URL handling when served under a path prefix
import { BASE } from './lib/basePath'
import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/600.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/jetbrains-mono/400.css'
import './styles.css'
import { Shell } from './components/Shell'
import { ApiError } from './lib/api'
import { Caustics, PointerFx } from './components/fx'

const Landing = lazy(() => import('./pages/Landing'))
const Mission = lazy(() => import('./pages/Mission'))
const Interventions = lazy(() => import('./pages/Interventions'))
const Satellite = lazy(() => import('./pages/Satellite'))
const Field = lazy(() => import('./pages/Field'))
const Home = lazy(() => import('./pages/Home'))
const Brief = lazy(() => import('./pages/Brief'))

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      // retry only idempotent reads, never on auth/validation errors; respect 429
      retry: (n, e) => n < 2 && !(e instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(e.status)),
      retryDelay: (n, e) => (e instanceof ApiError && e.retryAfter ? e.retryAfter * 1000 : 500 * 2 ** n),
      refetchOnWindowFocus: false,
    },
  },
})

const Loading = () => <div className="grid h-full place-items-center text-[var(--hs-dim)]">Loading...</div>

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter basename={BASE || undefined}>
        <Caustics />
        <PointerFx />
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/home" element={<Shell><Home /></Shell>} />
            <Route path="/mission" element={<Shell><Mission /></Shell>} />
            <Route path="/brief" element={<Shell><Brief /></Shell>} />
            <Route path="/interventions" element={<Shell><Interventions /></Shell>} />
            <Route path="/satellite" element={<Shell><Satellite /></Shell>} />
            <Route path="/field" element={<Shell><Field /></Shell>} />
            <Route path="/commander" element={<Navigate to="/mission" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
