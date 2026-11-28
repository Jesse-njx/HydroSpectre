#!/usr/bin/env python3
"""Turn the raw downloads (scripts/fetch_assets.py) into compact offline fixtures.

Outputs (all committed so the demo runs offline):
  fixtures/lake_erie_grid.npz         water mask on the model grid + coordinates
  fixtures/region_lake_erie.json      grid metadata, projection, checksum, outline
  fixtures/stations_glerl.json        GLERL western-basin stations + observations
  fixtures/ndbc_45005_events.json     buoy wind / water temperature on event dates
  fixtures/imagery/events.json        historical bloom events + MODIS chl-a grids
  fixtures/media/*.webp               photos and true-colour scenes (licensed)
  fixtures/media_manifest.json        attribution for every media file
  apps/web/public/geo/*.json          offline vector basemap (Natural Earth)
  apps/web/public/tiles/bm/z/x/y.jpg  offline Blue Marble raster tiles z0-4
  apps/web/public/img/erie_bm.webp    regional Blue Marble image (EPSG:3857 bbox)

Run: services/api/.venv/bin/python scripts/build_fixtures.py
"""
from __future__ import annotations

import csv
import gzip
import hashlib
import io
import json
import math
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from shapely.geometry import box, mapping, shape
from shapely import contains_xy

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "fixtures" / "raw"
FIX = ROOT / "fixtures"
WEB = ROOT / "apps" / "web" / "public"
PROV = {r["id"]: r for r in json.loads((FIX / "provenance.json").read_text())["records"]}

# ---- model grid ---------------------------------------------------------------
R_EARTH = 6371008.8
LON_MIN, LON_MAX = -83.55, -78.85
LAT_MIN, LAT_MAX = 41.35, 42.95
NX, NY = 192, 88
LAT0 = 0.5 * (LAT_MIN + LAT_MAX)
LON0 = 0.5 * (LON_MIN + LON_MAX)


def build_grid() -> dict:
    lakes = json.loads((RAW / "ne_10m_lakes.geojson").read_text())
    erie = next(f for f in lakes["features"] if f["properties"]["name"] == "Lake Erie")
    poly = shape(erie["geometry"])
    lon_edges = np.linspace(LON_MIN, LON_MAX, NX + 1)
    lat_edges = np.linspace(LAT_MIN, LAT_MAX, NY + 1)
    lon_c = 0.5 * (lon_edges[:-1] + lon_edges[1:])
    lat_c = 0.5 * (lat_edges[:-1] + lat_edges[1:])
    LON, LAT = np.meshgrid(lon_c, lat_c)  # row 0 = southernmost
    mask = contains_xy(poly, LON, LAT)
    # keep the largest 4-connected water component (no isolated puddles)
    lab = np.zeros(mask.shape, dtype=np.int32)
    sizes = {}
    cur = 0
    for j in range(NY):
        for i in range(NX):
            if mask[j, i] and not lab[j, i]:
                cur += 1
                q = deque([(j, i)])
                lab[j, i] = cur
                n = 0
                while q:
                    a, b = q.popleft()
                    n += 1
                    for da, db in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        y, x = a + da, b + db
                        if 0 <= y < NY and 0 <= x < NX and mask[y, x] and not lab[y, x]:
                            lab[y, x] = cur
                            q.append((y, x))
                sizes[cur] = n
    keep = max(sizes, key=sizes.get)
    removed = int(mask.sum() - sizes[keep])
    mask = (lab == keep).astype(np.uint8)
    dx = R_EARTH * math.cos(math.radians(LAT0)) * math.radians((LON_MAX - LON_MIN) / NX)
    dy = R_EARTH * math.radians((LAT_MAX - LAT_MIN) / NY)
    np.savez_compressed(FIX / "lake_erie_grid.npz", mask=mask, lon_centers=lon_c, lat_centers=lat_c)
    checksum = hashlib.sha256(mask.tobytes()).hexdigest()
    simple = poly.simplify(0.004, preserve_topology=True)
    meta = {
        "slug": "lake-erie",
        "name": "Lake Erie",
        "bounds": {"lon_min": LON_MIN, "lat_min": LAT_MIN, "lon_max": LON_MAX, "lat_max": LAT_MAX},
        "grid": {"nx": NX, "ny": NY, "dx_m": round(dx, 3), "dy_m": round(dy, 3),
                 "row_order": "south_to_north", "cell_centers": True,
                 "water_cells": int(mask.sum()), "removed_disconnected_cells": removed,
                 "cell_area_km2": round(dx * dy / 1e6, 4)},
        "projection": {
            "name": "local equirectangular approximation",
            "definition": f"x = R*cos(lat0)*(lon-lon0), y = R*(lat-lat0); R={R_EARTH} m, lat0={LAT0}, lon0={LON0}",
            "note": "Grid is regular in lon/lat; metric spacing from the local approximation (<0.5% scale error over the basin).",
        },
        "mask_source_id": "ne:ne_10m_lakes",
        "mask_checksum_sha256": checksum,
        "outline_geojson": mapping(simple),
    }
    (FIX / "region_lake_erie.json").write_text(json.dumps(meta, indent=1))
    print(f"grid {NX}x{NY}, dx={dx:.0f} m dy={dy:.0f} m, water cells={int(mask.sum())}, removed={removed}")
    return meta


