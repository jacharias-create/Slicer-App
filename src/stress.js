// Simplified voxel-lattice linear-elastic solver.
// Nodes = solid voxel centers; bonds = axial + face-diagonal + body-diagonal
// central-force springs. Solved matrix-free with Jacobi-preconditioned CG.
// This is an ESTIMATE for comparing orientation/walls/infill — not certification.
// Calibrated against analytic cantilever (see test-stress.mjs).

export const MATERIALS = [
  { id: 'petg', name: 'Rapid PETG', E: 2000, strengthXY: 42, strengthZ: 28, density: 1.27, nu: 0.35 },
  { id: 'pla', name: 'PLA', E: 3200, strengthXY: 55, strengthZ: 35, density: 1.24, nu: 0.35 },
  { id: 'tpu', name: 'TPU 90A', E: 60, strengthXY: 25, strengthZ: 18, density: 1.21, nu: 0.45 },
  { id: 'asa', name: 'ABS/ASA', E: 2200, strengthXY: 40, strengthZ: 22, density: 1.05, nu: 0.35 },
]

// Bond stiffness weights (relative). Axial bonds carry most; diagonals add
// shear stiffness / Poisson coupling. ALPHA calibrated on cantilever test.
const ALPHA = 0.70 // calibrated: cantilever deflection within ~5% at h<=2.5mm
const STRESS_CAL = 1.2 // virial stress at surface nodes under-reads outer-fiber stress
const BOND_TYPES = []
for (const [dx, dy, dz, w] of [
  [1,0,0,1],[0,1,0,1],[0,0,1,1],
  [1,1,0,.5],[1,-1,0,.5],[1,0,1,.5],[1,0,-1,.5],[0,1,1,.5],[0,1,-1,.5],
  [1,1,1,.33],[1,1,-1,.33],[1,-1,1,.33],[1,-1,-1,.33],
]) BOND_TYPES.push({ d:[dx,dy,dz], w, len: Math.hypot(dx,dy,dz) })

export function parseMesh(name, buffer) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.obj')) return parseObj(new TextDecoder().decode(buffer))
  if (lower.endsWith('.stl')) return parseStl(buffer)
  return null // 3MF handled async in parse3mf
}

function parseStl(buffer) {
  const dv = new DataView(buffer)
  if (buffer.byteLength >= 84) {
    const count = dv.getUint32(80, true)
    if (84 + count * 50 === buffer.byteLength || (count > 0 && 84 + count * 50 <= buffer.byteLength)) {
      const tris = new Float32Array(count * 9)
      for (let i = 0; i < count; i++) {
        const o = 84 + i * 50 + 12
        for (let v = 0; v < 9; v++) tris[i * 9 + v] = dv.getFloat32(o + v * 4, true)
      }
      return tris
    }
  }
  // ASCII STL
  const text = new TextDecoder().decode(buffer)
  const verts = []
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g
  let m
  while ((m = re.exec(text))) verts.push(+m[1], +m[2], +m[3])
  return verts.length ? new Float32Array(verts) : null
}

function parseObj(text) {
  const vs = [], tris = []
  for (const line of text.split('\n')) {
    const p = line.trim().split(/\s+/)
    if (p[0] === 'v') vs.push([+p[1], +p[2], +p[3]])
    else if (p[0] === 'f') {
      const idx = p.slice(1).map(s => parseInt(s.split('/')[0], 10) - 1)
      for (let i = 1; i + 1 < idx.length; i++)
        for (const j of [idx[0], idx[i], idx[i + 1]]) tris.push(...vs[j])
    }
  }
  return tris.length ? new Float32Array(tris) : null
}

