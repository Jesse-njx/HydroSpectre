// Single entry point for MapLibre. The package resolves its web worker relative to its own module URL,
// which breaks under Vite's dependency pre-bundling and is not emitted by the production build.
// Importing the worker with `?url` makes Vite serve/emit it as a same-origin asset (no CDN).
import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'

maplibregl.setWorkerUrl(workerUrl)

export { maplibregl }
