"""Live wind for the western basin of Lake Erie, fetched server-side from Open-Meteo (keyless).

What the value is: Open-Meteo's "current" block, i.e. the numerical-weather-model value for the current
15-minute interval at the grid point nearest the requested location. It is a model analysis, not a station
or buoy measurement, and the API response and the UI say so.

Rules: fetched only on the server, short timeout, cached, and never invented. When the provider is
unreachable or returns something implausible, the result says "unavailable" with a reason and the UI keeps
the manual value.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from ..config import get_settings

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
# Centre of the western basin (between the Maumee mouth and the Bass Islands)
POINT = {"lat": 41.70, "lon": -83.00, "name": "Western basin, Lake Erie (41.70 N, 83.00 W)"}
CACHE_TTL_S = 600.0  # a good reading is reused for 10 minutes
FAILURE_TTL_S = 60.0  # a failure is remembered for 1 minute so the provider is not hammered
TIMEOUT_S = 4.0

SOURCE = {
    "name": "Open-Meteo forecast API (current conditions)",
    "url": "https://open-meteo.com/",
    "license": "CC BY 4.0",
    "attribution": "Weather data by Open-Meteo.com",
}
KIND = "model_analysis"
KIND_LABEL = ("External live data: numerical weather model value for the current 15-minute interval "
              "(Open-Meteo), not a station or buoy measurement.")

_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "value": None}
_transport: httpx.BaseTransport | None = None  # tests inject httpx.MockTransport here


def set_transport(t: httpx.BaseTransport | None) -> None:
    global _transport
    _transport = t
    clear_cache()


def clear_cache() -> None:
    with _lock:
        _cache["at"], _cache["value"] = 0.0, None


def _unavailable(reason: str, detail: str) -> dict:
    return {"available": False, "reason": reason, "detail": detail, "source": SOURCE, "kind": KIND,
            "location": POINT, "fetched_at": datetime.now(timezone.utc).isoformat()}


def _fetch() -> dict:
    params = {"latitude": POINT["lat"], "longitude": POINT["lon"], "current": "wind_speed_10m,wind_direction_10m",
              "wind_speed_unit": "ms", "timezone": "GMT"}
    try:
        with httpx.Client(timeout=TIMEOUT_S, transport=_transport, follow_redirects=False) as c:
            r = c.get(OPEN_METEO_URL, params=params, headers={"Accept": "application/json",
                                                               "User-Agent": "HydroSpectre-demo/2.0"})
    except httpx.TimeoutException:
        return _unavailable("timeout", f"Open-Meteo did not answer within {TIMEOUT_S:.0f} s.")
    except httpx.HTTPError as e:
        return _unavailable("network_error", f"Open-Meteo is not reachable ({type(e).__name__}).")
    if r.status_code != 200:
        return _unavailable("provider_error", f"Open-Meteo returned HTTP {r.status_code}.")
    try:
        body = r.json()
        cur = body["current"]
        units = body.get("current_units", {})
        speed = float(cur["wind_speed_10m"])
        direction = float(cur["wind_direction_10m"])
        valid = datetime.fromisoformat(str(cur["time"])).replace(tzinfo=timezone.utc)
        interval = int(cur.get("interval", 900))
    except (KeyError, TypeError, ValueError):
        return _unavailable("bad_response", "Open-Meteo returned a response without current wind values.")
    if units.get("wind_speed_10m") not in (None, "m/s"):
        return _unavailable("bad_response", f"Unexpected wind speed unit {units.get('wind_speed_10m')!r}.")
    if not (0.0 <= speed <= 60.0) or not (0.0 <= direction <= 360.0):
        return _unavailable("implausible_value", "Open-Meteo returned an out-of-range wind value; not used.")
    now = datetime.now(timezone.utc)
    return {
        "available": True,
        "speed_mps": round(speed, 1),
        "direction_deg": round(direction) % 360,
        "direction_convention": "meteorological: direction the wind blows FROM, degrees clockwise from north",
        "height_m": 10,
        "observed_at": valid.isoformat(),
        "interval_s": interval,
        "fetched_at": now.isoformat(),
        "grid_point": {"lat": body.get("latitude"), "lon": body.get("longitude")},
        "location": POINT,
        "source": SOURCE,
        "kind": KIND,
        "kind_label": KIND_LABEL,
    }


def current_wind(force_refresh: bool = False) -> dict:
    """Cached live wind. Returns {"available": False, ...} instead of ever making a value up."""
    if not get_settings().weather_live:
        return _unavailable("disabled", "Live weather is turned off on this server (WEATHER_LIVE=false).")
    now = time.monotonic()
    with _lock:
        v, at = _cache["value"], _cache["at"]
        ttl = CACHE_TTL_S if (v and v["available"]) else FAILURE_TTL_S
        if v is not None and not force_refresh and now - at < ttl:
            return {**v, "cached": True, "cache_age_s": round(now - at)}
    fresh = _fetch()
    with _lock:
        if fresh["available"] or not (_cache["value"] and _cache["value"]["available"]
                                      and now - _cache["at"] < CACHE_TTL_S):
            _cache["value"], _cache["at"] = fresh, time.monotonic()
        else:  # keep the still-valid good reading rather than replacing it with a failure
            v = _cache["value"]
            return {**v, "cached": True, "cache_age_s": round(now - _cache["at"]),
                    "refresh_failed": fresh["detail"]}
    return {**fresh, "cached": False, "cache_age_s": 0}
