# Slicer (v1)

Free, in-browser 3D-print slicer. Real OrcaSlicer kernel compiled to
WebAssembly via [three-slicer](https://github.com/kimgh06/Three_Slicer)
(AGPL-3.0-or-later, derived from OrcaSlicer); viewer from
three-slicer-viewer (MIT). This app is AGPL-3.0-or-later.

## What works (v1)
- STL/3MF/OBJ/AMF/PLY import, plate placement, multi-plate viewer
- Multi-printer presets (Neptune 4 tuned Rapid PETG, custom CoreXY 300
  placeholder, generic 256), editable basics: temps, layer height, walls,
  infill type/%, tree/normal/off supports + interface + top Z, brim + gap,
  seam, speeds, fan, retraction, pressure advance, flow
- Slice in-browser (WASM, multithreaded when cross-origin isolated),
  progress, layer preview with feature colors, stats, G-code download
- Local preset saving (localStorage), rule-based geometry tips,
  copy-prompt for Muse, PWA offline cache
- Free, no paid options, no personal data

## Partial / planned
- Partial: support painting (viewer brush, phone-untested), STL-only
  geometry analysis, cancel restarts viewer, no COLPIC preview embed
- Planned: stress testing (push/pull/weight, raw + sliced), weak-layer
  analyzer, Mobile CAD send-to-slicer, server-side Orca fallback

## Develop
```bash
npm install
npm run dev      # COOP/COEP headers set for MT kernel
npm run build
npm run test:kernel   # headless kernel slice proof (Node)
```

## Deploy
Vercel: `vercel.json` sets COOP/COEP so the multithreaded kernel and real
cancel work. Any static host works if it sends those two headers.
