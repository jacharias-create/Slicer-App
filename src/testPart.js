// Built-in calibration part: 40×40×10 plate + 20mm tower + 45° overhang wedge.
// Generated as binary STL in-code so v1 works with no file picker.
export function testPartFile() {
  const tris = []
  const quad = (a, b, c, d) => { tris.push([a, b, c], [a, c, d]) }
  const box = (x0, y0, z0, x1, y1, z1) => {
    quad([x0, y0, z0], [x1, y1, z0], [x1, y0, z0], [x0, y1, z0]) // bottom (winding fixed below by normals calc)
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1])
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1])
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1])
    quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1])
    quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1])
  }
  box(-20, -20, 0, 20, 20, 10)          // plate
  box(-16, -16, 10, -4, -4, 40)         // tower
  // wedge: ramp from plate top rising to +x, overhang face underneath the lip
  const A = [2, -14, 10], B = [18, -14, 10], C = [18, -14, 26], D = [2, 14, 10], E = [18, 14, 10], F = [18, 14, 26]
  tris.push([A, B, C], [D, F, E])                    // ends
  quad(B, E, F, C)                                   // vertical face
  quad(A, C, F, D)                                   // sloped top
  quad(A, D, E, B)                                   // bottom (on plate)
  const buf = new ArrayBuffer(84 + tris.length * 50)
  const dv = new DataView(buf)
  dv.setUint32(80, tris.length, true)
  tris.forEach((t, i) => {
    const [a, b, c] = t
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l
    let o = 84 + i * 50
    for (const v of [nx, ny, nz, ...a, ...b, ...c]) { dv.setFloat32(o, v, true); o += 4 }
  })
  return new File([buf], 'calibration-test.stl', { type: 'model/stl' })
}
