"""One-page printable decision brief (HTML + print stylesheet) for a finished comparison.

Every number on the page is read from the stored report document (comparison result, both runs' scenario
parameters, metrics and diagnostics). The text around the numbers is a fixed template; nothing is generated
by a language model and nothing is estimated.
"""
from __future__ import annotations

from html import escape

KIND_LABEL = {
    "agricultural_runoff_reduction": "Agricultural runoff reduction",
    "wastewater_treatment_upgrade": "Wastewater treatment upgrade",
    "wetland_buffer": "Wetland buffer",
    "source_reduction": "Source reduction (all sources)",
}

BRIEF_LIMITS = [
    "Transport proxy: a 2-D depth-averaged advection-diffusion-decay model of a passive tracer. No algal growth, "
    "temperature, light, settling or sediment exchange.",
    "Relative units (RU): concentrations and the mass proxy are not calibrated chlorophyll-a, phosphorus or "
    "microcystin and must not be read as such.",
    "Not a forecast: weather and currents are uniform user inputs held constant for the whole run; no 3-D "
    "hydrodynamics, seiches or Niagara outflow (closed basin).",
    "Linear in the source: the field is the sum of each source's response, so cutting a load by a fraction cuts "
    "that load's contribution by exactly that fraction. Percent changes therefore restate the input assumption "
    "through transport; they are not measured treatment efficiencies, and cost is not modelled.",
]


def _f(v, digits=1, unit=""):
    if v is None:
        return "n/a"
    s = f"{v:,.{digits}f}"
    return f"{s} {unit}".strip()


def _pct(v):
    return "n/a (baseline is zero)" if v is None else f"{v:+.1f}%"


def _param_rows(bp: dict, ip: dict) -> list[tuple[str, str, str]]:
    def srcs(p):
        return [p["source"], *p.get("additional_sources", [])]

    def zones(p):
        z = p.get("wetland_zones") or []
        return ", ".join(f"{x['zone_id'].replace('_', ' ')} {x['removal_fraction'] * 100:.0f}%" for x in z) or "none"

    rows = [
        ("Wind speed (10 m)", _f(bp["wind"]["speed_mps"], 1, "m/s"), _f(ip["wind"]["speed_mps"], 1, "m/s")),
        ("Wind from", _f(bp["wind"]["direction_deg"], 0, "deg"), _f(ip["wind"]["direction_deg"], 0, "deg")),
        ("Wind drift factor", _f(bp["wind_drift_factor"] * 100, 1, "%"), _f(ip["wind_drift_factor"] * 100, 1, "%")),
        ("Background current u / v", f"{bp['current']['u_mps']:.3f} / {bp['current']['v_mps']:.3f} m/s",
         f"{ip['current']['u_mps']:.3f} / {ip['current']['v_mps']:.3f} m/s"),
        ("Horizontal diffusivity", _f(bp["diffusion_m2s"], 0, "m2/s"), _f(ip["diffusion_m2s"], 0, "m2/s")),
        ("Decay rate", f"{bp['decay_per_s']:.2e} /s", f"{ip['decay_per_s']:.2e} /s"),
        ("Duration / frame step", f"{bp['duration_hours']} h / {bp['frame_interval_hours']} h",
         f"{ip['duration_hours']} h / {ip['frame_interval_hours']} h"),
        ("Threshold for affected area", _f(bp["threshold_ru"], 2, "RU"), _f(ip["threshold_ru"], 2, "RU")),
        ("Initial state", bp.get("initial_condition_id") or "Clean lake (C = 0)",
         ip.get("initial_condition_id") or "Clean lake (C = 0)"),
        ("Wetland zones", zones(bp), zones(ip)),
    ]
    ib = {s["id"]: s for s in srcs(ip)}
    for s in srcs(bp):
        t = ib.get(s["id"])
        rows.append((f"Load: {s['name']}", _f(s["intensity"], 1, "RU*km2/h"),
                     _f(t["intensity"], 1, "RU*km2/h") if t else "removed"))
    return rows


