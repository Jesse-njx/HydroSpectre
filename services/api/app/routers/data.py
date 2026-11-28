"""Read-only public data: regions, stations, observations, imagery, media, data sources."""
from __future__ import annotations

import base64
import json
from datetime import datetime

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..errors import ProblemError
from ..models import DataSource, ImageryAsset, Intervention, MediaAsset, Observation, Region, Station
from ..schemas.scenario import DataSourceCreate
from ..security.auth import Principal, audit, current_principal, writer
from ..services.region import REGIONAL_VIEWS, SOURCE_PRESETS, WETLAND_ZONES, load_region_grid
from ..services.simulation import COMBINATION_RULE, INTERVENTION_CATALOG

router = APIRouter(prefix="/api/v1", tags=["data"])


def source_ref(ds: DataSource | None) -> dict | None:
    if ds is None:
        return None
    return {"id": ds.id, "external_id": ds.external_id, "title": ds.title, "publisher": ds.publisher, "url": ds.url,
            "license": ds.license, "license_url": ds.license_url,
            "retrieved_at": ds.retrieved_at.isoformat() if ds.retrieved_at else None, "checksum": ds.checksum}


@router.get("/regions")
def list_regions(db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    items = [{"id": r.id, "slug": r.slug, "name": r.name, "bounds": r.bounds, "grid": r.grid,
              "projection": r.projection, "source_id": r.source_id, "data_mode": "cached_snapshot"}
             for r in db.scalars(select(Region).order_by(Region.slug))]
    return {"items": items, "next_cursor": None}


def _region(db: Session, region_id: str) -> Region:
    r = db.get(Region, region_id) or db.scalar(select(Region).where(Region.slug == region_id))
    if r is None:
        raise ProblemError(404, "not_found", "Region not found.")
    return r


@router.get("/regions/{region_id}")
def get_region(region_id: str, db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    r = _region(db, region_id)
    g = load_region_grid()
    return {"id": r.id, "slug": r.slug, "name": r.name, "bounds": r.bounds, "grid": r.grid, "projection": r.projection,
            "water_geometry": r.water_geometry, "source": source_ref(db.get(DataSource, r.source_id)),
            "mask": {"encoding": "base64 uint8, row-major, row 0 = south", "nx": g.nx, "ny": g.ny,
                     "data": base64.b64encode(g.mask.tobytes()).decode()},
            "presets": {"sources": SOURCE_PRESETS, "wetland_zones": WETLAND_ZONES, "views": REGIONAL_VIEWS},
            "data_mode": "cached_snapshot"}


@router.get("/regions/{region_id}/stations")
def region_stations(region_id: str, db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    r = _region(db, region_id)
    out = []
    for s in db.scalars(select(Station).where(Station.region_id == r.id).order_by(Station.external_id)):
        metrics = sorted(set(db.scalars(select(Observation.metric).where(Observation.station_id == s.id))))
        last = db.scalar(select(Observation.observed_at).where(Observation.station_id == s.id)
                         .order_by(Observation.observed_at.desc()))
        out.append({"id": s.id, "external_id": s.external_id, "name": s.name, "kind": s.kind, "lat": s.lat,
                    "lon": s.lon, "source": source_ref(db.get(DataSource, s.source_id)), "metrics": metrics,
                    "last_observed_at": last.isoformat() if last else None, "media_key": s.media_key,
                    "data_mode": "cached_snapshot"})
    return {"items": out, "next_cursor": None}


def _parse_dt(v: str | None, name: str) -> datetime | None:
    if not v:
        return None
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        raise ProblemError(422, "validation_error", f"'{name}' must be an ISO 8601 timestamp.") from None
    if d.tzinfo is None:
        raise ProblemError(422, "validation_error", f"'{name}' must include a UTC offset.")
    return d


@router.get("/observations")
def observations(region_id: str = Query(max_length=64), station_id: str | None = Query(None, max_length=64),
                 metric: str | None = Query(None, max_length=64), from_: str | None = Query(None, alias="from"),
                 to: str | None = Query(None), limit: int = Query(25, ge=1, le=100),
                 cursor: str | None = Query(None, max_length=200), db: Session = Depends(get_db),
                 _: Principal = Depends(current_principal)):
    r = _region(db, region_id)
    q = select(Observation, Station).join(Station, Station.id == Observation.station_id).where(Station.region_id == r.id)
    if station_id:
        q = q.where(Station.id == station_id)
    if metric:
        q = q.where(Observation.metric == metric)
    f, t = _parse_dt(from_, "from"), _parse_dt(to, "to")
    if f:
        q = q.where(Observation.observed_at >= f)
    if t:
        q = q.where(Observation.observed_at <= t)
    if cursor:
        try:
            ts, oid = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
            cts = datetime.fromisoformat(ts)
        except Exception:  # noqa: BLE001
            raise ProblemError(400, "bad_cursor", "Invalid cursor.") from None
        q = q.where((Observation.observed_at > cts) | ((Observation.observed_at == cts) & (Observation.id > oid)))
    q = q.order_by(Observation.observed_at, Observation.id).limit(limit + 1)
    rows = db.execute(q).all()
    items = [{"id": o.id, "station_id": s.id, "station": s.external_id, "metric": o.metric, "value": o.value,
              "unit": o.unit, "observed_at": o.observed_at.isoformat(), "quality_flag": o.quality_flag,
              "source_id": o.source_id, "is_sample": o.is_sample, "data_mode": "cached_snapshot",
              "kind": "measured"} for o, s in rows[:limit]]
    nxt = None
    if len(rows) > limit:
        last = rows[limit - 1][0]
        nxt = base64.urlsafe_b64encode(json.dumps([last.observed_at.isoformat(), last.id]).encode()).decode()
    return {"items": items, "next_cursor": nxt}


@router.get("/imagery")
def imagery(region_id: str = Query(max_length=64), date: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
            db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    r = _region(db, region_id)
    q = select(ImageryAsset).where(ImageryAsset.region_id == r.id).order_by(ImageryAsset.captured_at, ImageryAsset.product)
    events = json.loads((get_settings().fixtures_dir / "imagery" / "events.json").read_text())["events"]
    by_date = {e["date"]: e for e in events}
    items = []
    for a in db.scalars(q):
        d = a.metadata_json.get("date")
        if date and d != date:
            continue
        item = {"id": a.id, "product": a.product, "captured_at": a.captured_at.isoformat(), "date": d,
                "metadata": a.metadata_json, "source": source_ref(db.get(DataSource, a.source_id)),
                "data_mode": "cached_snapshot"}
        if a.product == "modis_aqua_truecolor":
            item["url"] = f"/api/v1/imagery/{a.id}/file"
        else:
            kind = "chl_daily" if "daily" in a.product else "chl_8day"
            item["grid"] = by_date[d][kind]
            item["limitations"] = ("OC3 band-ratio chlorophyll performs poorly in turbid, sediment-rich water such as "
                                   "the western basin and can be biased by cyanobacteria scums; 4.6 km pixels; "
                                   "cloud/land pixels are missing (null).")
        items.append(item)
    return {"items": items, "next_cursor": None}


@router.get("/imagery/{asset_id}/file")
def imagery_file(asset_id: str, db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    a = db.get(ImageryAsset, asset_id)
    if a is None or a.product != "modis_aqua_truecolor":
        raise ProblemError(404, "not_found", "Imagery not found.")
    return _fixture_file(a.asset_path)


@router.get("/media")
def media_list(db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    return {"items": [{"key": m.key, "kind": m.kind, "url": f"/api/v1/media/{m.key}", "attribution": m.metadata_json}
                      for m in db.scalars(select(MediaAsset).order_by(MediaAsset.key))], "next_cursor": None}


@router.get("/media/{key}")
def media_file(key: str, db: Session = Depends(get_db)):
    # Public, licensed media (no session needed so <img> tags work on the landing page).
    m = db.scalar(select(MediaAsset).where(MediaAsset.key == key))
    if m is None:
        raise ProblemError(404, "not_found", "Media not found.")
    return _fixture_file(m.asset_path)


def _fixture_file(rel: str) -> FileResponse:
    base = get_settings().fixtures_dir.resolve()
    path = (base / rel).resolve()
    if base not in path.parents or not path.is_file():  # stored paths are server-generated; double check anyway
        raise ProblemError(404, "not_found", "File not found.")
    return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/data-sources")
def data_sources(db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    return {"items": [source_ref(d) | {"kind": d.kind, "metadata": d.metadata_json}
                      for d in db.scalars(select(DataSource).order_by(DataSource.external_id))], "next_cursor": None}


@router.post("/data-sources", status_code=201)
def create_data_source(body: DataSourceCreate, request: Request, db: Session = Depends(get_db),
                       p: Principal = Depends(writer("admin"))):
    """Admin-only metadata registration. The server never fetches the URL (no SSRF surface)."""
    if db.scalar(select(DataSource).where(DataSource.external_id == body.external_id)):
        raise ProblemError(409, "duplicate", "A data source with that external_id exists.")
    ds = DataSource(external_id=body.external_id, title=body.title, url=body.url, license=body.license,
                    kind=body.kind, metadata_json={"registered_by": p.user.id})
    db.add(ds)
    db.flush()
    audit(db, request, p, "data_source.create", "data_source", ds.id)
    db.commit()
    return source_ref(ds)


@router.get("/interventions")
def interventions(db: Session = Depends(get_db), _: Principal = Depends(current_principal)):
    rows = {i.kind: i for i in db.scalars(select(Intervention))}
    return {"items": [c | {"id": rows[c["kind"]].id if c["kind"] in rows else None,
                           "media_url": f"/api/v1/media/{c['media_key']}" if c["media_key"] else None}
                      for c in INTERVENTION_CATALOG],
            "combination_rule": COMBINATION_RULE, "next_cursor": None}
