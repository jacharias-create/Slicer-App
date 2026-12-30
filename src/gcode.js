// G-code helpers: time-estimate parsing, download compaction, preview thinning.
// Compaction/thinning never change toolpath geometry materially: compaction only
// strips comments/verbose precision; thinning is for DISPLAY preview only and
// the downloaded file always comes from the full slice result.

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

/** Best available print-time estimate in seconds, or null. Never returns 0
 *  when filament was extruded — falls back to a labelled approximation. */
export function estimateSeconds(stats, gcode, settings = {}) {
  const candidates = [
    num(stats?.time_estimate),
    Array.isArray(stats?.layer_times) ? stats.layer_times.reduce((a, b) => a + num(b), 0) : 0,
    num(stats?.time_extrude) + num(stats?.time_travel),
    num(stats?.timeEstimate?.total_seconds),
  ]
  for (const c of candidates) if (c > 0) return { seconds: c, approx: false }
  if (gcode) {
    // M73 P.. R<minutes remaining> — first one carries the total.
    const m73 = gcode.match(/^M73\s+P0\s+R(\d+(?:\.\d+)?)/m) || gcode.match(/^M73\s+.*R(\d+(?:\.\d+)?)/m)
    if (m73 && num(m73[1]) > 0) return { seconds: num(m73[1]) * 60, approx: false }
    const comment = gcode.match(/estimated printing time[^=\n]*=\s*(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/i)
    if (comment) {
      const s = num(comment[1]) * 3600 + num(comment[2]) * 60 + num(comment[3])
      if (s > 0) return { seconds: s, approx: false }
    }
  }
  const filamentMm = num(stats?.filament_mm)
  if (filamentMm > 0) {
    // Approximation from extruded volume: path length ≈ volume / bead area,
    // at a conservative average speed, plus travel/support overhead.
    const dia = Array.isArray(settings.filament_diameter) ? num(settings.filament_diameter[0]) : 1.75
    const lh = num(settings.layer_height) || 0.2
    const lw = (Array.isArray(settings.nozzle_diameter) ? num(settings.nozzle_diameter[0]) : 0.4) * 1.05
    const volume = filamentMm * Math.PI * (dia / 2) ** 2
    const pathMm = volume / Math.max(0.01, lw * lh)
    return { seconds: (pathMm / 55) * 1.35, approx: true }
  }
  return null
}

const trimNum = (v, dp) => {
  let s = Number(v).toFixed(dp)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s === '-0' ? '0' : s
}

/** Compact G-code for download: strip non-essential comments, trim numeric
 *  precision (XY/IJ/Z 3dp, E 5dp, F integer). Keeps ;TYPE/;LAYER/;Z markers
 *  so layer viewers and weak-layer analyzers still work. */
export function compactGcode(gcode) {
  if (!gcode) return gcode
  const out = []
  for (const raw of gcode.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith(';')) {
      if (/^;\s*(TYPE:|LAYER\b|Z:|HEIGHT:|filament|estimated|total layer|OrcaSlicer|_GP_)/i.test(line)) out.push(line)
      continue
    }
    const code = line.split(';')[0].trim()
    if (!code) continue
    if (/^G[0-3]\b/.test(code)) {
      out.push(code.replace(/([XYZIJE F])(-?\d+(?:\.\d+)?)/g, (m, axis, v) => {
        if (axis === 'F') return `F${Math.round(Number(v))}`
        if (axis === 'E') return `E${trimNum(v, 5)}`
        return `${axis}${trimNum(v, 3)}`
      }).replace(/\s+/g, ' '))
    } else {
      out.push(code)
    }
  }
  return out.join('\n') + '\n'
}

/** Thin G-code for DISPLAY preview only: drop extrusion points closer than
 *  minStep to the last kept point (shape preserved, segment count capped).
 *  Returns {gcode, kept, total}. Caller must label the thinning on screen. */
export function thinGcodeForPreview(gcode, maxSegments = 450000) {
  if (!gcode) return { gcode, kept: 0, total: 0 }
  const lines = gcode.split('\n')
  let total = 0
  for (const l of lines) if (/^G[123]\b/.test(l) && /[XY]/.test(l)) total++
  if (total <= maxSegments) return { gcode, kept: total, total }
  // Binary-search a step that lands near the cap; two passes max in practice
  // because step scales roughly with sqrt of the reduction needed.
  let minStep = 0.25 * Math.sqrt(total / maxSegments)
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = []
    let lx = null, ly = null, kept = 0
    for (const raw of lines) {
      const line = raw.trim()
      const m = line.match(/^G([123])\b(.*)$/)
      if (!m) { if (line) out.push(line); continue }
      const xm = m[2].match(/X(-?\d+(?:\.\d+)?)/), ym = m[2].match(/Y(-?\d+(?:\.\d+)?)/)
      const hasE = /E-?\d/.test(m[2])
      if (!xm && !ym) { out.push(line); continue }
      const x = xm ? Number(xm[1]) : lx, y = ym ? Number(ym[1]) : ly
      const isArc = m[1] === '2' || m[1] === '3'
      if (lx !== null && !isArc && hasE && Math.hypot(x - lx, y - ly) < minStep) continue
      out.push(line); kept++; lx = x; ly = y
    }
    if (kept <= maxSegments * 1.15 || attempt === 2) return { gcode: out.join('\n'), kept, total }
    minStep *= Math.sqrt(kept / maxSegments) * 1.1
  }
}
