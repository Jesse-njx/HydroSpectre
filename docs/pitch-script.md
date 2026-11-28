# HydroSpectre — Pitch and Demo Video Script

Status: demo steps reconciled with the build agent's report on 2026-11-28; the coordinator's independent audit is recorded under "Audit result" once done. Deck: https://claude.ai/artifact/EmAFuP3zr1zxaoTsbgoBet

Track 1, SDG 6.3. Format assumed from the event site: 2 min live pitch + 3 min Q&A; YouTube demo video of about 2 min (aim for 1:55).

## One sentence (say it first, rehearse it out loud)

> HydroSpectre is a what-if simulator for water pollution in Lake Erie.

## The line judges should repeat

> A flight simulator for cleanup decisions.

## Live pitch — 2:00

| Time | What you say | What is on screen |
|---|---|---|
| 0:00–0:10 | "HydroSpectre is a what-if simulator for water pollution in Lake Erie." | Deck: cover |
| 0:10–0:25 | "Every summer, nutrients running off into the western basin feed harmful algal blooms. The people deciding what to fix have to choose between plans they can't see. Let me show you." | Deck: problem, then switch to product |
| 0:25–1:25 | Live demo (below) | Product, Mission Control |
| 1:25–1:45 | "The plume comes from a real solver on a grid cut to the lake's shape. It ships with physics tests: mass conservation, symmetry, reproducibility. Every number says whether it was measured, derived or simulated." | Deck: what is real |
| 1:45–2:00 | "Pilots don't learn on real passengers. Watershed managers shouldn't learn on a real lake. HydroSpectre is a flight simulator for cleanup decisions. The voice Commander runs on GLM-5.3 from Spur." | Deck: close |

### Live demo — 60 seconds

v2: the same path is available as a guided tour. On the landing page click **Start live demo**; a small coach panel says what to click next and only advances when the app reports the real event. Use it for the filmed demo and when judges click on their own. The console (step 1) is new: "Four numbers, each computed from the database, and a list of what needs attention."

0. Before the pitch: sign in as Admin, Reset demo, sign out.
1. Click Analyst (Sample Role), then Enter Mission Control. Fly-in to the western basin. "This is Lake Erie."
2. Mission Control opens at T+72h on the precomputed baseline. Press Play to run it from T+0. "That plume is solver output from the server, not an animation."
3. Set "Wind from" to 270 and click Apply & run simulation. Real job stages appear. "Different input, different result."
4. Open AI Commander, click the preset "Compare a 30% source reduction against the baseline", then Execute plan. If the model is slow the rule parser answers and says so. "Two maps, same camera, same colour scale, same weather."
5. In Intervention Studio turn on Difference overlay. Mass proxy reads -30.0% because the model is linear in the source; say that rather than letting a judge discover it. Then click **Decision brief**: a one-page report built on the server from both runs, with parameters, differences, a chart, seed, model version and the limits. "This is what you hand your boss." (JSON still downloads the full manifest.)

Optional if time allows: **3D** in Mission Control (height = relative concentration, same frames) and **Use live wind** (Open-Meteo model value, labelled; if offline the UI says it is unavailable).

If anything stalls: say "let me try that again" once, then play the recorded backup.

## Demo video — 1:55 (filming deferred)

Nothing here has been recorded. Record only after the audit signs off the demo path.

| Time | Voiceover | Shot to capture |
|---|---|---|
| 0:00–0:12 | The problem, as in the live pitch. | [FILM] Opening globe fly-in to Lake Erie |
| 0:12–0:40 | "Release a source, run seventy-two hours. Every frame is computed on the server." | [FILM] Mission Control, timeline playing, KPI panel visible |
| 0:40–1:00 | "Change the wind. The result changes because the model reran." | [FILM] Parameter panel edit, job stages, new result |
| 1:00–1:30 | "Ask for a comparison in plain English." | [FILM] Commander command, dual-map comparison playing, difference curve |
| 1:30–1:45 | "It ships with physics tests, and every number is labelled." | [FILM] Terminal running the solver tests, passing |
| 1:45–1:55 | "A flight simulator for cleanup decisions. SDG 6.3." | [FILM] Manifest download, then logo and repo URL |

Also capture one still of the dual-map comparison for the deck's demo slide.

## Q&A — 3:00

| Question | Answer |
|---|---|
| Who exactly is this for? | Watershed managers and researchers comparing nutrient-reduction options, and educators explaining them. |
| Which part did you build this weekend? | All of it: solver, API, job runner and interface, written with AI coding agents. The lake outline and imagery come from public sources listed in docs/assets.md. |
| What breaks first at scale? | Compute. The solver is explicit and runs in one process, so grid size and parallel runs are capped. Next is a job queue and a finer grid. |
| Is this a forecast? | No. It is a transport model in relative units for teaching and planning. It does not model algae growth. |
| Why should we trust the numbers? | The acceptance tests are in the repo: mass conservation, symmetric diffusion, centroid drift, reproducibility. Run them. |
| Where does the data come from? | Sources, licences and dates are in docs/assets.md. Anything without a source shows as unavailable. |
| What does the AI do? | It turns a sentence into a validated tool call. It cannot run anything outside a fixed list, and with no key a rule parser takes over. |

Volunteer one weakness before being asked: currents are a uniform background plus a wind term, not measured, so a 30% source cut gives exactly 30% less mass.

## Submission text (draft)

**Title:** HydroSpectre — a what-if simulator for Lake Erie water pollution

**Description:** HydroSpectre lets a watershed manager change one input and see how pollution would move through Lake Erie. A real advection–diffusion solver runs on the server over a grid masked to the lake outline; the map, timeline and statistics are its output. An intervention studio runs a baseline and a reduction scenario under identical conditions and shows the computed difference on two synced maps. A voice Commander turns plain English into validated simulation commands. Every figure is labelled measured, derived or simulated, and each run exports a manifest with seed, parameters and model version. It is a teaching and planning proxy for SDG 6.3, not a forecast.

## Audit result (2026-11-28)

Reproduced by the auditing session: 59 backend tests (13 of them solver acceptance tests: mass conservation, symmetric diffusion, centroid drift, linear source scaling, bit-identical reruns, no flow across land), 9 unit tests, typecheck, the bundle secret check and 6 Playwright tests pass; scenario endpoints return 401 without a session; a viewer is refused by the backend. Not verified: a live model answer in this audit (the endpoint timed out for the build agent and the rule parser answered, labelled as such), the fallback model (its key returns HTTP 402), Docker, voice input.

Demo risk: the Commander may answer from the rule parser after about 12 s. The preset comparison command works either way; do not promise "the AI understood that" unless the label says a model answered.

## Confirm before recording

- [x] The solver acceptance tests pass in the shipped build
- [ ] The Commander comparison command works with the live model and with AI disabled
- [ ] The manifest download contains seed, parameters and version
- [ ] Each "what is real" claim on the deck matches the build
- [ ] Limits slide matches README limits
- [ ] Demo login buttons work; reset restores the same state
