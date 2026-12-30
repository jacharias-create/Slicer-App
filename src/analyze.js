// Rule-based local suggestions from STL geometry. Honest heuristics, not AI
// and not a strength simulation. Works offline.

export function analyzeStl(buffer) {
  const dv = new DataView(buffer)
  if (buffer.byteLength < 84) return null
  const count = dv.getUint32(80, true)
  if (84 + count * 50 > buffer.byteLength) return null // ASCII STL or not STL
  let min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9]
  let overhangArea = 0, totalArea = 0, steepArea = 0
  for (let i = 0; i < count; i++) {
    const o = 84 + i * 50
    const nx = dv.getFloat32(o, true), ny = dv.getFloat32(o + 4, true), nz = dv.getFloat32(o + 8, true)
    const pts = []
    for (let v = 0; v < 3; v++) {
      const p = [dv.getFloat32(o + 12 + v * 12, true), dv.getFloat32(o + 16 + v * 12, true), dv.getFloat32(o + 20 + v * 12, true)]
      pts.push(p)
      for (let a = 0; a < 3; a++) { if (p[a] < min[a]) min[a] = p[a]; if (p[a] > max[a]) max[a] = p[a] }
    }
    const ux = pts[1][0] - pts[0][0], uy = pts[1][1] - pts[0][1], uz = pts[1][2] - pts[0][2]
    const vx = pts[2][0] - pts[0][0], vy = pts[2][1] - pts[0][1], vz = pts[2][2] - pts[0][2]
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
    const area = 0.5 * Math.hypot(cx, cy, cz)
    totalArea += area
    const nl = Math.hypot(nx, ny, nz) || 1
    const zn = nz / nl
    // Downward-facing beyond ~45° from vertical needs support (excluding bed face)
    if (zn < -0.707 && pts[0][2] > min[2] + 0.5) overhangArea += area
    if (zn < -0.3 && zn >= -0.707) steepArea += area
  }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  return { triangles: count, size, min, max, overhangPct: totalArea ? (100 * overhangArea / totalArea) : 0, steepPct: totalArea ? (100 * steepArea / totalArea) : 0 }
}

export function suggestions(analysis, settings, bed) {
  const tips = []
  if (!analysis) {
    tips.push('Geometry analysis works on binary STL in v1. For 3MF, check overhangs in the preview after slicing.')
    return tips
  }
  const [sx, sy, sz] = analysis.size
  tips.push(`Part ${sx.toFixed(1)} × ${sy.toFixed(1)} × ${sz.toFixed(1)} mm, ${analysis.triangles.toLocaleString()} triangles.`)
  if (sx > bed[0] || sy > bed[1]) tips.push(`⚠ Footprint exceeds the ${bed[0]}×${bed[1]} bed — rotate, scale, or split the part.`)
  if (analysis.overhangPct > 2) tips.push(`⚠ ${analysis.overhangPct.toFixed(1)}% of surface faces down past 45° — keep supports on (tree) or reorient.`)
  else if (analysis.overhangPct > 0.2) tips.push(`Small downward faces (${analysis.overhangPct.toFixed(1)}%) — supports recommended, or check the preview for droop.`)
  else tips.push('✓ No significant downward overhangs — supports may be unnecessary.')
  if (sz > 120 && Math.min(sx, sy) < 40) tips.push('⚠ Tall and narrow — brim on, slow down, watch wobble near the top.')
  if (sz > 0 && (settings.layer_height || 0.2) >= 0.28) tips.push('Layer height ≥0.28 is fast but weakens layer bonding — drop to 0.2 for loaded parts.')
  if ((settings.wall_loops || 3) < 3) tips.push('Fewer than 3 walls — fine for cosmetic, weak for functional parts. 4–5 walls for outdoor/loaded use.')
  if ((settings.sparse_infill_density ?? 15) < 10) tips.push('Infill under 10% — top surfaces may pillow; 15% gyroid is a good default.')
  return tips
}
