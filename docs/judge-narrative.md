# HydroSpectre: how to explain the design to judges

Companion to `pitch-script.md`. That file says what to do on stage. This one says how to describe each design choice so a judge hears a decision, not a feature.

Every explanation follows one pattern: **the constraint, the choice, the proof on screen.** Say the constraint in the user's words, the choice in one sentence, then point at something the judge can see.

## The thesis

> The target for Lake Erie is a 40% cut in phosphorus. Nobody can see what 40% looks like. HydroSpectre lets you see it before you pay for it.

Check before saying: the 40% figure is the binational phosphorus reduction target for the western and central basins under the Great Lakes Water Quality Agreement (Annex 4, adopted 2016, against a 2008 baseline). The 2014 Toledo event left roughly half a million people without tap water for about three days. Both are public record; confirm the wording against a primary source and cite it on the problem slide.

## The hook (the non-obvious point)

> Most pollution maps are pictures of the past. A manager's question is about the future: "if I change this one thing, what moves?" A picture can't answer that. Only a model you can rerun can.

Use this right before the first rerun. It turns "we have a map" into "we have an experiment".

## Design choices, and how to say them

| Choice | Say this | Point at |
|---|---|---|
| The plume is computed on the server by an advection-diffusion solver, not drawn | "Nothing on this map is an animation. Each frame is a time step of the solver." | Job stages appearing during a run |
| The grid is cut to the lake's real outline and nothing flows across land | "The water stops where the lake stops. That is a test, not a promise." | The plume bending along the shore; the test list |
| Baseline and intervention run with identical weather, camera and colour scale | "It is a controlled experiment. One thing changes, so the difference is caused by that one thing." | The two synced maps |
| Every number is labelled measured, derived or simulated | "You always know whether you are looking at the world or at our model of it." | The label beside a KPI |
| Units are relative, not mg/L | "We refused to print a concentration we cannot calibrate. A wrong unit looks more precise and is less true." | The legend |
| Each run exports a manifest: seed, parameters, model version | "A result you cannot rerun is an opinion. This file is how you rerun it." | The downloaded JSON |
| The Commander turns a sentence into one validated command from a fixed list | "The model translates. The solver decides. The model cannot make up a result because it never produces one." | The plan card before Execute |
| When the model is slow, a rule parser answers and says so | "It degrades in the open. The label tells you who answered." | The engine label |
| The baseline is precomputed and the app opens at T+72h | "The first thing you see is a finished result, not a loading bar." | First screen |

## Turn the weakest fact into the strongest moment

A 30% source cut gives exactly 30.0% less mass. A judge who finds this alone will think the model is trivial. Say it first, and frame it as the check passing live:

> "Watch this number. I cut the source by thirty percent and the mass drops by exactly thirty point zero. That is the model being linear in the source, which is what the physics says it should be, and it is one of our acceptance tests. What is not linear is where it goes. Change the wind and the same mass ends up on a different shoreline."

Then change the wind. The shoreline exposure changes while the total does not. That contrast is the memorable moment.

## Who does what

| Automatic | Suggested | Needs a person |
|---|---|---|
| Solver run, frame generation, statistics, manifest | The Commander's plan for a sentence | Pressing Execute on a plan; choosing the intervention; any conclusion drawn from the result |

One line for it: **"The AI proposes a run. A person starts it. The solver, not the AI, produces every number."**

## Rubric walk (say one sentence per item while clicking)

| Item | Sentence |
|---|---|
| Dashboard | "Mission Control: the lake, the timeline, and the numbers that changed." |
| Visualization | "Mass over time for both scenarios, drawn from the run." |
| AI voice | "I say a sentence, it shows me the plan, I approve it." |
| Automation | "Runs are real server jobs. I can leave the page and the job finishes." |
| Roles | "A Viewer can look. Only an Analyst can run. The server enforces it, not the button." |
| Setup | "One command, seeded, same result every time." |
| Report | "The manifest, and the decision brief, both generated from the run." |
| Real data | "Lake outline and satellite initial states are public data with dates and licences listed." |

