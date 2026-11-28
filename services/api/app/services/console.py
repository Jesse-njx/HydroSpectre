"""Operator console summary: KPI cards and a "needs attention" list, all computed from stored data.

Every KPI carries a `how` string that says exactly how it was computed, and a `kind` (measured / simulated /
derived / workspace). Nothing here is estimated or made up: when a figure cannot be computed (for example,
no comparison has been run yet) the value is null and the card says why.
"""
from __future__ import annotations

from datetime import timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import utcnow
from ..models import Comparison, Job, Observation, SimulationRun, Station
from ..security.auth import Principal

# US EPA (2019) recommended recreational water quality criterion for microcystins, 8 ug/L. The GLERL value is
# *particulate* microcystin, which is one part of total microcystins, so exceeding 8 ug/L here is a lower bound.
MICROCYSTIN_CRITERION_UGL = 8.0
MICROCYSTIN_REF = ("US EPA 2019 recommended recreational criterion for total microcystins (8 ug/L); "
                   "GLERL reports particulate microcystin, a part of the total")


def _station_link(ext_id: str) -> str:
    return f"/field?station={ext_id}"


def console_summary(db: Session, p: Principal) -> dict:
    ws = p.workspace.id
    runs = list(db.scalars(select(SimulationRun).where(SimulationRun.workspace_id == ws,
                                                       SimulationRun.deleted_at.is_(None))))
    seed = next((r for r in runs if r.is_seed), None)
    cmps = list(db.scalars(select(Comparison).where(Comparison.workspace_id == ws, Comparison.deleted_at.is_(None))
                           .order_by(Comparison.created_at.desc())))
    stations = list(db.scalars(select(Station).order_by(Station.external_id)))
    sites = [s for s in stations if s.kind != "buoy"]

    # ---------------------------------------------------------------- measured: microcystin season peaks
    peaks = []
    for s in sites:
        row = db.execute(select(Observation.value, Observation.observed_at)
                         .where(Observation.station_id == s.id, Observation.metric == "particulate_microcystin",
                                Observation.value.is_not(None))
                         .order_by(Observation.value.desc()).limit(1)).first()
        if row:
            peaks.append((s, float(row[0]), row[1]))
    over = [(s, v, t) for s, v, t in peaks if v >= MICROCYSTIN_CRITERION_UGL]
    latest_sample = db.scalar(select(func.max(Observation.observed_at))
                              .where(Observation.station_id.in_([s.id for s in sites])))
    if latest_sample is not None and latest_sample.tzinfo is None:
        latest_sample = latest_sample.replace(tzinfo=timezone.utc)

    # ---------------------------------------------------------------- simulated: baseline plume at stations
    probe_hits = []
    if seed and seed.status == "succeeded" and seed.metrics_json:
        m = seed.metrics_json
        thr = float(m.get("threshold", 1.0))
        for ext, series in sorted((m.get("probes") or {}).items()):
            if series and series[-1] >= thr:
                probe_hits.append((ext, float(series[-1]), thr, m["time_h"][-1]))

    # ---------------------------------------------------------------- workspace state
    by_status: dict[str, int] = {}
    for r in runs:
        by_status[r.status] = by_status.get(r.status, 0) + 1
    done_cmps = [c for c in cmps if c.status == "succeeded" and c.result_json.get("summary")]
    best = None
    for c in done_cmps:
        v = c.result_json["summary"].get("final_mass_pct_change")
        if v is not None and (best is None or v < best[1]):
            best = (c, v)
    compared = {c.baseline_run_id for c in cmps} | {c.intervention_run_id for c in cmps}
    uncompared = sorted((r for r in runs if not r.is_seed and r.status == "succeeded" and r.id not in compared),
                        key=lambda r: r.created_at, reverse=True)[:3]
    failed_jobs = []
    for j in db.scalars(select(Job).where(Job.workspace_id == ws, Job.status.in_(("failed", "cancelled")))
                        .order_by(Job.created_at.desc()).limit(20)):
        run = db.scalar(select(SimulationRun).where(SimulationRun.job_id == j.id, SimulationRun.deleted_at.is_(None)))
        cmp = db.scalar(select(Comparison).where(Comparison.job_id == j.id, Comparison.deleted_at.is_(None)))
        if run or cmp:  # jobs whose results were removed by Reset demo are no longer actionable
            failed_jobs.append((j, run, cmp))
        if len(failed_jobs) >= 3:
            break

    seed_stats = None
    if seed and seed.metrics_json:
        m = seed.metrics_json
        seed_stats = {"run_id": seed.id, "peak_area_km2": max(m["affected_area_km2"]),
                      "final_mass_proxy": m["mass_proxy"][-1], "duration_h": m["time_h"][-1],
                      "threshold_ru": m["threshold"], "frame_count": seed.frame_count}

    kpis = [
        {"id": "baseline_peak_area", "label": "Baseline peak affected area",
         "value": round(seed_stats["peak_area_km2"]) if seed_stats else None, "unit": "km2", "kind": "derived",
         "how": (f"Maximum over the {seed_stats['duration_h']:.0f} h precomputed baseline of (water cells with "
                 f"C >= {seed_stats['threshold_ru']} RU) x cell area. From the solver's stored metrics."
                 if seed_stats else "No succeeded baseline run in this workspace."),
         "link": f"/mission?run={seed.id}" if seed else None},
        {"id": "microcystin_sites", "label": "Sites above microcystin criterion this season",
         "value": len(over), "of": len(peaks), "unit": f"of {len(peaks)} sites", "kind": "measured",
         "how": (f"Count of GLERL weekly sites whose highest particulate microcystin sample this season is >= "
                 f"{MICROCYSTIN_CRITERION_UGL:g} ug/L ({MICROCYSTIN_REF}). Cached snapshot."),
         "link": _station_link(over[0][0].external_id) if over else "/field"},
        {"id": "runs", "label": "Simulation runs in workspace", "value": by_status.get("succeeded", 0),
         "unit": "succeeded", "kind": "workspace",
         "how": ("Rows in simulation_runs for your workspace (not deleted): "
                 + ", ".join(f"{k} {v}" for k, v in sorted(by_status.items())) + "."),
         "breakdown": by_status, "link": "/mission"},
        {"id": "best_reduction", "label": "Best modelled mass reduction",
         "value": round(best[1], 1) if best else None, "unit": "% mass proxy", "kind": "derived",
         "how": ("Lowest final-time mass-proxy change across your succeeded comparisons "
                 f"({len(done_cmps)}), (intervention - baseline) / baseline x 100."
                 if best else "No comparison has been run yet, so there is nothing to report. Run one in "
                              "Intervention Studio or ask the AI Commander."),
         "link": f"/interventions?cmp={best[0].id}" if best else "/interventions"},
    ]

    attention = []
    for s, v, t in sorted(over, key=lambda x: -x[1]):
        attention.append({"id": f"mc:{s.external_id}", "severity": "high", "kind": "measured",
                          "title": f"{s.external_id}: particulate microcystin peaked at {v:.1f} ug/L",
                          "detail": f"Sample of {t.date().isoformat()}, above {MICROCYSTIN_CRITERION_UGL:g} ug/L "
                                    f"({MICROCYSTIN_REF}).",
                          "link": _station_link(s.external_id) + "&metric=particulate_microcystin"})
    for j, run, cmp in failed_jobs:
        what = "Comparison" if cmp else "Simulation"
        attention.append({"id": f"job:{j.id}", "severity": "high", "kind": "workspace",
                          "title": f"{what} job {j.status}: {j.error_code or j.status}",
                          "detail": (j.error_detail or "No detail recorded.")[:160],
                          "link": (f"/interventions?cmp={cmp.id}" if cmp else f"/mission?run={run.id}")})
    for ext, v, thr, th in probe_hits:
        attention.append({"id": f"probe:{ext}", "severity": "medium", "kind": "simulated",
                          "title": f"{ext}: baseline plume reaches {v:.1f} RU at T+{th:.0f}h",
                          "detail": f"Simulated value at the station's grid cell is >= the {thr:g} RU threshold "
                                    f"(relative units, transport proxy).",
                          "link": _station_link(ext)})
    for r in uncompared:
        attention.append({"id": f"run:{r.id}", "severity": "info", "kind": "workspace",
                          "title": f"Run {r.id[:8]} has no intervention comparison yet",
                          "detail": f"Finished {r.finished_at.isoformat()[:16].replace('T', ' ')} UTC. Open it, then "
                                    "compare it in Intervention Studio." if r.finished_at else "Finished run.",
                          "link": f"/mission?run={r.id}"})
    if latest_sample:
        age = (utcnow() - latest_sample).days
        attention.append({"id": "snapshot", "severity": "info", "kind": "measured",
                          "title": f"Observation snapshot ends {latest_sample.date().isoformat()} ({age} days ago)",
                          "detail": "GLERL weekly sampling is a cached, provisional snapshot, not a live feed.",
                          "link": "/field"})

    return {"generated_at": utcnow().isoformat(), "user": {"display_name": p.user.display_name, "role": p.role},
            "baseline": seed_stats, "kpis": kpis, "attention": attention,
            "rules": {"microcystin_criterion_ugl": MICROCYSTIN_CRITERION_UGL, "microcystin_reference": MICROCYSTIN_REF}}