def _chart(aligned: list[dict]) -> str:
    W, H = 640, 190
    pl, pr, pt, pb = 58, 12, 10, 28
    t = [r["time_h"] for r in aligned]
    b = [r["baseline_mass"] for r in aligned]
    i = [r["intervention_mass"] for r in aligned]
    tmax = max(t) or 1.0
    ymax = max(max(b), max(i), 1e-9) * 1.08

    def x(v):
        return pl + v / tmax * (W - pl - pr)

    def y(v):
        return H - pb - v / ymax * (H - pt - pb)

    grid = "".join(
        f'<line x1="{pl}" x2="{W - pr}" y1="{y(f * ymax):.1f}" y2="{y(f * ymax):.1f}" class="g"/>'
        f'<text x="{pl - 6}" y="{y(f * ymax) + 3:.1f}" text-anchor="end">{f * ymax:,.0f}</text>'
        for f in (0, 0.25, 0.5, 0.75, 1.0))
    xt = "".join(f'<text x="{x(f * tmax):.1f}" y="{H - 10}" text-anchor="middle">T+{f * tmax:.0f}h</text>'
                 for f in (0, 0.25, 0.5, 0.75, 1.0))

    def line(vals, cls):
        pts = " ".join(f"{x(tt):.1f},{y(v):.1f}" for tt, v in zip(t, vals))
        return f'<polyline points="{pts}" class="{cls}"/>'

    return (f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Mass proxy over time, baseline and intervention">'
            f'{grid}{xt}{line(b, "lb")}{line(i, "li")}'
            f'<text x="12" y="{(H - pb + pt) / 2:.0f}" transform="rotate(-90 12 {(H - pb + pt) / 2:.0f})" '
            f'text-anchor="middle">RU*km2</text></svg>')


CSS = """
:root{--ink:#0f172a;--dim:#475569;--line:#cbd5e1;--acc:#0e7490;--base:#b45309}
*{box-sizing:border-box}
body{-webkit-print-color-adjust:exact;print-color-adjust:exact;margin:0;background:#f1f5f9;color:var(--ink);font:12px/1.45 -apple-system,"Segoe UI",Inter,Arial,sans-serif}
.page{max-width:820px;margin:16px auto;background:#fff;padding:28px 32px;border:1px solid var(--line)}
h1{font-size:19px;margin:2px 0 2px}
h2{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim);margin:14px 0 6px;font-weight:600}
.eyebrow{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--acc);font-weight:600}
.meta{color:var(--dim);font-size:11px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.kpi{border:1px solid var(--line);border-radius:6px;padding:7px 9px}
.kpi .l{font-size:10px;color:var(--dim)}
.kpi .v{font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.kpi .s{font-size:10px;color:var(--dim)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:3px 6px;border-bottom:1px solid #e2e8f0;vertical-align:top}
th{font-size:10px;color:var(--dim);font-weight:600}
tr.chg td{background:#ecfeff}
td.k{color:var(--dim)}
svg{width:100%;height:auto}
svg text{font-size:9px;fill:#475569;font-family:ui-monospace,Menlo,monospace}
svg .g{stroke:#e2e8f0}
svg .lb{fill:none;stroke:var(--base);stroke-width:2}
svg .li{fill:none;stroke:var(--acc);stroke-width:2}
.legend span{display:inline-flex;align-items:center;gap:5px;margin-right:14px;font-size:11px}
.legend i{display:inline-block;width:14px;height:3px}
.cols{display:grid;grid-template-columns:1.25fr 1fr;gap:18px}
ul{margin:0;padding-left:16px}
li{margin:2px 0}
code{font:10px ui-monospace,Menlo,monospace;word-break:break-all}
.foot{margin-top:12px;border-top:1px solid var(--line);padding-top:6px;color:var(--dim);font-size:10px}
@media (max-width:640px){.page{margin:0;padding:16px;border:0}.kpis{grid-template-columns:1fr 1fr}.cols{grid-template-columns:1fr}}
@page{size:letter;margin:10mm}
@media print{body{background:#fff;font-size:10.5px}.page{margin:0;border:0;padding:0;max-width:none}
 h2{margin:9px 0 4px}.kpi .v{font-size:15px}}
"""


