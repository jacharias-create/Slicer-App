import { voxelize, solveStress, MATERIALS } from './src/stress.js'
// Cantilever beam 100 x 10 x 10 mm as box triangles
function boxTris(x0,y0,z0,x1,y1,z1){
  const q=(a,b,c,d)=>[a,b,c,a,c,d]; const t=[]
  t.push(...q([x0,y0,z0],[x1,y1,z0],[x1,y0,z0],[x0,y1,z0]))
  t.push(...q([x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]))
  t.push(...q([x0,y0,z0],[x1,y0,z0],[x1,y0,z1],[x0,y0,z1]))
  t.push(...q([x1,y0,z0],[x1,y1,z0],[x1,y1,z1],[x1,y0,z1]))
  t.push(...q([x1,y1,z0],[x0,y1,z0],[x0,y1,z1],[x1,y1,z1]))
  t.push(...q([x0,y1,z0],[x0,y0,z0],[x0,y0,z1],[x0,y1,z1]))
  return new Float32Array(t.flat())
}
const tris = boxTris(0,0,0,100,10,10)
for (const maxDim of [25, 40, 50]) {
  const vox = voxelize(tris, maxDim)
  const t0 = Date.now()
  const r = solveStress(vox, { material: MATERIALS[0], mode:'raw', slice:{},
    loadPoint:[1,0.5,1], loadDir:[0,0,-1], forceN:10, fixed:'left', layerAxis:2 })
  // Analytic: delta=FL^3/3EI, sigma=FLc/I, E=2000, I=833.3
  const dA = 10*100**3/(3*2000*833.33), sA = 10*100*5/833.33
  console.log(`maxDim=${maxDim} h=${r.voxelMm.toFixed(2)} nodes=${r.nodes} iter=${r.iterations} relRes=${r.relRes.toExponential(1)} time=${Date.now()-t0}ms`)
  console.log(`  deflection ${r.maxDeflectionMm.toFixed(3)}mm vs analytic ${dA.toFixed(3)} (${(100*(r.maxDeflectionMm/dA-1)).toFixed(1)}%) at ${r.maxDeflectionAt.map(v=>v.toFixed(0))}`)
  console.log(`  maxVM ${r.maxVonMisesMPa.toFixed(2)}MPa vs analytic ${sA.toFixed(2)} (${(100*(r.maxVonMisesMPa/sA-1)).toFixed(1)}%) weakest ${r.weakestAt.map(v=>v.toFixed(0))} SF=${r.safetyFactor.toFixed(2)} failLoad=${r.failureLoadN.toFixed(1)}N`)
}
// Sliced mode sanity: same beam, 3 walls 15% infill should be weaker/softer
const vox = voxelize(tris, 40)
const raw = solveStress(vox,{material:MATERIALS[0],mode:'raw',slice:{},loadPoint:[1,.5,1],loadDir:[0,0,-1],forceN:10,fixed:'left',layerAxis:2})
const sliced = solveStress(vox,{material:MATERIALS[0],mode:'sliced',slice:{walls:3,infill:15,layerHeight:0.2},loadPoint:[1,.5,1],loadDir:[0,0,-1],forceN:10,fixed:'left',layerAxis:2})
console.log(`raw defl ${raw.maxDeflectionMm.toFixed(3)} SF ${raw.safetyFactor.toFixed(2)} | sliced 3w/15% defl ${sliced.maxDeflectionMm.toFixed(3)} SF ${sliced.safetyFactor.toFixed(2)}`)