// Minimal 3MF reader: zip central directory + DecompressionStream, then
// pull vertices/triangles out of the .model XML. Components/transforms are
// NOT applied (labelled in UI) — good enough for a stress estimate.
export async function parse3mf(buffer) {
  const dv = new DataView(buffer)
  let eocd = -1
  for (let i = buffer.byteLength - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) return null
  const count = dv.getUint16(eocd + 10, true)
  let off = dv.getUint32(eocd + 16, true)
  const tris = []
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break
    const method = dv.getUint16(off + 10, true)
    const compSize = dv.getUint32(off + 20, true)
    const nameLen = dv.getUint16(off + 28, true)
    const extraLen = dv.getUint16(off + 30, true)
    const commentLen = dv.getUint16(off + 32, true)
    const localOff = dv.getUint32(off + 42, true)
    const name = new TextDecoder().decode(new Uint8Array(buffer, off + 46, nameLen))
    off += 46 + nameLen + extraLen + commentLen
    if (!/\.model$/i.test(name)) continue
    const lNameLen = dv.getUint16(localOff + 26, true)
    const lExtraLen = dv.getUint16(localOff + 28, true)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = new Uint8Array(buffer, dataStart, compSize)
    let xml
    if (method === 0) xml = new TextDecoder().decode(comp)
    else {
      const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      xml = await new Response(stream).text()
    }
    // Each <object> has its own vertex list; parse per object block.
    for (const block of xml.split(/<object[\s>]/).slice(1)) {
      const vs = []
      const vre = /<vertex\s+x="([-\d.eE+]+)"\s+y="([-\d.eE+]+)"\s+z="([-\d.eE+]+)"/g
      let m
      while ((m = vre.exec(block))) vs.push([+m[1], +m[2], +m[3]])
      const tre = /<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/g
      while ((m = tre.exec(block))) {
        for (const j of [+m[1], +m[2], +m[3]]) if (vs[j]) tris.push(...vs[j])
      }
    }
  }
  return tris.length ? new Float32Array(tris) : null
}

export function meshBounds(tris) {
  const min = [1e18, 1e18, 1e18], max = [-1e18, -1e18, -1e18]
  for (let i = 0; i < tris.length; i++) {
    const a = i % 3
    if (tris[i] < min[a]) min[a] = tris[i]
    if (tris[i] > max[a]) max[a] = tris[i]
  }
  return { min, max, size: [max[0]-min[0], max[1]-min[1], max[2]-min[2]] }
}

