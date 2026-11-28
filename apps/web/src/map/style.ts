import type { StyleSpecification } from 'maplibre-gl'
import { withBase } from '../lib/basePath'

// Offline basemap: Natural Earth vectors (public domain) + NASA Blue Marble raster tiles, all bundled under /public.
// No online tile service is required. URLs go through withBase() because MapLibre loads them from its worker.

const R = 6378137
export const mercToLngLat = (x: number, y: number): [number, number] => [
  (x / R) * (180 / Math.PI),
  (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI),
]
// Regional Blue Marble crop (EPSG:3857 bbox recorded in fixtures/provenance.json)
const BM = { x0: -9573000, y0: 4930000, x1: -8590000, y1: 5350000 }
export const ERIE_BM_COORDS: [[number, number], [number, number], [number, number], [number, number]] = [
  mercToLngLat(BM.x0, BM.y1),
  mercToLngLat(BM.x1, BM.y1),
  mercToLngLat(BM.x1, BM.y0),
  mercToLngLat(BM.x0, BM.y0),
]

export function buildStyle(lake: GeoJSON.Geometry, opts: { globe?: boolean } = {}): StyleSpecification {
  return {
    version: 8,
    projection: opts.globe ? { type: 'globe' } : undefined,
    sky: opts.globe
      ? { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0], 'sky-color': '#030711', 'horizon-color': '#0b3a5c' }
      : undefined,
    sources: {
      bm: {
        type: 'raster',
        tiles: [withBase('/tiles/bm/{z}/{x}/{y}.jpg')],
        tileSize: 256,
        maxzoom: 4,
        attribution: 'NASA Blue Marble NG (GIBS)',
      },
      erieBm: { type: 'image', url: withBase('/img/erie_bm.webp'), coordinates: ERIE_BM_COORDS },
      land: { type: 'geojson', data: withBase('/geo/land.json'), attribution: 'Natural Earth' },
      worldLand: { type: 'geojson', data: withBase('/geo/world_land.json') },
      lakes: { type: 'geojson', data: withBase('/geo/lakes.json') },
      states: { type: 'geojson', data: withBase('/geo/states.json') },
      countries: { type: 'geojson', data: withBase('/geo/countries.json') },
      rivers: { type: 'geojson', data: withBase('/geo/rivers.json') },
      erie: { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: lake } },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': opts.globe ? '#06142a' : '#030711' } },
      {
        id: 'bm-world',
        type: 'raster',
        source: 'bm',
        paint: { 'raster-opacity': opts.globe ? 1 : 0.22, 'raster-saturation': opts.globe ? 0 : -0.6, 'raster-brightness-max': opts.globe ? 1 : 0.55 },
      },
      { id: 'land', type: 'fill', source: opts.globe ? 'worldLand' : 'land', paint: { 'fill-color': '#0a1424', 'fill-opacity': opts.globe ? 0 : 0.72 } },
      {
        id: 'sat-erie',
        type: 'raster',
        source: 'erieBm',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.92, 'raster-fade-duration': 0 },
      },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#071b33', 'fill-opacity': opts.globe ? 0 : 0.95 } },
      { id: 'rivers', type: 'line', source: 'rivers', paint: { 'line-color': '#1d4f7a', 'line-width': 0.8, 'line-opacity': 0.55 } },
      { id: 'states', type: 'line', source: 'states', paint: { 'line-color': '#2a3d5c', 'line-width': 0.7, 'line-dasharray': [3, 3], 'line-opacity': 0.6 } },
      { id: 'countries', type: 'line', source: 'countries', paint: { 'line-color': '#4a5f80', 'line-width': 1.1, 'line-opacity': 0.7 } },
      { id: 'erie-water', type: 'fill', source: 'erie', paint: { 'fill-color': '#0a2a4a', 'fill-opacity': opts.globe ? 0.0 : 0.9 } },
      { id: 'erie-glow', type: 'line', source: 'erie', paint: { 'line-color': '#22D3EE', 'line-width': 7, 'line-blur': 6, 'line-opacity': 0.28 } },
      { id: 'erie-coast', type: 'line', source: 'erie', paint: { 'line-color': '#5eead4', 'line-width': 1.2, 'line-opacity': 0.85 } },
    ],
  }
}
