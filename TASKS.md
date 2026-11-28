# TASKS: status of the HydroSpectre build

Legend: **Done** means implemented and exercised by tests or screenshots. **Stub / labelled** means present but intentionally limited, and the UI says so. **Not done** means absent.

## P0

| Item | Status | Evidence |
|---|---|---|
| Real Lake Erie mask (Natural Earth 10m, public domain) | Done | `fixtures/region_lake_erie.json` (checksum), `test_mass_conserved_without_decay_on_real_lake_mask` |
| Map (MapLibre, tilted 2.5-D, offline basemap) | Done | screenshots 03/04; no CDN; 2-D canvas fallback without WebGL |
| Advection-diffusion-source-decay engine with CFL substeps | Done | 13 solver acceptance tests in `services/api/tests/test_solver.py` |
| Parameter changes re-run the real solver | Done | E2E `mission-to-comparison` (wind 225 to 270, new run verified via API), `test_parameters_really_change_the_result` |
| Synchronised dual-map intervention studio, same scale, seed and threshold | Done | E2E, screenshots 05/06, `test_comparison_source_reduction_is_exactly_proportional` |
| Result statistics (mass proxy, mean/max, area above threshold) | Done | KPIs, curves, report |
| Backend API with roles, workspace scoping, Problem Details, idempotency, SSE jobs | Done | 54 pytest tests |
| Offline fixtures with provenance | Done | `fixtures/provenance.json` (41 downloads with sha256), docs/assets.md |
| Landing page, one-click sample roles, Reset demo | Done | screenshots 01, E2E `roles-and-reset` |

## P1

| Item | Status | Notes |
|---|---|---|
| Opening fly-to (globe, 4.2 s, skippable, remembered per session, reduced-motion aware) | Done | MapLibre globe; static Blue Marble poster without WebGL. Mid-flight frames look soft because the bundled raster tiles stop at z4 (see screenshot 02) |
| Satellite Intel split viewer (true colour vs chl-a, opacity, zoom/pan, evidence drawer) | Done | 5 historical dates; RGB labelled "visual reference" only |
| Station photos with licences | Done | 11 Commons photos, credited in the UI; labelled "representative, not necessarily this station" |
| LLM tools (OpenAI-compatible, validated whitelist, confirmation for writes) | Done | Chain: primary, then fallback once, then rules. Each reply names who answered and the model id the provider reported. Tests use a mock transport with no network (primary timeout leads to the fallback; fallback 402 leads to the rules with a note; primary OK leaves the fallback untouched). A live smoke call during the first build produced valid `compare_interventions` + `set_map_view`. See "Not done / not verified" for the fallback key |
| Deterministic parser fallback (labelled) | Done | `test_deterministic_parser_presets`, E2E `commander` |
| TTS (browser speechSynthesis, opt-in, stop, mute, captions) / STT (Web Speech, consent first) | Done (browser-dependent) | Not testable headless; text input always works |

## P2

| Item | Status | Notes |
|---|---|---|
| Reports / scenario manifest (JSON, CSV, MD with sha256, seed, parameters, versions, limitations) | Done | E2E download check |
| Optimised GPU particles | Done | WebGL2 custom layer, 3,500 points, seeded, driven by the run's effective current |
| Real raster initial condition | Done | Scenario parameters, **Initial state**: "Clean lake" or a MODIS chl-a 8-day grid for one of the 5 cached dates (C0 = chl/10, explained under the control). Unknown dates are rejected with 422 at creation. Covered by `test_modis_initial_condition_seeds_the_field_and_unknown_dates_are_rejected`. The default demo still starts from zero |
| Historical wind/current forcing | Not done | NDBC 45005 data are displayed in Field Ops but are not used as model forcing; the model uses uniform user-set wind and current |

## v2 (hackathon branch `v2-hackathon`)