// Voxelize: scanline parity fill (ray along +X through voxel centers,
// triangle-row bucketed) unioned with sampled surface voxels so thin walls
// thinner than a voxel still appear. Big meshes decimated by stride.
export function voxelize(tris, maxDim, onProgress) {
  const { min, size } = meshBounds(tris)
  const h = Math.max(...size) / maxDim
  const dims = size.map(s => Math.max(1, Math.ceil(s / h)))
  const [nx, ny, nz] = dims
  const idx = (x, y, z) => x + nx * (y + ny * z)
  const solid = new Uint8Array(nx * ny * nz)
  const triCount = tris.length / 9
  const stride = Math.max(1, Math.floor(triCount / 250000))
  // Bucket triangles by (y,z) voxel rows their bbox covers.
  const rows = new Map()
  for (let t = 0; t < triCount; t += stride) {
    const o = t * 9
    const yLo = Math.min(tris[o+1], tris[o+4], tris[o+7]), yHi = Math.max(tris[o+1], tris[o+4], tris[o+7])
    const zLo = Math.min(tris[o+2], tris[o+5], tris[o+8]), zHi = Math.max(tris[o+2], tris[o+5], tris[o+8])
    const ry0 = Math.max(0, Math.floor((yLo - min[1]) / h)), ry1 = Math.min(ny - 1, Math.floor((yHi - min[1]) / h))
    const rz0 = Math.max(0, Math.floor((zLo - min[2]) / h)), rz1 = Math.min(nz - 1, Math.floor((zHi - min[2]) / h))
    if ((ry1 - ry0 + 1) * (rz1 - rz0 + 1) > 4096) continue // huge tri: surface sampling covers it
    for (let ry = ry0; ry <= ry1; ry++) for (let rz = rz0; rz <= rz1; rz++) {
      const key = ry + ny * rz
      let arr = rows.get(key); if (!arr) rows.set(key, arr = [])
      arr.push(t)
    }
    // Surface sampling (thin-wall preservation)
    const ax=tris[o],ay=tris[o+1],az=tris[o+2],bx=tris[o+3],by=tris[o+4],bz=tris[o+5],cx=tris[o+6],cy=tris[o+7],cz=tris[o+8]
    const edge = Math.max(Math.hypot(bx-ax,by-ay,bz-az), Math.hypot(cx-ax,cy-ay,cz-az), Math.hypot(cx-bx,cy-by,cz-bz))
    const steps = Math.min(20, Math.max(1, Math.ceil(edge / (h * 0.8))))
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const u = i / steps, v = j / steps, w = 1 - u - v
      const px = ax*w + bx*u + cx*v, py = ay*w + by*u + cy*v, pz = az*w + bz*u + cz*v
      const vx = Math.floor((px - min[0]) / h), vy = Math.floor((py - min[1]) / h), vz = Math.floor((pz - min[2]) / h)
      if (vx>=0&&vy>=0&&vz>=0&&vx<nx&&vy<ny&&vz<nz) solid[idx(vx,vy,vz)] = 1
    }
    if (onProgress && t % 50000 === 0) onProgress(t / triCount * 0.5)
  }
  // Parity fill per row.
  for (const [key, arr] of rows) {
    const ry = key % ny, rz = Math.floor(key / ny)
    const yc = min[1] + (ry + 0.5) * h, zc = min[2] + (rz + 0.5) * h
    const hits = []
    for (const t of arr) {
      const o = t * 9
      const ax=tris[o],ay=tris[o+1],az=tris[o+2],bx=tris[o+3],by=tris[o+4],bz=tris[o+5],cx=tris[o+6],cy=tris[o+7],cz=tris[o+8]
      // Ray (x, yc, zc): barycentric in YZ projection.
      const den = (by - cy) * (az - cz) + (cy - ay) * (bz - cz)
      // Use signed-area method instead:
      const d = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
      if (Math.abs(d) < 1e-12) continue // parallel to ray
      const u = ((yc - ay) * (cz - az) - (zc - az) * (cy - ay)) / d
      const v = ((by - ay) * (zc - az) - (bz - az) * (yc - ay)) / d
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
      hits.push(ax + u * (bx - ax) + v * (cx - ax))
    }
    hits.sort((a, b) => a - b)
    // Dedupe hits from shared edges/vertices.
    const uniq = []
    for (const x of hits) if (!uniq.length || Math.abs(x - uniq[uniq.length-1]) > h * 0.01) uniq.push(x)
    for (let i = 0; i + 1 < uniq.length; i += 2) {
      const x0 = Math.max(0, Math.ceil((uniq[i] - min[0]) / h - 0.5))
      const x1 = Math.min(nx - 1, Math.floor((uniq[i+1] - min[0]) / h - 0.5))
      for (let x = x0; x <= x1; x++) solid[idx(x, ry, rz)] = 1
    }
  }
  let solidCount = 0
  for (let i = 0; i < solid.length; i++) solidCount += solid[i]
  // Distance (voxels) from boundary, BFS — for shell/infill density.
  const dist = new Int16Array(nx * ny * nz).fill(-1)
  const q = []
  for (let z=0;z<nz;z++) for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
    const i = idx(x,y,z)
    if (!solid[i]) continue
    const boundary = x===0||y===0||z===0||x===nx-1||y===ny-1||z===nz-1 ||
      !solid[idx(x-1,y,z)]||!solid[idx(x+1,y,z)]||!solid[idx(x,y-1,z)]||!solid[idx(x,y+1,z)]||!solid[idx(x,y,z-1)]||!solid[idx(x,y,z+1)]
    if (boundary) { dist[i] = 0; q.push(x,y,z) }
  }
  let qh = 0
  while (qh < q.length) {
    const x=q[qh++], y=q[qh++], z=q[qh++], d = dist[idx(x,y,z)]
    for (const [dx,dy,dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
      const X=x+dx,Y=y+dy,Z=z+dz
      if (X<0||Y<0||Z<0||X>=nx||Y>=ny||Z>=nz) continue
      const i = idx(X,Y,Z)
      if (solid[i] && dist[i] < 0) { dist[i] = d + 1; q.push(X,Y,Z) }
    }
  }
  return { dims, h, origin: min, solid, dist, solidCount, triangles: triCount, stride }
}