def render_brief(doc: dict) -> str:
    c = doc["comparison"]
    br, ir = doc["baseline_run"], doc["intervention_run"]
    s = c["summary"]
    aligned = c["aligned"]
    last = aligned[-1]
    bp, ip = br["params"], ir["params"]
    ivs = "; ".join(
        f"{KIND_LABEL.get(iv['kind'], iv['kind'])} {iv['reduction_fraction'] * 100:.0f}%"
        + (f" ({iv['area_id'].replace('_', ' ')})" if iv.get("area_id") else "")
        for iv in c["interventions"])
    applied = c.get("applied") or []
    applied_rows = "".join(
        f"<li>{escape(KIND_LABEL.get(a['kind'], a['kind']))}: "
        + (f"{escape(a['source_id'])} load {a['intensity_before']:.1f} &rarr; {a['intensity_after']:.1f} RU*km2/h"
           if "source_id" in a else
           f"{escape(str(a.get('area_id', '')).replace('_', ' '))} extra decay {a['extra_decay_per_s']:.2e} /s")
        + "</li>" for a in applied)
    rows = "".join(
        f'<tr class="{"chg" if bv != iv else ""}"><td class="k">{escape(k)}</td><td>{escape(bv)}</td>'
        f"<td>{escape(iv)}{' &#9664;' if bv != iv else ''}</td></tr>"
        for k, bv, iv in _param_rows(bp, ip))
    kpis = [
        ("Mass proxy at T+%.0fh" % s["final_time_h"], _pct(s["final_mass_pct_change"]),
         f"{_f(last['baseline_mass'], 0)} &rarr; {_f(last['intervention_mass'], 0)} RU*km2"),
        ("Affected area at T+%.0fh" % s["final_time_h"], _pct(s["final_area_pct_change"]),
         f"{_f(last['baseline_area_km2'], 0)} &rarr; {_f(last['intervention_area_km2'], 0)} km2"),
        ("Peak affected area", _pct(s["peak_area_pct_change"]),
         f"{_f(s['peak_area_baseline_km2'], 0)} &rarr; {_f(s['peak_area_intervention_km2'], 0)} km2"),
        ("Peak concentration at T+%.0fh" % s["final_time_h"], _pct(s["final_max_pct_change"]),
         f"{_f(last['baseline_max'], 2)} &rarr; {_f(last['intervention_max'], 2)} RU"),
    ]
    kpi_html = "".join(f'<div class="kpi"><div class="l">{escape(l)}</div><div class="v">{v}</div>'
                       f'<div class="s">{sub}</div></div>' for l, v, sub in kpis)
    limits = "".join(f"<li>{escape(x)}</li>" for x in BRIEF_LIMITS)
    thr = c["metric_definition"].get("threshold_ru", bp["threshold_ru"])
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>HydroSpectre decision brief {escape(c['id'][:8])}</title><style>{CSS}</style></head>
<body><main class="page">
<div class="eyebrow">HydroSpectre decision brief - Lake Erie western basin - SDG 6.3</div>
<h1>{escape(ivs)} vs baseline</h1>
<div class="meta">Comparison <code>{escape(c['id'])}</code> - generated {escape(doc['generated_at'][:19].replace('T', ' '))} UTC
 - model {escape(doc['model_version'])} - seed {br['seed']} (both runs)</div>

<h2>Modelled change (intervention minus baseline, same seed, weather and threshold {thr:g} RU)</h2>
<div class="kpis">{kpi_html}</div>

<div class="cols">
<section><h2>Mass proxy over time</h2>
<div class="legend"><span><i style="background:#b45309"></i>Baseline: {escape(br['scenario_name'])}</span>
<span><i style="background:#0e7490"></i>Intervention</span></div>
{_chart(aligned)}
<div class="meta">Mass proxy = sum of C x cell area over water cells, from the solver's stored metrics
 ({len(aligned)} frames).</div>
<h2>What changed in the inputs</h2><ul>{applied_rows or '<li>No source or zone change recorded.</li>'}</ul>
</section>
<section><h2>Scenario parameters</h2>
<table><thead><tr><th></th><th>Baseline</th><th>Intervention</th></tr></thead><tbody>{rows}</tbody></table>
</section></div>

<h2>Reproducibility</h2>
<table><tbody>
<tr><td class="k">Model version</td><td>{escape(doc['model_version'])}</td><td class="k">Seed</td><td>{br['seed']} / {ir['seed']}</td></tr>
<tr><td class="k">Baseline run</td><td><code>{escape(br['run_id'])}</code></td><td class="k">Input hash</td><td><code>{escape(br['input_hash'][:16])}</code></td></tr>
<tr><td class="k">Intervention run</td><td><code>{escape(ir['run_id'])}</code></td><td class="k">Input hash</td><td><code>{escape(ir['input_hash'][:16])}</code></td></tr>
<tr><td class="k">Grid</td><td>{doc['region']['grid'].get('nx')} x {doc['region']['grid'].get('ny')} cells, {doc['region']['grid'].get('water_cells')} water</td><td class="k">Mask sha256</td><td><code>{escape(str(doc['region']['mask_checksum_sha256'])[:16])}</code></td></tr>
</tbody></table>

<h2>Limits - read before using these numbers</h2><ul>{limits}</ul>
<div class="foot">{escape(c.get('note') or '')} Full manifest (JSON, with frame sha256 checksums) is available from the
 Intervention Studio export. Lake outline: {escape(doc['region']['mask_source']['title'])} ({escape(doc['region']['mask_source']['license'])}).</div>
</main></body></html>
"""
