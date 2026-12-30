import { parseMesh, parse3mf, voxelize, solveStress } from './stress.js'

self.onmessage = async (e) => {
  const { name, buffer, maxDim, config } = e.data
  try {
    self.postMessage({ type: 'progress', stage: 'Parsing mesh…', pct: 2 })
    let tris = parseMesh(name, buffer)
    if (!tris && /\.3mf$/i.test(name)) tris = await parse3mf(buffer)
    if (!tris || !tris.length) throw new Error('Could not parse mesh for stress test (STL/OBJ/3MF supported).')
    self.postMessage({ type: 'progress', stage: `Voxelizing ${(tris.length/9).toLocaleString()} triangles…`, pct: 8 })
    const vox = voxelize(tris, maxDim, (f) =>
      self.postMessage({ type: 'progress', stage: 'Voxelizing…', pct: 8 + Math.round(f * 30) }))
    self.postMessage({ type: 'progress', stage: `Solving ${vox.solidCount.toLocaleString()} voxels (${vox.h.toFixed(2)}mm)…`, pct: 42 })
    const r = solveStress(vox, config, (f, rel) =>
      self.postMessage({ type: 'progress', stage: `Solving… residual ${rel.toExponential(0)}`, pct: 42 + Math.min(55, Math.round(f * 55)) }))
    const { positions, displacement, vonMises, failIdx, ...summary } = r
    self.postMessage(
      { type: 'done', summary, positions, displacement, vonMises, failIdx, triangles: tris.length / 9, stride: vox.stride },
      [positions.buffer, displacement.buffer, vonMises.buffer, failIdx.buffer],
    )
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) })
  }
}
