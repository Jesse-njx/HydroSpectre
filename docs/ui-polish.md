# UI polish pass (2026-11-28)

Polish only: no palette, type, feature, API or solver changes. Provenance badges and honesty labels are kept; long text moved behind them.

## 1. Intro demoted, data first
- Signed-in users opening `/` go straight to the console (`/home`).
- Signed-out visitors get a data-first start page with no WebGL and no fade-in wait: the pitch and **Start live demo** sit beside a real data card, the precomputed baseline's final plume frame with its peak affected area (1,208 km², Simulated badge, seed / model version caption).
- That card is a static snapshot (`public/img/baseline_plume.png` + `.json`), produced from the running API by `apps/web/scripts/make-landing-snapshot.mjs`. The baseline is deterministic, so re-running the script reproduces it.
- The globe intro is replay-only at `/intro` (an **Intro** link in the header and on the start page).

## 2. Live demo guide never covers the product
- The guide is laid out in normal flow, not floating:
  - desktop, expanded: a 300 px column docked on the right, so the page content shrinks to fit beside it;
  - collapsed: a slim bar under the content (step n/10, title, Back / Next, expand, hide);
  - phone: the same bar works as a bottom sheet and starts collapsed.
- **Hide guide** persists for the session and survives navigation; **Guide** in the header brings it back. While hidden, the demo still advances on real events.
- The AI Commander drawer opens beside the docked guide instead of under it (CSS variables `--hs-coach-right` / `--hs-coach-bottom`).
- The e2e guided demo checks at each step that the guide's box intersects none of: the highlighted target, Play, scrubber, KPI panel, mini chart, console KPIs, attention list.

## 3. KPI dominance
- Console KPI values are 44 px tabular. The "how it is computed" text moved into the provenance badge's popover (hover or keyboard focus); the badges themselves stay visible.
- Empty states on first load:
  - Best reduction shows the baseline mass to beat, with a "No comparison yet - run two scenarios →" call to action instead of "—".
  - Runs shows "Baseline ready - change one input →".
- Mission Control KPI values went from 18 to 22 px, and their badges carry the same popovers.

## 4. Mission Control layout contract
- Left rail plus panel: at most 300 px. Right panel: 300 px.
- The run title is a compact top-centre chip, confined between the two panels. Run id, seed and solver diagnostics moved into the chip's tooltip and the right panel's "About this data".
- The legend lives in the right panel's footer. Map attribution is shown in that panel as text, since the on-map control collided with the timeline. On the console map, the station hint moved away from the attribution.
- Checked at 1440×950 and 1280×800: no overlaps.

## 5. Caveat diet
- Each panel shows at most one short muted caveat line. The full provenance and limitations text sits in an **About this data** expander (console, Mission Control, Satellite Intel, station panel, Intervention Studio).
- Satellite Intel: the evidence column narrowed to 300 px, so the swipe viewer is the widest element. The metadata wall became:
  - median / max chl-a tiles;
  - one compact line per product;
  - licence, source, retrieval date and limitations inside the expander.

## 6. Performance guardrail
- `src/lib/motion.ts` drives quality and motion:
  - quality starts low on phones and very high-DPR screens;
  - an fps watchdog drops to low quality after three 2-second windows under 30 fps;
  - low quality draws 35% of the flow particles; a "lite" chip in the header says so.
- **Reduce motion** (header toggle, persisted, defaults to `prefers-reduced-motion`): particles freeze in place, still drawn and coloured by the solver field, and CSS animation stops. Solver playback still works, because it is user-initiated.
- Maps pause their particle loop when scrolled off-screen (IntersectionObserver) or when the tab is hidden; the frame loop then polls 4×/s instead of every frame.
- The concentration canvas texture is re-uploaded only when the painted field changes, instead of every frame.