The v2 additions are listed at the end.

## At the table (Saturday preliminary assessment)

Judges come to the table, so there is no stage and no slides. Have Mission Control open at T+72h before they arrive. Order: one sentence, press Play, change the wind and rerun, show the thirty-point-zero line, open the manifest. Then stop and let them click. Ask them one question back: "Which part would you want to see break?" It signals confidence and tells you what they care about.

## Close with a pilot, not a vision

> "Next step is small. Thirty days with one conservation authority: we load their monitored tributary loads, they compare three reduction plans they are already considering, and we measure one thing, whether the comparison changed which plan they would fund."

Do not claim a partner. Say "we would like to".

## Words to use and words to avoid

Use: what-if, rerun, controlled experiment, proxy, labelled, reproducible.
Avoid: forecast, predict, digital twin, real-time, accurate. Each invites a question the model cannot answer.

## If a judge pushes

| Push | Answer |
|---|---|
| "So it is a toy model." | "It is a teaching and planning proxy, and it says so on screen. What is not a toy is the discipline: tests for conservation and symmetry, and a manifest for every run. Swapping in measured currents changes the input, not the product." |
| "Why not use a real hydrodynamic model?" | "Those take hours per run and a specialist to operate. The point here is that a manager can ask ten questions in ten minutes. A calibrated model plugs in behind the same interface." |
| "Where is the AI?" | "In one place, on purpose: turning a sentence into a run. Everything you would need to trust is deterministic." |

## v2 additions (fill in after audit)

Audited on 2026-11-28: 71 backend tests, 9 unit tests and 9 Playwright tests pass on the v2 branch.

| Addition | Say this | Point at |
|---|---|---|
| Guided demo advances on real events | "The guide waits for the server to say the run succeeded. It never clicks for me and it never runs on a timer." | "Advances when the app reports the real event" |
| Operator console: every card carries a provenance tag | "Derived, measured, workspace record. You can tell at a glance which numbers are the lake and which are our model." | The four KPI cards |
| One real measurement leads the attention list | "This one is not ours. Station WE6 peaked at 15.4 micrograms per litre this season, against a recreational criterion of 8. That is a NOAA sample, and it is why the tool exists." | First row of Needs attention |
| Live wind, labelled as a model value | "The wind is live from Open-Meteo, and we label it model, not measured, because that is what their current value is. We would rather be exact than impressive." | "Live external (model)" |
| Use live wind, then rerun | "Today's wind, today's plume. The run name records where the wind came from." | Use live wind, Apply and run |
| 3D columns | "Same frames, same colours. Height is concentration, and the legend says so." | The 3D toggle |
| Decision brief | "One page for the person who signs the cheque: both plans, the difference, the chart, and the limits printed on the same page as the result." | Decision brief, then print |
| Commander boundary | "Two boxes: runs automatically, needs your Execute. Moving the camera is automatic. Spending compute is not." | The notice and the banner |
| Stall handling | "We measured our model provider stalling for a minute at a time. So the server checks it every twenty seconds. If it is not answering, your request goes straight to the rules and the label says so. You do not watch a spinner." | The Answered by banner |
| Reasoning turned down | "Picking a tool is not a reasoning task. We turned the model's hidden reasoning down: the median reply went from 2.8 seconds to 0.8, with the same tool picked in every test case." | Only if a judge asks about speed |

New demo path: Reset as Admin, sign out, Start live demo, then follow the ten steps. Use "Fill in 270 for me" if typing under pressure.

Be exact in three places. The microcystin figure is GLERL particulate microcystin compared with the US EPA 2019 criterion for total microcystins; say "particulate" and say the criterion is a US recreational one. The live wind is a numerical weather model value at a grid point, not a buoy. The 3D view was only run in a headless browser; try it on the demo laptop before relying on it.