| Item | Status | Evidence |
|---|---|---|
| Start live demo (guided coach, advances on real events, dismissible, restartable, works from reset) | Done | `apps/web/src/components/Coach.tsx`, `lib/demo.ts`; E2E `guided-demo` runs reset -> brief through the coach |
| Operator console `/home` (greeting, 4 KPI cards with how-computed text, baseline map, live wind, needs-attention rows linking to detail pages) | Done | `GET /api/v1/console` (`app/services/console.py`); `test_console_*`; E2E checks 1,208 km2, WE6 row and best reduction null then -30.0% |
| Live wind (Open-Meteo, server-side, 4 s timeout, 10 min cache, labelled model value, unavailable state) | Done | `app/services/weather.py`; 7 tests with a mock transport (no network); one manual live call during the build returned a valid reading |
| 3D extruded columns (fill-extrusion, same frames and colour scale, 2 x 2 cells, <= 8 updates/s) | Done | E2E checks the extrusion source has columns; FPS not measured on real hardware (headless SwiftShader only) |
| Decision brief (server HTML + print stylesheet, sha256, preview, download, print) | Done | `app/services/brief.py`; `test_html_decision_brief_uses_the_comparison_numbers`; headless Chrome prints it on one Letter page |
| Commander engine banner and automatic vs Execute boundary | Done | `Commander.tsx`; E2E checks the banner and the boundary text |
| Mobile 375 px for console and coach | Done (headless) | E2E `mobile 375`; real phone not checked |
| `scripts/demo.sh` one command | Done | Wrapper around `dev.sh` (venv, install, migrate, seed, API + web) |

## Stubbed or labelled on purpose

- **Cost estimates:** not modelled. The Intervention Studio says so; there is no cost input.
- **Camera feeds:** none. Field Ops shows "Not implemented: no camera feeds" instead of a fake feed.
- **pH:** not in the GLERL datashare, so it is shown as "unavailable" with that reason on the row. Other missing readings say "no record at this station".
- **Data-source registration (admin):** stores metadata only. The server never fetches the URL (an SSRF guard), so there is no import pipeline.
- **"Live source" data mode:** never used for observations. All observations are cached snapshots and are labelled as such. The only live input is the Open-Meteo wind (v2), labelled as a model value.

## Not done / not verified

- **Docker Compose stack:** built and run on 2026-11-28 with Postgres (sample-role sign-in, seeded baseline run and a live AI Commander answer checked by hand). The automated tests still run on SQLite only.
- **Redis / separate worker:** not implemented. The in-process bounded executor is a documented single-instance limitation: running jobs are lost on restart and marked failed on the next start.
- **PostGIS:** not used. Geometry is GeoJSON in a JSON column and spatial work happens in the application layer.
- **TypeScript client types from OpenAPI:** not generated. `packages/contracts/openapi.json` exists, and the web app uses hand-written types in `src/lib/api.ts`.
- **Fallback model actually answering:** not verified. The coordinator measured that the configured fallback key returns HTTP 402 (no credit) for every model, so in practice the chain currently goes primary, then the rule parser, and the fallback attempt shows as `fallback: ai_payment_required`. No document claims the fallback model answered.
- **pip-audit:** not run because it is not installed. `pnpm audit` reports no known vulnerabilities.
- **Lighthouse / FPS:** not measured. The only measurement is that a cold reload of `/mission` shows the baseline KPIs in about 1.7 s (Playwright, local, headless).
- **Accessibility:** no full audit. Keyboard shortcuts, ARIA labels and focus rings exist; native `confirm()` is used for Reset demo.
- **Real-device check:** mobile was only checked headlessly at 390 px. Below the md breakpoint, Mission Control shows compact KPIs (area, mass proxy and peak, each with its data kind) and a bottom sheet for station and source cards above the timeline.

## Deviations from the spec

- **Map engine:** MapLibre globe + 2.5-D map instead of Cesium/Three.js. One engine serves both the globe and the maps.
- **TypeScript:** 6.0.3, because typescript-eslint does not support TS 7 yet.
- **Database:** SQLite by default, which the spec allows as a labelled single-instance demo. Postgres is used by the compose stack, which was run by hand; the tests do not cover it.
- **AI Commander:** a global drawer. `/commander` redirects to `/mission`.
- **Playwright browser:** the bundled browser cache was incomplete on this machine, so tests run with `PW_CHANNEL=chrome`, which uses the installed Chrome headlessly with a throwaway profile.

## Verification commands (last run)

```bash
cd services/api && .venv/bin/python -m pytest        # 71 passed
cd apps/web && npx tsc -b --noEmit                   # exit 0
cd apps/web && npx eslint src                        # 0 problems
cd apps/web && npx vitest run                        # 9 passed
cd apps/web && npm run build                         # built
cd apps/web && npm run check:bundle-secrets          # OK
cd apps/web && PW_CHANNEL=chrome npx playwright test # 9 passed (with ./scripts/demo.sh running)
cd apps/web && pnpm audit                            # no known vulnerabilities
```