# ---- vector basemap -----------------------------------------------------------
def clip_layer(name: str, bbox, tol: float, keep_props=(), filt=None) -> dict:
    src = json.loads((RAW / f"{name}.geojson").read_text())
    clip = box(*bbox)
    feats = []
    for f in src["features"]:
        if not f.get("geometry") or (filt and not filt(f["properties"])):
            continue
        g = shape(f["geometry"])
        if not g.intersects(clip):
            continue
        g = g.intersection(clip)
        if tol:
            g = g.simplify(tol, preserve_topology=True)
        if g.is_empty:
            continue
        props = {k: f["properties"].get(k) for k in keep_props}
        feats.append({"type": "Feature", "properties": props, "geometry": round_geom(mapping(g))})
    return {"type": "FeatureCollection", "features": feats}


def round_geom(g):
    def r(c):
        if isinstance(c, (list, tuple)) and c and isinstance(c[0], (int, float)):
            return [round(c[0], 4), round(c[1], 4)]
        return [r(x) for x in c]
    if g["type"] == "GeometryCollection":
        return {"type": g["type"], "geometries": [round_geom(x) for x in g["geometries"]]}
    return {"type": g["type"], "coordinates": r(g["coordinates"])}


def build_basemap() -> None:
    out = WEB / "geo"
    out.mkdir(parents=True, exist_ok=True)
    reg = (-92.5, 38.0, -71.5, 49.5)
    layers = {
        "land": clip_layer("ne_10m_land", reg, 0.003),
        "lakes": clip_layer("ne_10m_lakes", reg, 0.002, ("name",)),
        "states": clip_layer("ne_10m_admin_1_states_provinces_lines", reg, 0.003),
        "countries": clip_layer("ne_10m_admin_0_boundary_lines_land", reg, 0.003),
        "rivers": clip_layer("ne_10m_rivers_lake_centerlines", reg, 0.002, ("name",)),
    }
    places = json.loads((RAW / "ne_10m_populated_places_simple.geojson").read_text())
    pf = []
    for f in places["features"]:
        p = f["properties"]
        lon, lat = p["longitude"], p["latitude"]
        if reg[0] <= lon <= reg[2] and reg[1] <= lat <= reg[3] and (p["pop_max"] or 0) >= 40000:
            pf.append({"type": "Feature", "properties": {"name": p["name"], "pop_max": p["pop_max"],
                                                          "rank": p["scalerank"]},
                       "geometry": {"type": "Point", "coordinates": [round(lon, 4), round(lat, 4)]}})
    layers["places"] = {"type": "FeatureCollection", "features": pf}
    for k, v in layers.items():
        (out / f"{k}.json").write_text(json.dumps(v, separators=(",", ":")))
    world = clip_layer("ne_50m_land", (-180, -85, 180, 85), 0.05)
    (out / "world_land.json").write_text(json.dumps(world, separators=(",", ":")))
    sizes = {p.name: p.stat().st_size // 1024 for p in out.iterdir()}
    print("basemap KB:", sizes)


# ---- raster tiles -------------------------------------------------------------
def build_tiles() -> None:
    im = Image.open(RAW / "bm" / "world_3857_4096.jpg").convert("RGB")
    base = WEB / "tiles" / "bm"
    for z in range(0, 5):
        n = 2 ** z
        scaled = im.resize((256 * n, 256 * n), Image.LANCZOS)
        for x in range(n):
            for y in range(n):
                d = base / str(z) / str(x)
                d.mkdir(parents=True, exist_ok=True)
                scaled.crop((x * 256, y * 256, (x + 1) * 256, (y + 1) * 256)).save(d / f"{y}.jpg", quality=82)
    reg = Image.open(RAW / "bm" / "erie_region_3857.jpg").convert("RGB")
    (WEB / "img").mkdir(parents=True, exist_ok=True)
    reg.save(WEB / "img" / "erie_bm.webp", quality=80)
    # equirectangular-ish poster for the no-WebGL fallback on the opening screen
    im.resize((1600, 1600), Image.LANCZOS).save(WEB / "img" / "world_bm_poster.webp", quality=78)
    print("tiles written")


def merc_to_lonlat(x: float, y: float) -> tuple[float, float]:
    lon = x / 6378137.0 * 180 / math.pi
    lat = math.degrees(2 * math.atan(math.exp(y / 6378137.0)) - math.pi / 2)
    return lon, lat


# ---- stations & observations --------------------------------------------------
GLERL_METRICS = {
    "Temp_C": ("water_temperature", "degC"),
    "DO_mgL-1": ("dissolved_oxygen", "mg/L"),
    "Extracted_CHLa_ugL-1": ("chlorophyll_a", "ug/L"),
    "Particulate_Microcystin_ugL-1": ("particulate_microcystin", "ug/L"),
    "Turbidity_NTU": ("turbidity", "NTU"),
    "Secchi_Depth_m": ("secchi_depth", "m"),
    "SpCond_uScm-1": ("specific_conductance", "uS/cm"),
    "Extracted_PC_ugL-1": ("phycocyanin", "ug/L"),
}


def build_stations() -> None:
    rows = list(csv.DictReader(open(RAW / "glerl_weekly.csv", newline="", encoding="utf-8-sig")))
    coords = defaultdict(list)
    obs = []
    for r in rows:
        site = (r.get("Site") or "").strip()
        if not site.startswith("WE") or " " in site:
            continue
        try:
            date = datetime.strptime(r["Date"].strip(), "%m/%d/%Y").date()
        except ValueError:
            continue
        if r.get("Sample_Depth_category") != "S":
            continue  # surface samples only (bottom samples are kept out for clarity)
        try:
            coords[site].append((float(r["Lat_deg"]), float(r["Long_deg"])))
        except (TypeError, ValueError):
            pass
        for col, (metric, unit) in GLERL_METRICS.items():
            raw = (r.get(col) or "").strip()
            if raw == "":
                continue
            if raw.upper() == "BDL":
                obs.append({"station": site, "metric": metric, "value": None, "unit": unit,
                            "observed_at": f"{date}T12:00:00Z", "quality_flag": "below_detection_limit",
                            "date_only": True})
                continue
            if raw.upper() in ("NS", "NA", "ND"):
                continue
            try:
                v = float(raw)
            except ValueError:
                continue
            obs.append({"station": site, "metric": metric, "value": round(v, 4), "unit": unit,
                        "observed_at": f"{date}T12:00:00Z", "quality_flag": "provisional",
                        "date_only": True})
    stations = []
    for site, cs in sorted(coords.items()):
        lat = float(np.median([c[0] for c in cs]))
        lon = float(np.median([c[1] for c in cs]))
        stations.append({"external_id": site, "name": f"GLERL {site}", "lat": round(lat, 5), "lon": round(lon, 5),
                         "kind": "weekly_sampling_site", "source_id": "glerl:wle_weekly_current"})
    out = {"source_id": "glerl:wle_weekly_current", "note": "Surface samples only. Times are sampling dates; "
           "the dataset gives local arrival times which are not used. Values are provisional current-season data.",
           "stations": stations, "observations": [o for o in obs if o["station"] in coords]}
    (FIX / "stations_glerl.json").write_text(json.dumps(out, indent=0))
    print(f"stations={len(stations)} observations={len(out['observations'])}")


def build_buoy() -> dict:
    events = {}
    for y, dates in {2011: ["2011-10-09"], 2015: ["2015-07-28"], 2017: ["2017-09-26"], 2019: ["2019-07-30"]}.items():
        lines = gzip.open(RAW / f"45005h{y}.txt.gz", "rt").read().splitlines()
        for d in dates:
            yy, mm, dd = d.split("-")
            recs = []
            for ln in lines:
                p = ln.split()
                if ln.startswith("#") or len(p) < 15 or p[0] != yy or p[1] != mm or p[2] != dd:
                    continue
                wdir, wspd, wtmp = float(p[5]), float(p[6]), float(p[14])
                recs.append({"time": f"{d}T{p[3]}:{p[4]}:00Z",
                             "wind_dir_deg": None if wdir >= 999 else wdir,
                             "wind_speed_mps": None if wspd >= 99 else wspd,
                             "water_temp_c": None if wtmp >= 999 else wtmp})
            valid = [r for r in recs if r["wind_dir_deg"] is not None and r["wind_speed_mps"] is not None]
            if not valid:
                continue
            # vector mean of the direction the wind blows FROM (meteorological convention)
            u = np.mean([-r["wind_speed_mps"] * math.sin(math.radians(r["wind_dir_deg"])) for r in valid])
            v = np.mean([-r["wind_speed_mps"] * math.cos(math.radians(r["wind_dir_deg"])) for r in valid])
            spd = float(math.hypot(u, v))
            frm = float((math.degrees(math.atan2(-u, -v)) + 360) % 360)
            events[d] = {"records": recs, "daily_vector_mean": {"speed_mps": round(spd, 2),
                                                               "direction_from_deg": round(frm, 1),
                                                               "n": len(valid)},
                         "source_id": f"ndbc:45005:{y}"}
    (FIX / "ndbc_45005_events.json").write_text(json.dumps({"station": {"external_id": "45005", "name": "NDBC 45005 West Erie",
                                                                         "lat": 41.677, "lon": -82.398},
                                                             "events": events}, indent=0))
    print("buoy events:", {k: v["daily_vector_mean"] for k, v in events.items()})
    return events


# ---- imagery & media ----------------------------------------------------------
EVENT_TEXT = {
    "2011-10-09": ("Record 2011 bloom", "In autumn 2011 western and central Lake Erie hosted what was then the largest "
                   "cyanobacteria bloom on record; bright green filaments are visible along the south shore."),
    "2014-08-03": ("Toledo drinking-water advisory", "On 2-4 August 2014 a bloom over Toledo's water intake led to a "
                   "'do not drink' advisory for about 400,000 residents. Clouds cover much of the central basin in this scene."),
    "2015-07-28": ("2015 record-severity season", "The 2015 bloom was later rated the most severe on record by NOAA's "
                   "severity index; this late-July scene shows the bloom building in the western basin."),
    "2017-09-26": ("Late-season 2017 bloom", "A large, persistent bloom covered much of the western basin in "
                   "September 2017."),
    "2019-07-30": ("Early 2019 bloom", "Late-July 2019 scene with bloom development in Maumee Bay; partial cloud cover."),
}


def chl_grid(path: Path) -> dict:
    rows = list(csv.reader(open(path)))[2:]
    lats = sorted({float(r[1]) for r in rows}, reverse=True)
    lons = sorted({float(r[2]) for r in rows})
    li = {v: i for i, v in enumerate(lats)}
    lo = {v: i for i, v in enumerate(lons)}
    grid = [[None] * len(lons) for _ in lats]
    t = rows[0][0]
    vals = []
    for r in rows:
        if r[3] != "NaN":
            v = round(float(r[3]), 3)
            grid[li[float(r[1])]][lo[float(r[2])]] = v
            vals.append(v)
    return {"time": t, "lats": lats, "lons": lons, "values": grid, "unit": "mg m-3",
            "valid_cells": len(vals),
            "stats": {"min": min(vals), "max": max(vals), "median": float(np.median(vals))} if vals else None}


def build_imagery(buoy: dict) -> None:
    media_dir = FIX / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    events = []
    for d, (title, text) in EVENT_TEXT.items():
        tc = Image.open(RAW / "events" / f"truecolor_{d}.jpg").convert("RGB")
        tc.save(media_dir / f"truecolor_{d}.webp", quality=84)
        ev = {"date": d, "title": title, "summary": text,
              "truecolor": {"media_key": f"truecolor_{d}", "source_id": f"gibs:modis_aqua_truecolor:{d}",
                            "sensor": "MODIS (Aqua)", "product": "Corrected Reflectance (True Color)",
                            "resolution": "250 m native (served resampled to 1920x640 over the bbox)",
                            "bbox": {"lat_min": 41.35, "lon_min": -83.6, "lat_max": 42.95, "lon_max": -78.8},
                            "crs": "EPSG:4326"},
              "chl_daily": chl_grid(RAW / "events" / f"chl1day_{d}.csv") | {"source_id": f"erddap:erdMH1chla1day:{d}"},
              "chl_8day": chl_grid(RAW / "events" / f"chl8day_{d}.csv") | {"source_id": f"erddap:erdMH1chla8day:{d}"},
              "buoy_wind": buoy.get(d, {}).get("daily_vector_mean")}
        events.append(ev)
    (FIX / "imagery").mkdir(exist_ok=True)
    (FIX / "imagery" / "events.json").write_text(json.dumps({"events": events}, separators=(",", ":")))
    manifest = {}
    for rid, r in PROV.items():
        if rid.startswith("commons:"):
            key = rid.split(":", 1)[1]
            im = Image.open(ROOT / r["path"]).convert("RGB")
            im.thumbnail((1600, 1600))
            im.save(media_dir / f"{key}.webp", quality=80)
            manifest[key] = {"source_id": rid, "title": r["title"], "author": r["author"], "license": r["license"],
                             "license_url": r["license_url"], "landing_page": r["landing_page"],
                             "captured_at": r["captured_at"], "kind": "photo"}
    for d in EVENT_TEXT:
        manifest[f"truecolor_{d}"] = {"source_id": f"gibs:modis_aqua_truecolor:{d}", "title": f"MODIS Aqua true colour {d}",
                                      "author": "NASA GIBS / Worldview", "license": PROV[f"gibs:modis_aqua_truecolor:{d}"]["license"],
                                      "license_url": PROV[f"gibs:modis_aqua_truecolor:{d}"]["license_url"],
                                      "landing_page": "https://worldview.earthdata.nasa.gov/", "captured_at": d,
                                      "kind": "satellite"}
    (FIX / "media_manifest.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False))
    print(f"events={len(events)} media={len(manifest)}")


if __name__ == "__main__":
    build_grid()
    build_basemap()
    build_tiles()
    build_stations()
    b = build_buoy()
    build_imagery(b)
    print("done at", datetime.now(timezone.utc).isoformat())
