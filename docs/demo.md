# HydroSpectre demo (90-120 s, offline)

## Before you present

1. Run `./scripts/dev.sh` and open http://localhost:5173. No network is needed.
2. Sign in as **Admin (Sample Role)** and click **Reset demo** in the top bar, then confirm. The workspace is now back to the deterministic seed: one precomputed baseline run, 37 frames, peak affected area 1,208 km².
3. Click **Sign out**, so the demo starts on the landing page.

Optional: set `AI_MODE=disabled` in `.env` so the Commander uses the labelled deterministic parser and spends no credits. With live AI on, the drawer badge reads "LLM chain: primary + fallback + rules". Each reply is labelled "Primary model: <id>", "Fallback model: <id>" (the id the provider reported) or "Deterministic rule parser". The drawer shows elapsed seconds while waiting, and a "Use deterministic parser" bypass is available. If the primary is slow, expect up to about 12 s before failover.

## Guided path (v2): Start live demo

From a reset demo (Admin, Reset demo, Sign out), on the landing page:

| # | Do | The coach advances when |
|---|---|---|
| 1 | Click **Start live demo** | Real demo sign-in as Analyst; the operator console opens (`/home`) with KPI cards, the baseline map, live wind and Needs attention |
| 2 | Click **Open Mission Control** | Mission Control opens on the precomputed baseline at T+72h |
| 3 | Press **Play** | Playback starts from T+0 |
| 4 | Set **Wind from** to 270 (or click the coach's **Fill in 270 for me**, or **Use live wind**), then **Apply & run simulation** | The API returns 202 and the URL carries the new run and job |
| 5 | Wait | The new run reaches `succeeded` on the server; the coach quotes its peak area against the baseline |
| 6 | Open **AI Commander**, click the preset **Compare a 30% source reduction against the baseline** | The Commander returns a validated plan (the banner says which engine answered) |
| 7 | Press **Execute** | The comparison is created; the Studio opens (the drawer closes so the maps are visible) |
| 8 | Wait | The comparison reaches `succeeded`; the coach quotes the mass-proxy change (-30.0%) |
| 9 | Toggle **Difference overlay** | The toggle is switched on |
| 10 | Click **Decision brief** | The server-rendered brief has loaded; download it or print it |

The coach can be minimised, closed, stepped back or skipped, and restarted from the console or landing page. Signing out or Reset demo closes it.

## Click path (manual, v1)

| # | Time | Do | What the audience sees (all real) |
|---|---|---|---|
| 1 | 0:00 | Landing page. Click **Analyst (Sample Role)**, then **Enter Mission Control** | NASA Blue Marble globe; 4 s fly-in to the western basin with a live lat/lon and view-width read-out |
| 2 | 0:10 | Mission Control opens on the precomputed baseline at **T+72h** | Plume from the Maumee and Detroit sources; KPIs: area 1,208 km² (derived), mass proxy 10,077 RU·km² and peak 109.9 RU (simulated), 9 stations (measured) |
| 3 | 0:20 | Click **WE2** on the map | Station panel: NOAA GLERL photo (public domain) and latest measured readings with dates and quality flags; below-detection values say "below detection" |
| 4 | 0:30 | Press **Play** (or Space) | The run restarts at T+0 and plays 72 h at 3 h/s, interpolating the solver's 2 h frames. Particles follow the effective current; the mini-chart cursor tracks the time |
| 5 | 0:45 | In **Scenario parameters**, set **Wind from** to `270` (and optionally Maumee load to `200`), then click **Apply & run simulation** | Real job stages (validating, solving, rendering, complete) with progress; the new run autoplays. The plume is pushed east instead of north-east |
| 6 | 1:05 | Open **AI Commander** and click the preset **"Compare a 30% source reduction against the baseline"** (or type or speak it) | A validated tool plan `compare_interventions(source_reduction 0.3)` with an **Execute plan** confirm button (no action without confirmation) |
| 7 | 1:15 | Click **Execute plan** | Intervention Studio opens with the comparison job running, then both maps play in sync on the same colour scale |
| 8 | 1:30 | Toggle **Difference overlay** and scrub the timeline | The right map shows the per-cell intervention minus baseline difference (blue means less). Curves and the summary give -30.0 % mass proxy, which is exact because the model is linear in the sources |
| 9 | 1:45 | Click **JSON** under Scenario manifest | A report downloads with the seed, parameters, model version, input hashes, artifact sha256 and limitations |
| 10 | 1:55 | Close on the SDG 6.3 line and the limitations | The studio summary states that the numbers are "modelled differences of a simplified transport proxy, not real-world treatment efficiency"; the report carries the full limitations list |

Alternative for step 6, done manually: open **Intervention Studio**, keep **Agricultural Runoff Reduction 40 %** selected and click **Run comparison**. This gives about -26.7 % mass proxy at T+72h on the baseline, because only the agricultural Maumee load is cut.

## Fallbacks during the pitch

- **WebGL fails:** the map switches to a 2-D canvas and the landing page shows a static Blue Marble poster.
- **A job fails or the API restarts:** an error with **Try again** appears. Reload the page; the URL keeps the run, comparison and job.
- **Microphone is refused or unavailable:** type the command or click a preset.
- **Reset:** Admin, then **Reset demo**. This is safe to repeat.

## Automated rehearsal

`cd apps/web && PW_CHANNEL=chrome npx playwright test` runs the following against the running stack:

- this path (mission, wind change, re-run, comparison, difference, export)
- the commander path
- the role and reset checks
