# HydroSpectre

**Live demo:** https://csclub.uwaterloo.ca/~j49ni/hydrospectre/ (pick a sample role: Analyst, Viewer or Admin; no password).

**See the Invisible. Simulate the Future.** A geospatial digital twin of Lake Erie's nutrient / harmful-algal-bloom problem (K-Dub Track 1, SDG 6.3). Real NOAA and NASA observations, a verifiable 2-D advection-diffusion transport model, and side-by-side treatment scenarios, all running offline.

> Educational transport proxy. Concentrations are **relative units (RU)**, not calibrated chlorophyll-a or microcystin. Not a forecast and not a drinking-water safety tool.

## Quick start (no Docker)

Requirements: Python 3.11+, Node 20+ with pnpm (or npm).

```bash
./scripts/demo.sh     # same as ./scripts/dev.sh, plus a reminder of the demo URL
```

Then open http://localhost:5173 and click **Start live demo** (it signs in as the Analyst sample role and a small coach panel walks you through the real app), or pick a **sample role** yourself. The script:

- creates `services/api/.venv` and installs the pinned requirements (first run only);
- installs the web dependencies (first run only);
- creates `.env` from `.env.example` if it is missing (AI off; the labelled deterministic parser is used);
- migrates and seeds the database (idempotent);
- starts the API on 127.0.0.1:8101 and Vite on port 5173 (Vite proxies `/api`).

**Ports**

- Web: 5173
- API: 8101
- API docs: http://localhost:5173/api/docs

To enable the live LLM, set `AI_MODE=live`, `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL` in `.env`. Optionally also set a fallback provider with `AI_FALLBACK_BASE_URL`, `AI_FALLBACK_API_KEY` and `AI_FALLBACK_MODEL`. Keys stay on the server.

**AI Commander chain**

1. The primary model is called with a short timeout (`AI_PRIMARY_TIMEOUT_SECONDS`, default 12 s) and no retries.
2. On timeout, connection error, 429, 402 or 5xx, the fallback model is tried once.
3. Otherwise the deterministic rule parser answers.

Every reply says which one answered. For a model it shows the model id **reported in the provider's response**, not the id that was requested, because a gateway may route a requested id to a different model. A 402 (no credit) fails fast and parks that provider for 10 minutes. `GET /api/v1/capabilities` lists whether the primary and the fallback are configured. While a request is pending, the drawer shows elapsed seconds.

**Latency and stall handling (measured on 2026-11-28).** Three things were added after live testing against the configured endpoint:

