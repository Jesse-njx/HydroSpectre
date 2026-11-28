#!/usr/bin/env python3
"""Download every external asset HydroSpectre uses, recording provenance.

Run once with network access:  services/api/.venv/bin/python scripts/fetch_assets.py
Raw downloads go to fixtures/raw/ (gitignored). A provenance manifest with URL,
licence, retrieval time and SHA-256 for every file is written to
fixtures/provenance.json (committed). scripts/build_fixtures.py then turns the
raw files into the compact offline fixtures the app actually loads.

Nothing here is fabricated: if a download fails the script stops with an error,
and the app shows "unavailable" for anything that is missing.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import html
import json
import re
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "fixtures" / "raw"
PROVENANCE = ROOT / "fixtures" / "provenance.json"
UA = {"User-Agent": "HydroSpectre-hackathon-asset-fetch/0.1 (educational demo; no contact)"}

ERIE_BBOX = (41.35, -83.6, 42.95, -78.8)  # lat_min, lon_min, lat_max, lon_max
EVENT_DATES = ["2011-10-09", "2014-08-03", "2015-07-28", "2017-09-26", "2019-07-30"]

NE_LAYERS = [
    "ne_10m_lakes",
    "ne_10m_land",
    "ne_10m_admin_1_states_provinces_lines",
    "ne_10m_admin_0_boundary_lines_land",
    "ne_10m_rivers_lake_centerlines",
    "ne_10m_populated_places_simple",
    "ne_50m_land",
    "ne_50m_lakes",
]

COMMONS_TITLES = {
    "bloom_shore_kelleys": "File:Algal Bloom - Kelly's Island, Lake Erie (6267288990).jpg",
    "glerl_sampling_2014": "File:Lake Erie HABs Aug 2014 (14721810270).jpg",
    "glerl_beaker_2017": "File:Lake Erie HABs Sept 2017 (37186276541).jpg",
    "glerl_lab_2015": "File:Lake Erie HABs sample Aug 2015 (23653989466).jpg",
    "glerl_lrauv_2021": "File:LRAUV 3G ESP Research 2021.jpg",
    "glerl_buoy_2015": "File:Lake Erie HABs July 2015 (23312128889).jpg",
    "erie_shoreline": "File:Lake Erie Shoreline (3371480628).jpg",
    "gwfo_buoy": "File:GWFO solar powered instrumented buoy on Lake Erie.jpg",
    "farm_paulding_oh": "File:Drought, Goyings farm, Paulding County, Ohio, Tuesday, July 17, 2012.jpg",
    "constructed_wetland": "File:Constructed wetland (5546614511).jpg",
    "wastewater_plant": "File:Daugavgrīva wastewater treatment plant, 2022.jpg",
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    h.update(path.read_bytes())
    return h.hexdigest()


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def get(client: httpx.Client, url: str, dest: Path, params: dict | None = None) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        r = client.get(url, params=params, follow_redirects=True, timeout=180)
        if r.status_code == 200:
            dest.write_bytes(r.content)
            return str(r.url)
        time.sleep(3 * (attempt + 1))
    raise SystemExit(f"download failed ({r.status_code}): {url}")


def strip_html(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def main() -> None:
    records: list[dict] = []
    lat0, lon0, lat1, lon1 = ERIE_BBOX
    with httpx.Client(headers=UA) as c:
        for layer in NE_LAYERS:
            dest = RAW / f"{layer}.geojson"
            url = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/{layer}.geojson"
            if not dest.exists():
                get(c, url, dest)
            records.append({"id": f"ne:{layer}", "path": str(dest.relative_to(ROOT)), "url": url,
                            "publisher": "Natural Earth (via nvkelso/natural-earth-vector)",
                            "license": "Public domain (Natural Earth terms of use)",
                            "license_url": "https://www.naturalearthdata.com/about/terms-of-use/",
                            "retrieved_at": now(), "sha256": sha256(dest)})

        for d in EVENT_DATES:
            tc = RAW / "events" / f"truecolor_{d}.jpg"
            url = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
                   "&LAYERS=MODIS_Aqua_CorrectedReflectance_TrueColor&STYLES=&CRS=EPSG:4326"
                   f"&BBOX={lat0},{lon0},{lat1},{lon1}&WIDTH=1920&HEIGHT=640&FORMAT=image/jpeg&TIME={d}")
            if not tc.exists():
                get(c, url, tc)
            records.append({"id": f"gibs:modis_aqua_truecolor:{d}", "path": str(tc.relative_to(ROOT)), "url": url,
                            "publisher": "NASA GIBS / Worldview (MODIS Aqua Corrected Reflectance, True Color)",
                            "license": "NASA open data policy - no restrictions on use; attribution requested",
                            "license_url": "https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance",
                            "captured_at": d, "retrieved_at": now(), "sha256": sha256(tc)})
            for prod in ("erdMH1chla1day", "erdMH1chla8day"):
                kind = "1day" if prod.endswith("1day") else "8day"
                dest = RAW / "events" / f"chl{kind}_{d}.csv"
                t = f"{d}T12:00:00Z" if kind == "1day" else f"{d}T00:00:00Z"
                url = (f"https://coastwatch.pfeg.noaa.gov/erddap/griddap/{prod}.csv?chlorophyll"
                       f"%5B({t})%5D%5B({lat1}):({lat0})%5D%5B({lon0}):({lon1})%5D")
                if not dest.exists():
                    get(c, url, dest)
                records.append({"id": f"erddap:{prod}:{d}", "path": str(dest.relative_to(ROOT)), "url": url,
                                "publisher": "NOAA CoastWatch West Coast Node ERDDAP; NASA OBPG MODIS Aqua L3 SMI chlorophyll-a (R2014/Aug-2015 version)",
                                "license": "NASA data policy: free use and redistribution; not intended for legal use",
                                "license_url": "https://science.nasa.gov/earth-science/earth-science-data/data-information-policy/",
                                "captured_at": d, "retrieved_at": now(), "sha256": sha256(dest)})

        # Blue Marble Next Generation, reprojected to Web Mercator by GIBS
        bm_world = RAW / "bm" / "world_3857_4096.jpg"
        url = ("https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1"
               "&LAYERS=BlueMarble_NextGeneration&STYLES=&SRS=EPSG:3857"
               "&BBOX=-20037508.34,-20037508.34,20037508.34,20037508.34&WIDTH=4096&HEIGHT=4096&FORMAT=image/jpeg")
        if not bm_world.exists():
            get(c, url, bm_world)
        records.append({"id": "gibs:bluemarble_ng:world", "path": str(bm_world.relative_to(ROOT)), "url": url,
                        "publisher": "NASA Earth Observatory Blue Marble Next Generation via NASA GIBS",
                        "license": "NASA imagery - public domain; attribution requested",
                        "license_url": "https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance",
                        "captured_at": "2004 (monthly composite)", "retrieved_at": now(), "sha256": sha256(bm_world)})
        # Regional crop around Lake Erie (EPSG:3857 metres)
        bbox_3857 = "-9573000,4930000,-8590000,5350000"
        bm_reg = RAW / "bm" / "erie_region_3857.jpg"
        url = ("https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1"
               f"&LAYERS=BlueMarble_NextGeneration&STYLES=&SRS=EPSG:3857&BBOX={bbox_3857}&WIDTH=4096&HEIGHT=1750&FORMAT=image/jpeg")
        if not bm_reg.exists():
            get(c, url, bm_reg)
        records.append({"id": "gibs:bluemarble_ng:erie", "path": str(bm_reg.relative_to(ROOT)), "url": url,
                        "publisher": "NASA Earth Observatory Blue Marble Next Generation via NASA GIBS",
                        "license": "NASA imagery - public domain; attribution requested",
                        "license_url": "https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance",
                        "captured_at": "2004 (monthly composite)", "bbox_epsg3857": bbox_3857,
                        "retrieved_at": now(), "sha256": sha256(bm_reg)})

        # NOAA GLERL western Lake Erie weekly HAB monitoring (current season datashare)
        dest = RAW / "glerl_weekly.csv"
        url = 'https://apps.glerl.noaa.gov/proxy/proxy-husky.php?dir="habs-and-hypoxia-current"&file="Current_WLE_Weekly_Datashare_CSV.csv"'
        get(c, url, dest)
        records.append({"id": "glerl:wle_weekly_current", "path": str(dest.relative_to(ROOT)), "url": url,
                        "landing_page": "https://www.glerl.noaa.gov/res/HABs_and_Hypoxia/wle-weekly-current/",
                        "publisher": "NOAA Great Lakes Environmental Research Laboratory (GLERL) & CIGLR",
                        "license": "U.S. Government work (NOAA) - public domain; current-season data are provisional",
                        "license_url": "https://www.noaa.gov/disclaimer",
                        "retrieved_at": now(), "sha256": sha256(dest)})

        # NDBC buoy 45005 (West Erie) historical standard meteorology
        for y in (2011, 2015, 2017, 2019):
            dest = RAW / f"45005h{y}.txt.gz"
            url = f"https://www.ndbc.noaa.gov/data/historical/stdmet/45005h{y}.txt.gz"
            if not dest.exists():
                get(c, url, dest)
            records.append({"id": f"ndbc:45005:{y}", "path": str(dest.relative_to(ROOT)), "url": url,
                            "publisher": "NOAA National Data Buoy Center, station 45005 (West Erie)",
                            "license": "U.S. Government work (NOAA) - public domain",
                            "license_url": "https://www.ndbc.noaa.gov/disclaimer.shtml",
                            "retrieved_at": now(), "sha256": sha256(dest)})

        # Wikimedia Commons photos (licence read from the file's own metadata)
        params = {"action": "query", "format": "json", "prop": "imageinfo",
                  "iiprop": "url|extmetadata|size", "iiurlwidth": "1600",
                  "titles": "|".join(COMMONS_TITLES.values())}
        meta = c.get("https://commons.wikimedia.org/w/api.php", params=params, timeout=60).json()
        by_title = {p["title"]: p for p in meta["query"]["pages"].values()}
        norm = {n["from"]: n["to"] for n in meta["query"].get("normalized", [])}
        for key, title in COMMONS_TITLES.items():
            p = by_title.get(norm.get(title, title))
            if not p or "imageinfo" not in p:
                raise SystemExit(f"commons file missing: {title}")
            ii = p["imageinfo"][0]
            em = ii.get("extmetadata", {})
            lic = em.get("LicenseShortName", {}).get("value", "")
            if not re.search(r"public domain|cc0|cc by|no restrictions", lic, re.I):
                raise SystemExit(f"unexpected licence {lic!r} for {title}")
            dest = RAW / "commons" / f"{key}.jpg"
            src = ii.get("thumburl") or ii["url"]
            time.sleep(1.5)
            get(c, src, dest)
            records.append({"id": f"commons:{key}", "path": str(dest.relative_to(ROOT)), "url": src,
                            "landing_page": ii.get("descriptionurl"), "title": title,
                            "publisher": "Wikimedia Commons",
                            "author": strip_html(em.get("Artist", {}).get("value", ""))[:200],
                            "credit": strip_html(em.get("Credit", {}).get("value", ""))[:200],
                            "license": lic, "license_url": em.get("LicenseUrl", {}).get("value", ""),
                            "captured_at": strip_html(em.get("DateTimeOriginal", {}).get("value", ""))[:40],
                            "retrieved_at": now(), "sha256": sha256(dest)})

    PROVENANCE.write_text(json.dumps({"generated_at": now(), "records": records}, indent=1, ensure_ascii=False))
    print(f"wrote {len(records)} provenance records -> {PROVENANCE.relative_to(ROOT)}")


if __name__ == "__main__":
    sys.exit(main())