// Effective density per voxel. Raw = 1. Sliced: shell (walls) full density,
// interior = infill fraction, blended by how much of the voxel is shell.
export function voxelDensities(vox, mode, slice) {
  const { solid, dist, h } = vox
  const dens = new Float32Array(solid.length)
  if (mode === 'raw') { for (let i=0;i<solid.length;i++) dens[i] = solid[i] ? 1 : 0; return dens }
  const wallMm = (slice.walls || 3) * 0.45
  const infill = Math.min(1, Math.max(0, (slice.infill ?? 15) / 100))
  // Gyroid/grid infill stiffness scales superlinearly with density.
  const infillEff = Math.pow(infill, 1.4)
  for (let i = 0; i < solid.length; i++) {
    if (!solid[i]) continue
    const depthMm = (dist[i] + 0.5) * h // voxel center depth from surface
    if (depthMm <= wallMm) dens[i] = 1
    else {
      // Partial shell coverage for the voxel straddling the shell boundary.
      const shellFrac = Math.max(0, Math.min(1, (wallMm - (depthMm - h)) / h))
      dens[i] = shellFrac + (1 - shellFrac) * infillEff
    }
  }
  return dens
}

const FIXED_FACES = {
  base:   (x,y,z,d) => z === 0,
  top:    (x,y,z,d) => z === d[2]-1,
  back:   (x,y,z,d) => y === 0,
  front:  (x,y,z,d) => y === d[1]-1,
  left:   (x,y,z,d) => x === 0,
  right:  (x,y,z,d) => x === d[0]-1,
  corners:(x,y,z,d) => z === 0 && (x<=1||x>=d[0]-2) && (y<=1||y>=d[1]-2),
}