- `AI_REASONING_EFFORT` (default `low`) is sent to the primary provider. With the configured model, tool-selection calls took a median of 2.8 s with the provider's default reasoning and 0.8 s with `low`, with the same tool chosen in every test case. If a provider rejects the parameter, it is dropped and the request is retried once.
- `AI_BACKUP_MODEL` (optional) names a second model on the primary endpoint and key. It is tried last and reported as the fallback, with the model id the provider returns. It covers an unknown model id (HTTP 404) and model-specific errors; it does not help when the whole endpoint stalls. On the configured platform the backup id was answered by the same underlying model (the response reported the primary's model id), so here it only protects against a retired or mistyped model id.
- The endpoint sometimes stalls for one to three minutes for every model behind the key (single requests of 40 to 90 s were observed). A timeout therefore pauses that endpoint for 45 s, and a background probe (`AI_HEALTH_PROBE_SECONDS`, default 20, `0` = off) sends a one-token request and pauses the endpoint as soon as it stops answering within 5 s. While paused, requests are answered at once by the next tier and labelled as such; a probe that answers lifts the pause. `GET /api/v1/capabilities` shows the last probe result under `ai.endpoint_probe`.

### Docker Compose (production-like)

```bash
SESSION_SECRET=$(openssl rand -hex 32) POSTGRES_PASSWORD=change-me docker compose -f infra/docker-compose.yml --env-file .env up --build
# open http://localhost:8080
```

The stack has three services:

- **web**: nginx-unprivileged. It serves the build and proxies `/api`, and it is the only published port.
- **api**: FastAPI as a non-root user, with a read-only root filesystem and a volume for run artifacts.
- **db**: postgres:16.

The api and db services have no published port. The api also has outbound network access (AI provider, live wind). `--env-file .env` passes the `AI_*` settings; without it the stack runs on the rule parser. For a public host set `PUBLIC_APP_ORIGIN` to the site's origin. The stack was built and run on 2026-11-28: demo sign-in, demo data load and a live AI call were checked by hand against the stack; the automated tests still run on SQLite only.

## What a judge sees in five minutes

| Screen | What is real |
|---|---|
| **Start live demo** (landing and console) | A coach panel says what to click next and what just happened. It advances only on real events: a route change you caused, playback starting, a job reaching `succeeded` on the server, the Commander returning a validated plan, the brief loading. Dismissible (close or minimise), restartable, works from a reset demo. It highlights the next control; it never clicks for you |
| **Operator console** (`/home`) | Greeting, four KPI cards from `GET /api/v1/console` (each says how it is computed and links to its source), the baseline plume map, live wind, and a **Needs attention** list whose rows open the station, run or comparison detail page |
| **Live wind** | `GET /api/v1/weather/wind`: the API server fetches the current 10 m wind for the western basin from Open-Meteo (keyless), with a 4 s timeout and a 10 min cache. It is labelled as a numerical-weather-model value with its valid time and source, not as a buoy measurement. When unavailable the UI says so and keeps the manual value. **Use live wind** in Mission Control puts it into the draft; **Apply & run** reruns the solver and the run name records it |
| **3D view** | The **3D** button in Mission Control extrudes the solver's field as MapLibre `fill-extrusion` columns (2 x 2 solver cells, about 4 km), from the same frames and colour scale as the 2D layer, updated at most 8 times a second; the legend says height = relative concentration |
| **Decision brief** | From a finished comparison, **Decision brief** renders a one-page HTML report on the server (`POST /reports` with `format: html`, stored with sha256): both scenarios' parameters, the computed differences, a mass-proxy chart for both runs, model version, seed and input hashes, and the limits. Preview, **Download brief (.html)**, **Print / save as PDF** |
| **AI Commander** | Each reply carries a large **Answered by** banner (primary model id as reported, fallback model, or deterministic rule parser). The drawer states the boundary: map view, layers, seek and loading a draft run automatically; simulations and comparisons start only when you press **Execute** |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React 19 + TanStack Query<br/>MapLibre GL 6: canvas field layer + WebGL2 particles]
  end
  UI -- same-origin /api/v1 (cookie session + CSRF) --> API
  subgraph API[FastAPI]
    R[routers] --> S[services]
    S --> SOLV[NumPy solver hs-adr-1.2.0]
    S --> JOBS[bounded in-process executor<br/>job_events + SSE]
    S --> AI[OpenAI-compatible adapter<br/>whitelisted tools / deterministic parser]
  end
  API --> DB[(SQLite WAL / Postgres<br/>SQLAlchemy 2 + Alembic)]
  JOBS --> FS[(var/data/runs/*: float32 frames + manifest.json with sha256)]
  API --> FX[(fixtures/: Lake Erie mask, GLERL + NDBC observations,<br/>MODIS imagery, licensed photos)]
```

Details:

- docs/architecture.md: design, model and data flow
- docs/threat-model.md: security
- docs/demo.md: the click-by-click demo
- docs/assets.md: every data source and photo licence
- TASKS.md: what is done, stubbed or not done

### Layout

| Path | Contents |
|---|---|
| `apps/web` | Vite + React + TypeScript + Tailwind 4 SPA (pages: `/`, `/home`, `/mission`, `/interventions`, `/brief`, `/satellite`, `/field`; AI Commander drawer; live demo coach) |
| `services/api` | FastAPI app. The `app/` package holds `routers`, `services`, `model` (solver), `jobs`, `providers` (AI), `security`, `models.py` (ORM) and `alembic/`. Tests are in `services/api/tests` |
| `packages/contracts/openapi.json` | OpenAPI 3 contract, generated by `python -m app.cli openapi` |
| `fixtures/` | Committed, processed public data (mask, stations, observations, imagery, photos) and `provenance.json` |
| `scripts/` | `demo.sh` (one command), `dev.sh`, `fetch_assets.py` (re-downloads raw sources), `build_fixtures.py` (rebuilds the processed fixtures) |
| `infra/` | `docker-compose.yml`, `nginx.conf` |
| `tests/e2e` | Playwright end-to-end tests |

## Roles and security (enforced by the backend)

| Role | Can |
|---|---|
| viewer | read regions, observations, imagery and the workspace's runs and comparisons; use the AI Commander for read-only actions |
| analyst | everything a viewer can, plus create scenarios, run simulations and comparisons, generate reports, and use write tools in the AI Commander (after confirmation) |
| admin | everything an analyst can, plus register data sources (https only), **Reset demo**, and read the audit log |

Authentication and request protection:

- Sessions come from demo login, which is clearly labelled with sample roles and has no passwords.
- Tokens are created with `secrets.token_urlsafe` and only their sha256 hash is stored.
- The session cookie `hs_session` is HttpOnly and SameSite=Lax, and Secure when served over https.
- Every state-changing request needs an `X-CSRF-Token` header and passes an Origin allowlist check.
- Every resource query is scoped to the caller's workspace; another tenant's ID returns 404.
- Long-running POSTs accept an `Idempotency-Key` (a replay returns the same job; a different body returns 409).
- Errors are RFC 9457 Problem Details.
- Login and AI calls are rate-limited, and there are per-workspace job quotas.
- An audit log records actor, action, resource and result.

## API (all under `/api/v1`; the full contract is in `packages/contracts/openapi.json`)

- Health and capabilities:
  - `GET /healthz`, `GET /readyz` (database, lake mask and baseline run)
  - `GET /api/v1/capabilities` (AI, map, TTS/STT; no secrets)
- Auth:
  - `GET auth/demo-identities`, `POST auth/demo-login`, `GET auth/session`, `POST auth/logout`
- Data:
  - `GET regions`, `regions/{id}`, `regions/{id}/stations`
  - `GET observations?region_id=&station_id=&metric=&from=&to=&cursor=&limit=`
  - `GET imagery`, `imagery/{id}/file`, `media`, `media/{key}`, `data-sources`, `interventions`
  - `POST data-sources` (admin only)
- Model:
  - `POST scenarios` (water-mask and range validation) and `GET scenarios[/{id}]`
  - `POST simulations` returns 202 `{job_id,status,events_url}`
  - `GET simulations/{id}`, `/metrics`, `/frames/{i}` (gzip little-endian float32 with `X-Frame-Shape`, `X-Frame-Dtype`, `X-Frame-Unit` and `X-Frame-Time-H` headers)
  - `POST comparisons` returns 202; `GET comparisons/{id}`, `/difference/{i}`
- Jobs:
  - `GET jobs/{id}`, `POST jobs/{id}/cancel`
  - `GET jobs/{id}/events` (SSE with 15 s heartbeat and Last-Event-ID) and `events.json` (polling fallback)
- Console and live data:
  - `GET console` (KPIs with how-computed text, needs-attention list; workspace-scoped)
  - `GET weather/wind` (Open-Meteo current wind, server-side, cached, `available: false` with a reason when it fails)
- AI:
  - `POST ai/command` returns validated tool calls plus text and references
  - `POST ai/describe` returns a grounded description of a stored result
- Reports and admin:
  - `POST reports` (json / csv / md, or html decision brief for a comparison, with sha256); `GET reports/{id}/download?inline=true` previews the brief and `GET reports/{id}/download`
  - `POST admin/reset-demo`, `GET admin/audit`

## Data sources (details and licences in docs/assets.md)

- **Lake Erie outline and water mask:** Natural Earth 10m lakes (public domain), rasterised to a 192 x 88 grid (6,279 water cells, about 2 km cells).
- **Observations:** NOAA GLERL western Lake Erie weekly HAB sampling (8 stations; current season, provisional). Readings below the detection limit are stored as `null` with a flag, never as 0.
- **Buoy:** NOAA NDBC 45005 meteorology and water temperature on the historical bloom dates.
- **Live wind (only runtime source):** Open-Meteo forecast API current 10 m wind (model value, CC BY 4.0, keyless), fetched and cached by the API server.
- **Satellite:** MODIS Aqua true colour (NASA GIBS) and MODIS Aqua chlorophyll-a (NASA OBPG via NOAA CoastWatch ERDDAP) for 5 historical bloom dates.
- **Basemap:** NASA Blue Marble NG (GIBS) and Natural Earth vectors, bundled offline with no CDN.
- **Photos:** 11 Wikimedia Commons photos (NOAA GLERL public domain; CC BY 2.0 and CC BY 4.0 credited in the UI).

All observation data are **cached snapshots** and the UI says so. The one live external input is the current wind from **Open-Meteo** (CC BY 4.0, keyless), fetched by the API server and labelled as a model value; set `WEATHER_LIVE=false` to run fully offline.

## Model limitations

- 2-D depth-averaged transport of a relative tracer: no algal growth, temperature, light, settling or sediment exchange.
- Uniform background current plus a disclosed wind-drift factor (2 % of wind speed, downwind). No 3-D hydrodynamics, seiches or real circulation.
- The basin boundary is closed and no-flux, so outflow to the Niagara River is not modelled and mass piles up against the shore.
- Intervention effects are user-entered fractions, not measured efficiencies. Cost is not modelled.

## Graceful degradation

| Missing | Behaviour |
|---|---|
| AI key or provider | Labelled deterministic English rule parser, with the same validated tools |
| Provider errors | Primary (short timeout, no retry), then the fallback once, then the rule parser; 402 is cached for 10 min, and repeated failures open a per-provider circuit breaker |
| WebGL | 2-D canvas map and a static Blue Marble poster on the landing page |
| SSE | Polling of `events.json` |
| Microphone or Web Speech API | Text input. STT needs explicit consent; TTS is opt-in and mutable |
| Network | The demo runs fully offline; live wind then reads "Live wind unavailable" with the reason and the manual value is kept |

## Tests (results from the last run; see TASKS.md for the commands)

| Suite | Command | Result |
|---|---|---|
| Backend: solver acceptance, API contracts, auth, IDOR, CSRF, idempotency, SSE resume, AI provider failures | `cd services/api && .venv/bin/python -m pytest` | 71 passed |
| Frontend unit (Vitest + Testing Library) | `cd apps/web && pnpm test` | 9 passed |
| Typecheck / lint / build | `pnpm typecheck`, `pnpm lint`, `pnpm build` | clean / 0 problems / built |
| Secrets not in bundle | `pnpm check:bundle-secrets` | OK |
| E2E (Playwright: demo path, guided live demo from reset to brief, 3D + live wind, AI Commander, roles + reset, MODIS initial state, mobile 390 and 375) | `cd apps/web && PW_CHANNEL=chrome npx playwright test` | 9 passed |
| Dependency audit | `pnpm audit` | no known vulnerabilities (pip-audit not installed, not run) |

Screenshots (1440x900, 1920x1080 and 390x844) are in `docs/screenshots/`. Regenerate them with `cd apps/web && PW_CHANNEL=chrome node scripts/screenshots.mjs`.

## Third-party software

- MapLibre GL JS (BSD-3)
- React, React Router, TanStack Query, Zustand, clsx (MIT)
- Tailwind CSS (MIT)
- Fontsource Inter, Space Grotesk and JetBrains Mono (OFL)
- FastAPI, Starlette, Pydantic (MIT)
- SQLAlchemy and Alembic (MIT)
- NumPy (BSD)
- httpx (BSD)
- uvicorn (BSD)

The inferno colour-map control points come from matplotlib (CC0). No templates or pre-existing project code were reused; everything was written during the event.

## Serving under a path prefix

The live demo runs behind a reverse proxy at a path prefix (`/~user/app/`). Build the web app with
`VITE_BASE_PATH=/~user/app/` and serve it with `vite preview`: assets, routes and API calls then carry the prefix
(`apps/web/src/lib/basePath.ts`). With the default `/` nothing changes.

## Interface: "Abyssal Observatory"

The front end wears a deep-water identity: a surface-to-abyss gradient with a faint caustics shader behind non-map
screens, liquid-glass panels, and a live instrument readout (the map's true centre, view width, bearing and pitch).

- **Camera flights.** Full-size maps never cut: each view takes off from where the previous one left the camera and
  flies to its own scene (`apps/web/src/map/flyToScene.ts`). Choosing a station in Field Ops flies along the shoreline to it.
- **Cinematic playback.** Pressing play in Mission Control fades the chrome back, closes letterbox bars and lets the
  camera drift; any input restores the controls. It stays off during the guided demo and under reduced motion.
- **Gesture mode** (Mission Control and Satellite Intel, off by default): a webcam hand tracker, MediaPipe HandLandmarker,
  served entirely from `apps/web/public/vendor/mediapipe` and processed in the browser. Open palm orbits the map, a pinch
  grabs the timeline and scrubs the plume through simulated time, two hands zoom. Esc switches it off; the app is fully
  usable with the camera denied.
- **Quality governor.** `apps/web/src/lib/quality.ts` samples the frame rate and steps down (fewer particles and no edge
  shimmer, then pixel ratio 1) if 30 fps cannot be held for two seconds. Mission Control shows the live fps.
- **Landing.** The first viewport is the baseline plume playing over the lake with the modelled affected area in large
  type (after sign-in, since all data needs a session). The rotating-Earth intro runs for at most 2.5 s on a first visit.
