# Data and media assets

Everything below was downloaded by `scripts/fetch_assets.py`. The raw files (gitignored, in `fixtures/raw/`) are recorded with URL, publisher, licence, retrieval time and sha256 in `fixtures/provenance.json`, and `scripts/build_fixtures.py` turns them into the committed fixtures. Apart from the one live source in the next paragraph, nothing is fetched at runtime: the demo works offline and all observation data are **cached snapshots**.

**Live (runtime) source, v2:** the current 10 m wind for the western basin (41.70 N, 83.00 W) from the [Open-Meteo forecast API](https://open-meteo.com/) (`current=wind_speed_10m,wind_direction_10m`, no API key, CC BY 4.0, "Weather data by Open-Meteo.com"). It is fetched only by the API server (`app/services/weather.py`), with a 4 s timeout, cached 10 minutes (failures 1 minute), range-checked, and returned with its valid time, grid point and source. Open-Meteo's "current" values come from numerical weather models for the current 15-minute interval, so the UI labels them "Live external (model)", not "Measured". When the call fails the API returns `available: false` with a reason and no number. `WEATHER_LIVE=false` turns it off.

## How each source is used

| Source | Publisher / licence | Used for | Processed into | Honesty notes |
|---|---|---|---|---|
| Natural Earth 10m lakes, land, rivers, boundaries, populated places; 50m land and lakes | Natural Earth, public domain | Lake Erie outline, model water mask, offline vector basemap, place labels | `fixtures/lake_erie_grid.npz`, `fixtures/region_lake_erie.json` (mask checksum), `apps/web/public/geo/*.json` | The 10 m outline is generalised; small islands and harbours are approximate at the 2 km grid |
| NASA GIBS MODIS Aqua Corrected Reflectance (True Color), 5 bloom dates | NASA open data policy (no restrictions; attribution requested) | Satellite Intel "true colour" side | `fixtures/imagery/truecolor_*.webp` | Visual reference only; no RGB thresholds are used anywhere |
| NASA OBPG MODIS Aqua L3 chlorophyll-a (OC3), daily + 8-day, via NOAA CoastWatch ERDDAP `erdMH1chla1day` / `erdMH1chla8day` | NASA data policy (free use and redistribution) | Satellite Intel chlorophyll grid; optional model initial condition (chl/10, labelled) | `fixtures/imagery/events.json` | OC3 is known to be biased in turbid Lake Erie water; cloud and land are shown as empty, never filled |
| NASA Blue Marble Next Generation via GIBS (EPSG:3857), world + Erie regional crop | NASA imagery, public domain (attribution requested) | Landing globe tiles (z0-4), regional satellite layer | `apps/web/public/tiles/bm/`, `apps/web/public/img/erie_bm.webp`, `world_bm_poster.webp` | Monthly composite, not a specific date |
| NOAA GLERL western Lake Erie weekly HAB monitoring (current season CSV via the GLERL data proxy) | U.S. Government work (NOAA), public domain | Field Ops stations, observation timelines, station panels | `fixtures/stations_glerl.json` (8 stations, 1,398 observations) | Provisional data, flagged `provisional`; below-detection values stored as `null` with flag `below_detection_limit`; pH is not in the datashare, so it is shown as unavailable |
| NOAA NDBC buoy 45005 (West Erie) standard meteorological history 2011, 2015, 2017, 2019 | U.S. Government work (NOAA), public domain | Buoy station: wind, air and water temperature on bloom dates | `fixtures/ndbc_45005_events.json` | Seasonal buoy; values shown only for dates with records |

## Photos (Wikimedia Commons; licences checked against the Commons extmetadata API at download time)

| Key | Author | Licence | Source page | Where it appears |
|---|---|---|---|---|
| `bloom_shore_kelleys` | NOAA Great Lakes Environmental Research Laboratory | Public domain | https://commons.wikimedia.org/wiki/File:Algal_Bloom_-_Kelly%27s_Island,_Lake_Erie_(6267288990).jpg | Field Ops / station WE12 |
| `glerl_sampling_2014` | NOAA Great Lakes Environmental Research Laboratory | Public domain | https://commons.wikimedia.org/wiki/File:Lake_Erie_HABs_Aug_2014_(14721810270).jpg | Field Ops / station WE2 |
| `glerl_beaker_2017` | NOAA Great Lakes Environmental Research Laboratory | Public domain | https://commons.wikimedia.org/wiki/File:Lake_Erie_HABs_Sept_2017_(37186276541).jpg | Field Ops / station WE8 |
| `glerl_lab_2015` | NOAA Great Lakes Environmental Research Laboratory | Public domain | https://commons.wikimedia.org/wiki/File:Lake_Erie_HABs_sample_Aug_2015_(23653989466).jpg | Field Ops / station WE6 |
| `glerl_lrauv_2021` | NOAA | Public domain | https://commons.wikimedia.org/wiki/File:LRAUV_3G_ESP_Research_2021.jpg | Field Ops / station WE9 |
| `glerl_buoy_2015` | NOAA Great Lakes Environmental Research Laboratory | Public domain | https://commons.wikimedia.org/wiki/File:Lake_Erie_HABs_July_2015_(23312128889).jpg | Field Ops / station WE4 |
| `erie_shoreline` | Andrea_44 from Leamington, Ontario , Canada | CC BY 2.0 | https://commons.wikimedia.org/wiki/File:Lake_Erie_Shoreline_(3371480628).jpg | Field Ops / station WE16 |
| `gwfo_buoy` | Km4water | CC BY 4.0 | https://commons.wikimedia.org/wiki/File:GWFO_solar_powered_instrumented_buoy_on_Lake_Erie.jpg | Field Ops / buoy 45005 and station WE13 |
| `farm_paulding_oh` | U.S. Department of Agriculture | CC BY 2.0 | https://commons.wikimedia.org/wiki/File:Drought,_Goyings_farm,_Paulding_County,_Ohio,_Tuesday,_July_17,_2012.jpg | Intervention: agricultural runoff |
| `constructed_wetland` | SuSanA Secretariat | CC BY 2.0 | https://commons.wikimedia.org/wiki/File:Constructed_wetland_(5546614511).jpg | Intervention: wetland buffer |
| `wastewater_plant` | Photographer: Mosbatho | CC BY 4.0 | https://commons.wikimedia.org/wiki/File:Daugavgr%C4%ABva_wastewater_treatment_plant,_2022.jpg | Intervention: wastewater upgrade |

Station photos are **representative** of the western-basin monitoring programme and are not necessarily taken at that exact station; the UI says so. CC BY photos are credited in the UI next to the image, with author, licence link and source link. The photos were resized and re-encoded to WebP (`fixtures/media/`); no other changes were made.

## Raw download log (from `fixtures/provenance.json`)

| ID | Licence | Retrieved (UTC) | sha256 (first 12) |
|---|---|---|---|
| `ne:ne_10m_lakes` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `2d036f53dede` |
| `ne:ne_10m_land` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `1ac90796408b` |
| `ne:ne_10m_admin_1_states_provinces_lines` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `1a1f30ccaaf4` |
| `ne:ne_10m_admin_0_boundary_lines_land` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `74d9c16229c0` |
| `ne:ne_10m_rivers_lake_centerlines` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `bb854a900ecb` |
| `ne:ne_10m_populated_places_simple` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `fd3fa867a320` |
| `ne:ne_50m_land` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `e874b27a51d1` |
| `ne:ne_50m_lakes` | Public domain (Natural Earth terms of use) | 2026-11-28T06:26:39 | `d350b75978b2` |
| `gibs:modis_aqua_truecolor:2011-10-09` | NASA open data policy - no restrictions on use; attribution  | 2026-11-28T06:26:39 | `ce612337f57b` |
| `erddap:erdMH1chla1day:2011-10-09` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `c028ebe6e44a` |
| `erddap:erdMH1chla8day:2011-10-09` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `5721bb83fa09` |
| `gibs:modis_aqua_truecolor:2014-08-03` | NASA open data policy - no restrictions on use; attribution  | 2026-11-28T06:26:39 | `b6f94008a1c7` |
| `erddap:erdMH1chla1day:2014-08-03` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `1756d282111f` |
| `erddap:erdMH1chla8day:2014-08-03` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `bff66f224fa9` |
| `gibs:modis_aqua_truecolor:2015-07-28` | NASA open data policy - no restrictions on use; attribution  | 2026-11-28T06:26:39 | `d32f9b937a62` |
| `erddap:erdMH1chla1day:2015-07-28` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `490dcf82916e` |
| `erddap:erdMH1chla8day:2015-07-28` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `82f64b621967` |
| `gibs:modis_aqua_truecolor:2017-09-26` | NASA open data policy - no restrictions on use; attribution  | 2026-11-28T06:26:39 | `e7f568fa6d59` |
| `erddap:erdMH1chla1day:2017-09-26` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `a3a31f2064d6` |
| `erddap:erdMH1chla8day:2017-09-26` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `ec1984a968cc` |
| `gibs:modis_aqua_truecolor:2019-07-30` | NASA open data policy - no restrictions on use; attribution  | 2026-11-28T06:26:39 | `1c04a3945920` |
| `erddap:erdMH1chla1day:2019-07-30` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `dc5170804820` |
| `erddap:erdMH1chla8day:2019-07-30` | NASA data policy: free use and redistribution; not intended  | 2026-11-28T06:26:39 | `cc7e21eca19b` |
| `gibs:bluemarble_ng:world` | NASA imagery - public domain; attribution requested | 2026-11-28T06:26:39 | `f8ba1298e1f9` |
| `gibs:bluemarble_ng:erie` | NASA imagery - public domain; attribution requested | 2026-11-28T06:26:39 | `c5a2b4c33ec1` |
| `glerl:wle_weekly_current` | U.S. Government work (NOAA) - public domain; current-season  | 2026-11-28T06:26:40 | `cb62c77e0c42` |
| `ndbc:45005:2011` | U.S. Government work (NOAA) - public domain | 2026-11-28T06:26:40 | `58fabe274b80` |
| `ndbc:45005:2015` | U.S. Government work (NOAA) - public domain | 2026-11-28T06:26:40 | `bd02c6e6fbcd` |
| `ndbc:45005:2017` | U.S. Government work (NOAA) - public domain | 2026-11-28T06:26:40 | `f7f48628d860` |
| `ndbc:45005:2019` | U.S. Government work (NOAA) - public domain | 2026-11-28T06:26:40 | `647cad0a14c0` |
| `commons:bloom_shore_kelleys` | Public domain | 2026-11-28T06:26:43 | `8f5137b704cc` |
| `commons:glerl_sampling_2014` | Public domain | 2026-11-28T06:26:45 | `7f65e3138d60` |
| `commons:glerl_beaker_2017` | Public domain | 2026-11-28T06:26:47 | `0bcaac431302` |
| `commons:glerl_lab_2015` | Public domain | 2026-11-28T06:26:49 | `47aa515634c5` |
| `commons:glerl_lrauv_2021` | Public domain | 2026-11-28T06:26:50 | `4e551ee4b3f7` |
| `commons:glerl_buoy_2015` | Public domain | 2026-11-28T06:26:52 | `2513fbc440fa` |
| `commons:erie_shoreline` | CC BY 2.0 | 2026-11-28T06:26:54 | `887af9e4b9ce` |
| `commons:gwfo_buoy` | CC BY 4.0 | 2026-11-28T06:26:56 | `f57eef2de29a` |
| `commons:farm_paulding_oh` | CC BY 2.0 | 2026-11-28T06:26:58 | `b3df619787b0` |
| `commons:constructed_wetland` | CC BY 2.0 | 2026-11-28T06:27:00 | `c54f8ec5acdc` |
| `commons:wastewater_plant` | CC BY 4.0 | 2026-11-28T06:27:02 | `802e54d84485` |

## Original artwork

The logo, favicon, icons and all UI graphics are original SVG made for this project. Fonts: Inter, Space Grotesk and JetBrains Mono (SIL OFL, bundled via Fontsource).

