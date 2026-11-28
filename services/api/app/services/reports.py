"""Scenario manifests / reports built from stored runs (template + real statistics only)."""
from __future__ import annotations

import csv
import hashlib
import io
import json

from sqlalchemy.orm import Session

from ..db import utcnow
from ..model.solver import MODEL_VERSION
from ..models import Comparison, DataSource, Region, Scenario, SimulationRun
from .region import load_region_grid

LIMITATIONS = [
    "Educational transport proxy: relative units (RU), not calibrated concentrations or chlorophyll-a.",
    "No algal growth, temperature, light, settling or sediment exchange processes.",
    "Uniform background current plus a disclosed wind-drift factor; no 3-D hydrodynamics or seiches.",
    "Closed no-flux basin boundary: outflow to the Niagara River is not modelled.",
    "Not a forecast, drinking-water safety judgement or emergency decision tool.",
]


def _csv_safe(v):
    s = "" if v is None else str(v)
    return "'" + s if s[:1] in ("=", "+", "-", "@") and not _is_number(s) else s


def _is_number(s: str) -> bool:
    try:
        float(s)
        return True
    except ValueError:
        return False


def run_block(db: Session, run: SimulationRun) -> dict:
    scen = db.get(Scenario, run.scenario_id)
    return {"run_id": run.id, "scenario_id": scen.id, "scenario_name": scen.name, "seed": scen.seed,
            "scenario_version": scen.version, "params": scen.params_json, "model_version": run.model_version,
            "input_hash": run.input_hash, "frames_sha256": run.diagnostics_json.get("frames_sha256"),
            "frame_shape": run.diagnostics_json.get("frame_shape"),
            "created_at": run.created_at.isoformat(),
            "finished_at": run.finished_at.isoformat() if run.finished_at else None,
            "diagnostics": run.diagnostics_json, "metrics": run.metrics_json}


def build_report(db: Session, run: SimulationRun | None, cmp: Comparison | None) -> dict:
    g = load_region_grid()
    region = db.get(Region, (db.get(Scenario, (run or db.get(SimulationRun, cmp.baseline_run_id)).scenario_id)).region_id)
    src = db.get(DataSource, region.source_id)
    doc = {"report_type": "simulation" if run else "comparison", "generated_at": utcnow().isoformat(),
           "app": "HydroSpectre", "model_version": MODEL_VERSION, "data_mode": "simulation",
           "region": {"id": region.id, "name": region.name, "grid": region.grid, "projection": region.projection,
                      "mask_checksum_sha256": g.meta["mask_checksum_sha256"],
                      "mask_source": {"title": src.title, "url": src.url, "license": src.license}},
           "limitations": LIMITATIONS}
    if run:
        doc["run"] = run_block(db, run)
    else:
        doc["comparison"] = {"id": cmp.id, "interventions": cmp.interventions_json,
                             "metric_definition": cmp.metric_definition,
                             "applied": cmp.result_json.get("applied"), "summary": cmp.result_json.get("summary"),
                             "aligned": cmp.result_json.get("aligned"), "note": cmp.result_json.get("note")}
        doc["baseline_run"] = run_block(db, db.get(SimulationRun, cmp.baseline_run_id))
        doc["intervention_run"] = run_block(db, db.get(SimulationRun, cmp.intervention_run_id))
    return doc


def render(doc: dict, fmt: str) -> tuple[bytes, str]:
    if fmt == "json":
        return json.dumps(doc, indent=1, allow_nan=False).encode(), "application/json"
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        if doc["report_type"] == "simulation":
            m = doc["run"]["metrics"]
            w.writerow(["# HydroSpectre simulation", doc["run"]["run_id"], "seed", doc["run"]["seed"],
                        "model", doc["model_version"], "generated_at", doc["generated_at"]])
            w.writerow(["time_h", "mass_proxy_RU_km2", "mean_RU", "max_RU", "affected_area_km2"])
            for k, t in enumerate(m["time_h"]):
                w.writerow([t, m["mass_proxy"][k], m["mean"][k], m["max"][k], m["affected_area_km2"][k]])
        else:
            c = doc["comparison"]
            w.writerow(["# HydroSpectre comparison", c["id"], "seed", doc["baseline_run"]["seed"], "model",
                        doc["model_version"], "generated_at", doc["generated_at"]])
            cols = list(c["aligned"][0].keys())
            w.writerow(cols)
            for row in c["aligned"]:
                w.writerow([_csv_safe(row[k]) for k in cols])
        return buf.getvalue().encode(), "text/csv"
    if fmt == "html":
        from .brief import render_brief

        return render_brief(doc).encode(), "text/html"
    # markdown summary (template + real numbers)
    lines = [f"# HydroSpectre {doc['report_type']} report", "", f"Generated {doc['generated_at']} - model {doc['model_version']}", ""]
    if doc["report_type"] == "simulation":
        r = doc["run"]
        m = r["metrics"]
        lines += [f"Run `{r['run_id']}` (seed {r['seed']}, input hash `{r['input_hash'][:12]}`)", "",
                  f"- Duration: {m['time_h'][-1]:.0f} h, {len(m['time_h'])} frames",
                  f"- Final mass proxy: {m['mass_proxy'][-1]:.1f} RU*km2 (simulated)",
                  f"- Peak concentration: {max(m['max']):.2f} RU (simulated)",
                  f"- Peak area >= {m['threshold']} RU: {max(m['affected_area_km2']):.0f} km2 (derived)"]
    else:
        s = doc["comparison"]["summary"]

        def pct(v):
            return "n/a (baseline is zero)" if v is None else f"{v:+.1f}%"

        lines += [f"Comparison `{doc['comparison']['id']}`", "",
                  f"- Final mass proxy change: {pct(s['final_mass_pct_change'])}",
                  f"- Final affected-area change: {pct(s['final_area_pct_change'])}",
                  f"- Peak affected area: {s['peak_area_baseline_km2']:.0f} -> {s['peak_area_intervention_km2']:.0f} km2"]
    lines += ["", "## Limitations", *[f"- {x}" for x in doc["limitations"]]]
    return "\n".join(lines).encode(), "text/markdown"


def checksum(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()