// Solve. config: {material, mode, slice:{walls,infill,layerHeight},
//   loadPoint:[fx,fy,fz] fractions of bbox, loadDir:[x,y,z], forceN,
//   fixed:'base'|..., layerAxis:0|1|2 (print layer normal)}
export function solveStress(vox, config, onProgress) {
  const { dims, h, origin, solid } = vox
  const [nx, ny, nz] = dims
  const idx = (x,y,z) => x + nx * (y + ny * z)
  const dens = voxelDensities(vox, config.mode, config.slice || {})
  // Node indexing
  const nodeId = new Int32Array(solid.length).fill(-1)
  const nodes = [] // voxel index per node
  for (let i = 0; i < solid.length; i++) if (solid[i]) { nodeId[i] = nodes.length; nodes.push(i) }
  const N = nodes.length
  if (!N) throw new Error('No solid voxels — mesh may be open/non-manifold at this resolution. Try finer resolution.')
  const pos = new Float32Array(N * 3)
  const fixed = new Uint8Array(N)
  const fixedTest = FIXED_FACES[config.fixed] || FIXED_FACES.base
  nodes.forEach((vi, n) => {
    const x = vi % nx, y = Math.floor(vi / nx) % ny, z = Math.floor(vi / (nx * ny))
    pos[n*3] = origin[0] + (x + 0.5) * h
    pos[n*3+1] = origin[1] + (y + 0.5) * h
    pos[n*3+2] = origin[2] + (z + 0.5) * h
    if (fixedTest(x, y, z, dims)) fixed[n] = 1
  })
  if (config.fixed === 'point' && config.fixedPoint) {
    // Tap-picked fixed point: hold nodes within a small radius of it.
    const size0 = [nx*h, ny*h, nz*h]
    const fp = config.fixedPoint.map((f, a) => origin[a] + f * size0[a])
    let bestD = 1e18
    for (let n = 0; n < N; n++) {
      const d = (pos[n*3]-fp[0])**2 + (pos[n*3+1]-fp[1])**2 + (pos[n*3+2]-fp[2])**2
      if (d < bestD) bestD = d
    }
    const radius = Math.max(1.8 * h, Math.sqrt(bestD) + 0.6 * h)
    fixed.fill(0)
    for (let n = 0; n < N; n++)
      if (Math.hypot(pos[n*3]-fp[0], pos[n*3+1]-fp[1], pos[n*3+2]-fp[2]) <= radius) fixed[n] = 1
  }
  if (!fixed.some(f => f)) throw new Error('No fixed voxels on that face — pick another fixed face.')
  // Bonds
  const bA = [], bB = [], bK = [], bDir = []
  const E = config.material.E
  nodes.forEach((vi, n) => {
    const x = vi % nx, y = Math.floor(vi / nx) % ny, z = Math.floor(vi / (nx * ny))
    for (const bt of BOND_TYPES) {
      const X=x+bt.d[0], Y=y+bt.d[1], Z=z+bt.d[2]
      if (X<0||Y<0||Z<0||X>=nx||Y>=ny||Z>=nz) continue
      const m = nodeId[idx(X,Y,Z)]
      if (m < 0) continue
      const dAvg = Math.sqrt(dens[vi] * dens[idx(X,Y,Z)]) || 0.001
      // Spring k: E [MPa=N/mm2] * h [mm] = N/mm scale, weighted.
      const k = ALPHA * E * h * bt.w * dAvg / bt.len
      bA.push(n); bB.push(m); bK.push(k)
      bDir.push(bt.d[0]/bt.len, bt.d[1]/bt.len, bt.d[2]/bt.len)
    }
  })
  const nb = bA.length
  const A = new Int32Array(bA), B = new Int32Array(bB), K = new Float64Array(bK), DIR = new Float32Array(bDir)
  // Load: nearest solid nodes to load point within radius, distribute force.
  const size = [nx*h, ny*h, nz*h]
  const lp = config.loadPoint.map((f, a) => origin[a] + f * size[a])
  let bestD = 1e18
  for (let n = 0; n < N; n++) {
    const d = (pos[n*3]-lp[0])**2 + (pos[n*3+1]-lp[1])**2 + (pos[n*3+2]-lp[2])**2
    if (d < bestD) bestD = d
  }
  const radius = Math.max(1.6 * h, Math.sqrt(bestD) + 0.6 * h)
  const loadNodes = []
  for (let n = 0; n < N; n++) {
    const d = Math.hypot(pos[n*3]-lp[0], pos[n*3+1]-lp[1], pos[n*3+2]-lp[2])
    if (d <= radius && !fixed[n]) loadNodes.push(n)
  }
  if (!loadNodes.length) throw new Error('Load point has no free material near it (inside fixed face?). Move the load point.')
  const dirLen = Math.hypot(...config.loadDir) || 1
  const F = new Float64Array(N * 3)
  for (const n of loadNodes) for (let a = 0; a < 3; a++)
    F[n*3+a] = config.forceN * (config.loadDir[a] / dirLen) / loadNodes.length
  // Matrix-free apply: y = K x, fixed DOFs zeroed.
  const apply = (x, y) => {
    y.fill(0)
    for (let b = 0; b < nb; b++) {
      const a = A[b], c = B[b], k = K[b]
      const dx = DIR[b*3], dy = DIR[b*3+1], dz = DIR[b*3+2]
      const du = (x[c*3]-x[a*3])*dx + (x[c*3+1]-x[a*3+1])*dy + (x[c*3+2]-x[a*3+2])*dz
      const f = k * du
      // (Kx)_a = -k*du*dir, (Kx)_c = +k*du*dir with du=(uc-ua).dir
      y[a*3] -= f*dx; y[a*3+1] -= f*dy; y[a*3+2] -= f*dz
      y[c*3] += f*dx; y[c*3+1] += f*dy; y[c*3+2] += f*dz
    }
    for (let n = 0; n < N; n++) if (fixed[n]) { y[n*3]=0; y[n*3+1]=0; y[n*3+2]=0 }
  }
  // Jacobi preconditioner (diagonal approx from bond stiffness)
  const diag = new Float64Array(N * 3).fill(1e-9)
  for (let b = 0; b < nb; b++) {
    for (const n of [A[b], B[b]]) for (let a = 0; a < 3; a++)
      diag[n*3+a] += K[b] * DIR[b*3+a] * DIR[b*3+a]
  }
  // PCG
  const x = new Float64Array(N * 3), r = new Float64Array(F), z = new Float64Array(N*3), p = new Float64Array(N*3), Ap = new Float64Array(N*3)
  for (let n = 0; n < N; n++) if (fixed[n]) { r[n*3]=0; r[n*3+1]=0; r[n*3+2]=0 }
  const dot = (u, v) => { let s=0; for (let i=0;i<u.length;i++) s+=u[i]*v[i]; return s }
  for (let i = 0; i < z.length; i++) z[i] = r[i] / diag[i]
  p.set(z)
  let rz = dot(r, z)
  const fNorm = Math.sqrt(dot(F, F)) || 1
  const maxIter = Math.min(4000, Math.max(400, N))
  let iter = 0, relRes = 1
  for (; iter < maxIter; iter++) {
    apply(p, Ap)
    const pAp = dot(p, Ap)
    if (pAp <= 0) break
    const alpha = rz / pAp
    for (let i = 0; i < x.length; i++) { x[i] += alpha * p[i]; r[i] -= alpha * Ap[i] }
    relRes = Math.sqrt(dot(r, r)) / fNorm
    if (onProgress && iter % 25 === 0) onProgress(iter / maxIter, relRes)
    if (relRes < 1e-5) break
    for (let i = 0; i < z.length; i++) z[i] = r[i] / diag[i]
    const rz2 = dot(r, z)
    const beta = rz2 / rz
    for (let i = 0; i < p.length; i++) p[i] = z[i] + beta * p[i]
    rz = rz2
  }
  // Per-node virial stress tensor: sigma = sum_bonds f_vec (x) r_vec / V
  const stress = new Float32Array(N * 6) // xx yy zz xy yz zx
  const vol = h * h * h
  for (let b = 0; b < nb; b++) {
    const a = A[b], c = B[b], k = K[b]
    const dx = DIR[b*3], dy = DIR[b*3+1], dz = DIR[b*3+2]
    const du = (x[c*3]-x[a*3])*dx + (x[c*3+1]-x[a*3+1])*dy + (x[c*3+2]-x[a*3+2])*dz
    const f = k * du // tensile positive
    const L = bondLength(dx, dy, dz) * h
    const rx = dx*L, ry = dy*L, rzv = dz*L
    for (const n of [a, c]) {
      // Each endpoint gets half the bond virial (bond shared by 2 voxels).
      const s = 0.5 * STRESS_CAL * f / vol
      stress[n*6]   += s * dx * rx
      stress[n*6+1] += s * dy * ry
      stress[n*6+2] += s * dz * rzv
      stress[n*6+3] += s * dx * ry
      stress[n*6+4] += s * dy * rzv
      stress[n*6+5] += s * dz * rx
    }
  }
  function bondLength(dx, dy, dz) {
    // DIR is unit vector; original grid step length = 1/max|component| for
    // axial/face/body diagonals (components are 1, 1/sqrt2, 1/sqrt3).
    const m = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
    return m > 0 ? 1 / m : 1
  }
  // Failure index per node: von Mises vs XY strength, layer-normal tensile
  // stress vs Z strength (delamination), scaled by local density (sliced).
  const { strengthXY, strengthZ } = config.material
  const la = config.layerAxis ?? 2
  const failIdx = new Float32Array(N)
  const vonMises = new Float32Array(N)
  let maxFail = 0, maxFailNode = 0, maxDisp = 0, maxDispNode = 0
  for (let n = 0; n < N; n++) {
    const [sxx, syy, szz, sxy, syz, szx] = stress.subarray(n*6, n*6+6)
    const vm = Math.sqrt(0.5*((sxx-syy)**2+(syy-szz)**2+(szz-sxx)**2) + 3*(sxy**2+syz**2+szx**2))
    vonMises[n] = vm
    const layerTensile = Math.max(0, [sxx, syy, szz][la])
    const dScale = Math.max(0.08, Math.pow(dens[nodes[n]], 0.7))
    const fi = Math.max(vm / (strengthXY * dScale), layerTensile / (strengthZ * dScale))
    failIdx[n] = fi
    if (fi > maxFail) { maxFail = fi; maxFailNode = n }
    const disp = Math.hypot(x[n*3], x[n*3+1], x[n*3+2])
    if (disp > maxDisp) { maxDisp = disp; maxDispNode = n }
  }
  const safetyFactor = maxFail > 0 ? 1 / maxFail : Infinity
  return {
    nodes: N, bonds: nb, iterations: iter, relRes,
    voxelMm: h, dims, origin, size,
    positions: pos, displacement: Float32Array.from(x),
    vonMises, failIdx,
    maxDeflectionMm: maxDisp,
    maxDeflectionAt: [pos[maxDispNode*3], pos[maxDispNode*3+1], pos[maxDispNode*3+2]],
    weakestAt: [pos[maxFailNode*3], pos[maxFailNode*3+1], pos[maxFailNode*3+2]],
    maxVonMisesMPa: vonMises[maxFailNode],
    safetyFactor,
    failureLoadN: config.forceN * safetyFactor,
    loadNodeCount: loadNodes.length,
    fixedNodeCount: fixed.reduce((s, f) => s + f, 0),
  }
}
