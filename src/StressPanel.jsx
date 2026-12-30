import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { MATERIALS, parseMesh, parse3mf, meshBounds } from './stress.js'

const LB = 4.44822
const LOAD_PRESETS = {
  top: [0.5, 0.5, 1], tip: [1, 0.5, 0.5], center: [0.5, 0.5, 0.5],
  frontTop: [0.5, 1, 1], corner: [1, 1, 1],
}
const DIR_PRESETS = {
  weight: [0, 0, -1], pushDown: [0, 0, -1], pullUp: [0, 0, 1],
  pushX: [-1, 0, 0], pullX: [1, 0, 0], pushY: [0, -1, 0], pullY: [0, 1, 0],
}

function colorFor(t) { // blue -> green -> yellow -> red
  const c = new THREE.Color()
  c.setHSL(Math.max(0, 0.66 - 0.66 * Math.min(1, t)), 0.9, 0.5)
  return c
}

export default function StressPanel({ file, meshSource, settings, sliceResult, sliceSettings, onOpen, onTestPart }) {
  const [mode, setMode] = useState('sliced')
  const [materialId, setMaterialId] = useState('petg')
  const [mat, setMat] = useState({ ...MATERIALS[0] })
  const [loadPreset, setLoadPreset] = useState('top')
  const [loadPoint, setLoadPoint] = useState(LOAD_PRESETS.top)
  const [dirPreset, setDirPreset] = useState('weight')
  const [loadDir, setLoadDir] = useState(DIR_PRESETS.weight)
  const [forceN, setForceN] = useState(50)
  const [fixed, setFixed] = useState('base')
  const [layerAxis, setLayerAxis] = useState(2)
  const [maxDim, setMaxDim] = useState(36)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(null)
  const [result, setResult] = useState(null)
  const [previous, setPrevious] = useState(null)
  const [error, setError] = useState('')
  const [heatMode, setHeatMode] = useState('fail')
  const [pickMode, setPickMode] = useState('load') // tap on model sets load|fixed point
  const [fixedPoint, setFixedPoint] = useState([0.5, 0.5, 0])
  const pickModeRef = useRef('load')
  pickModeRef.current = pickMode
  const previewRef = useRef(null)
  const previewScene = useRef(null)
  const workerRef = useRef(null)
  const canvasRef = useRef(null)
  const viewRef = useRef({ theta: 0.7, phi: 1.0, dist: 3.2 })

  const sliceCfg = (() => {
    const s = sliceSettings || settings
    let walls = s.wall_loops ?? 3, infill = s.sparse_infill_density ?? 15, layerHeight = s.layer_height ?? 0.2
    let source = sliceSettings ? 'settings used for current slice' : 'current settings (not sliced yet)'
    const g = sliceResult?.gcode
    if (g) { // Orca config footer in G-code wins when present
      const tail = g.slice(-200000)
      const w = tail.match(/wall_loops\s*=\s*(\d+)/), i = tail.match(/sparse_infill_density\s*=\s*([\d.]+)%?/), l = tail.match(/layer_height\s*=\s*([\d.]+)/)
      if (w) { walls = +w[1]; source = 'parsed from sliced G-code' }
      if (i) infill = +i[1]
      if (l) layerHeight = +l[1]
    }
    return { walls, infill, layerHeight, source }
  })()

  const run = () => {
    if (!file) { setError('Load a part with Open STL/3MF or Test part first (stress test needs the mesh file).'); return }
    setError(''); setRunning(true); setProgress({ stage: 'Starting…', pct: 0 })
    const worker = new Worker(new URL('./stressWorker.js', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.onmessage = (e) => {
      const m = e.data
      if (m.type === 'progress') setProgress(m)
      else if (m.type === 'error') { setError(m.message); setRunning(false); worker.terminate() }
      else if (m.type === 'done') {
        setPrevious(result)
        setResult({ ...m.summary, positions: m.positions, displacement: m.displacement,
          vonMises: m.vonMises, failIdx: m.failIdx, triangles: m.triangles, stride: m.stride,
          label: `${mode} · ${mat.name} · ${forceN}N ${dirPreset} @ ${loadPreset} · fixed ${fixed} · layer ${'XYZ'[layerAxis]}` })
        setRunning(false); setProgress(null); worker.terminate()
      }
    }
    worker.onerror = (e) => { setError(`Solver worker error: ${e.message || 'unknown'}`); setRunning(false) }
    const buffer = file.data.slice(0)
    worker.postMessage({
      name: file.name, buffer, maxDim,
      config: { material: mat, mode, slice: sliceCfg, loadPoint, loadDir, forceN, fixed, fixedPoint, layerAxis },
    }, [buffer])
  }
  const cancel = () => { workerRef.current?.terminate(); setRunning(false); setProgress(null); setError('Solve cancelled.') }

  // Model preview with tap-to-pick load/fixed point (before running).
  useEffect(() => {
    if (!file || !previewRef.current) return
    let dead = false, cleanup = null
    ;(async () => {
      let tris = parseMesh(file.name, file.data.slice(0))
      if (!tris && /\.3mf$/i.test(file.name)) tris = await parse3mf(file.data.slice(0))
      if (dead || !tris || !previewRef.current) return
      const { min, size } = meshBounds(tris)
      const triCount = tris.length / 9
      const stride = Math.max(1, Math.ceil(triCount / 60000))
      const posArr = new Float32Array(Math.ceil(triCount / stride) * 9)
      let w = 0
      for (let i = 0; i < triCount; i += stride) { posArr.set(tris.subarray(i * 9, i * 9 + 9), w); w += 9 }
      const canvas = previewRef.current
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: false })
      const scene = new THREE.Scene(); scene.background = new THREE.Color(0x111827)
      const camera = new THREE.PerspectiveCamera(45, canvas.clientWidth / canvas.clientHeight, 0.1, 5000)
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(posArr.subarray(0, w), 3))
      geo.computeVertexNormals()
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x60a5fa, flatShading: true, side: THREE.DoubleSide }))
      scene.add(mesh)
      scene.add(new THREE.AmbientLight(0xffffff, 0.7))
      const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(1, -1, 2); scene.add(dl)
      const R = Math.max(...size), center = new THREE.Vector3(min[0]+size[0]/2, min[1]+size[1]/2, min[2]+size[2]/2)
      const mk = (color) => { const m = new THREE.Mesh(new THREE.SphereGeometry(R * 0.035, 16, 12), new THREE.MeshBasicMaterial({ color })); scene.add(m); return m }
      const loadMarker = mk(0xef4444), fixedMarker = mk(0x22c55e)
      const place = (marker, frac) => marker.position.set(min[0]+frac[0]*size[0], min[1]+frac[1]*size[1], min[2]+frac[2]*size[2])
      const view = { theta: 0.7, phi: 1.0, dist: 3.2 }
      const draw = () => {
        camera.position.set(center.x + R*view.dist*Math.sin(view.phi)*Math.cos(view.theta),
          center.y + R*view.dist*Math.sin(view.phi)*Math.sin(view.theta), center.z + R*view.dist*Math.cos(view.phi))
        camera.up.set(0, 0, 1); camera.lookAt(center)
        renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
        renderer.render(scene, camera)
      }
      previewScene.current = { place, loadMarker, fixedMarker, draw }
      place(loadMarker, loadPoint); place(fixedMarker, fixedPoint); draw()
      let drag = null
      const down = (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 } }
      const move = (e) => {
        if (!drag) return
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y
        drag.moved += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY
        view.theta -= dx * 0.01; view.phi = Math.max(0.15, Math.min(2.9, view.phi - dy * 0.01)); draw()
      }
      const up = (e) => {
        if (drag && drag.moved < 8) { // tap: pick point on surface
          const rect = canvas.getBoundingClientRect()
          const ndc = new THREE.Vector2(((e.clientX-rect.left)/rect.width)*2-1, -((e.clientY-rect.top)/rect.height)*2+1)
          const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera)
          const hit = ray.intersectObject(mesh)[0]
          if (hit) {
            const frac = [0,1,2].map(a => Math.max(0, Math.min(1, (hit.point.getComponent(a) - min[a]) / size[a])))
            if (pickModeRef.current === 'fixed') { setFixedPoint(frac); setFixed('point') }
            else { setLoadPoint(frac); setLoadPreset('custom') }
          }
        }
        drag = null
      }
      canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move)
      canvas.addEventListener('pointerup', up)
      cleanup = () => { canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move)
        canvas.removeEventListener('pointerup', up); geo.dispose(); mesh.material.dispose(); renderer.dispose() }
    })()
    return () => { dead = true; cleanup?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  // Keep markers synced with sliders/presets/picks.
  useEffect(() => {
    const s = previewScene.current
    if (!s) return
    s.place(s.loadMarker, loadPoint); s.place(s.fixedMarker, fixedPoint); s.draw()
  }, [loadPoint, fixedPoint])

  // Heatmap render (instanced voxel boxes, drag orbit, tap = pick load point)
  useEffect(() => {
    if (!result || !canvasRef.current) return
    const canvas = canvasRef.current
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false })
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x111827)
    const camera = new THREE.PerspectiveCamera(45, canvas.clientWidth / canvas.clientHeight, 0.1, 5000)
    const { positions, failIdx, vonMises, displacement, voxelMm, origin, size } = result
    const N = failIdx.length
    const geo = new THREE.BoxGeometry(voxelMm * 0.92, voxelMm * 0.92, voxelMm * 0.92)
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial(), N)
    const dummy = new THREE.Object3D()
    let maxV = 0
    const vals = heatMode === 'fail' ? failIdx : vonMises
    for (let i = 0; i < N; i++) if (vals[i] > maxV) maxV = vals[i]
    const defScale = result.maxDeflectionMm > 0 ? Math.min(20, (0.08 * Math.max(...size)) / result.maxDeflectionMm) : 0
    for (let i = 0; i < N; i++) {
      dummy.position.set(
        positions[i*3] + displacement[i*3] * defScale,
        positions[i*3+1] + displacement[i*3+1] * defScale,
        positions[i*3+2] + displacement[i*3+2] * defScale)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, colorFor(maxV ? vals[i] / maxV : 0))
    }
    scene.add(mesh)
    const center = new THREE.Vector3(origin[0]+size[0]/2, origin[1]+size[1]/2, origin[2]+size[2]/2)
    const R = Math.max(...size)
    const draw = () => {
      const v = viewRef.current
      camera.position.set(
        center.x + R * v.dist * Math.sin(v.phi) * Math.cos(v.theta),
        center.y + R * v.dist * Math.sin(v.phi) * Math.sin(v.theta),
        center.z + R * v.dist * Math.cos(v.phi))
      camera.up.set(0, 0, 1); camera.lookAt(center)
      renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
      renderer.render(scene, camera)
    }
    draw()
    let drag = null
    const down = (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 } }
    const move = (e) => {
      if (!drag) return
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      drag.moved += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY
      viewRef.current.theta -= dx * 0.01
      viewRef.current.phi = Math.max(0.15, Math.min(2.9, viewRef.current.phi - dy * 0.01))
      draw()
    }
    const up = (e) => {
      if (drag && drag.moved < 6) { // tap: pick load point
        const rect = canvas.getBoundingClientRect()
        const ndc = new THREE.Vector2(((e.clientX-rect.left)/rect.width)*2-1, -((e.clientY-rect.top)/rect.height)*2+1)
        const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera)
        const hit = ray.intersectObject(mesh)[0]
        if (hit?.instanceId != null) {
          const i = hit.instanceId
          setLoadPoint([0,1,2].map(a => Math.max(0, Math.min(1, (positions[i*3+a]-origin[a]) / size[a]))))
          setLoadPreset('custom')
        }
      }
      drag = null
    }
    const wheel = (e) => { e.preventDefault(); viewRef.current.dist = Math.max(1.2, Math.min(8, viewRef.current.dist * (e.deltaY > 0 ? 1.1 : 0.9))); draw() }
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up); canvas.addEventListener('wheel', wheel, { passive: false })
    return () => { canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up); canvas.removeEventListener('wheel', wheel)
      geo.dispose(); mesh.material.dispose(); renderer.dispose() }
  }, [result, heatMode])

  const sf = result?.safetyFactor
  const verdict = !result ? '' : sf >= 2 ? '✓ Comfortable margin at this load (estimate).'
    : sf >= 1.25 ? '⚠ Marginal — small margin; more walls/infill or reorient before trusting it.'
    : sf >= 1 ? '⚠ Very close to estimated failure — redesign or strengthen.'
    : '✗ Estimated to fail at this load.'
  const delta = (a, b) => (a && b) ? `${((a/b-1)*100 >= 0 ? '+' : '')}${((a/b-1)*100).toFixed(0)}%` : '—'

  return (
    <div>
      <p className="hint">Simplified voxel-lattice estimate for comparing orientation / walls / infill — <strong>not certification</strong>. Calibrated vs analytic cantilever (deflection ~0–6%, stress ~6% at fine grid; coarse grid reads stiff). Load/fixed faces are bbox-based; tap the heatmap to move the load point.</p>
      {file
        ? <p className="hint">Mesh: <strong>{file.name}</strong>{meshSource ? ` (via ${meshSource})` : ''}. Viewer move/rotate/scale isn't reflected — solver uses the file as-is.</p>
        : (
          <div className="warnbox">
            <strong>No mesh yet — stress test needs the model file.</strong> Load one here, or via the viewer's toolbar / drag-drop (those are captured automatically now).
            <div className="actions">
              <button className="primary" onClick={onOpen}>📂 Open STL/3MF</button>
              <button onClick={onTestPart}>Test part</button>
            </div>
          </div>
        )}
      {file && (
        <div>
          <canvas ref={previewRef} className="stress-canvas" />
          <div className="actions">
            <button className={pickMode==='load'?'on':''} onClick={() => setPickMode('load')}>🔴 Tap sets load point</button>
            <button className={pickMode==='fixed'?'on':''} onClick={() => setPickMode('fixed')}>🟢 Tap sets fixed point</button>
          </div>
          <p className="hint">Drag to orbit · tap the part to place the {pickMode === 'load' ? 'red load' : 'green fixed'} point. Sliders below stay in sync.</p>
        </div>
      )}
      <div className="grid">
        <Field label="Part version">
          <select value={mode} onChange={e => setMode(e.target.value)}>
            <option value="sliced">Sliced (walls/infill counted)</option>
            <option value="raw">Raw solid</option>
          </select>
        </Field>
        <Field label="Material">
          <select value={materialId} onChange={e => { setMaterialId(e.target.value); setMat({ ...MATERIALS.find(m => m.id === e.target.value) }) }}>
            {MATERIALS.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
        <Field label="E modulus MPa"><input type="number" value={mat.E} onChange={e => setMat({ ...mat, E: +e.target.value })} /></Field>
        <Field label="Strength XY MPa"><input type="number" value={mat.strengthXY} onChange={e => setMat({ ...mat, strengthXY: +e.target.value })} /></Field>
        <Field label="Strength Z (layers) MPa"><input type="number" value={mat.strengthZ} onChange={e => setMat({ ...mat, strengthZ: +e.target.value })} /></Field>
        <Field label="Print layer normal">
          <select value={layerAxis} onChange={e => setLayerAxis(+e.target.value)}>
            <option value={2}>Z (flat on bed)</option><option value={0}>X (on side)</option><option value={1}>Y (on edge)</option>
          </select>
        </Field>
        <Field label="Load type">
          <select value={dirPreset} onChange={e => { setDirPreset(e.target.value); if (DIR_PRESETS[e.target.value]) setLoadDir(DIR_PRESETS[e.target.value]) }}>
            <option value="weight">Hanging weight (down)</option>
            <option value="pushDown">Push down</option><option value="pullUp">Pull up</option>
            <option value="pushX">Push −X</option><option value="pullX">Pull +X</option>
            <option value="pushY">Push −Y</option><option value="pullY">Pull +Y</option>
            <option value="custom">Custom direction</option>
          </select>
        </Field>
        <Field label="Load point">
          <select value={loadPreset} onChange={e => { setLoadPreset(e.target.value); if (LOAD_PRESETS[e.target.value]) setLoadPoint(LOAD_PRESETS[e.target.value]) }}>
            <option value="top">Top center</option><option value="tip">Tip / +X end</option>
            <option value="center">Center</option><option value="frontTop">Front top edge</option>
            <option value="corner">Top corner</option><option value="custom">Custom (tap heatmap / sliders)</option>
          </select>
        </Field>
        <Field label="Force N"><input type="number" min="0" value={forceN} onChange={e => setForceN(+e.target.value)} /></Field>
        <Field label="Force lb"><input type="number" min="0" step="0.1" value={(forceN/LB).toFixed(1)} onChange={e => setForceN(Math.round(+e.target.value*LB))} /></Field>
        <Field label="Fixed (held) face">
          <select value={fixed} onChange={e => setFixed(e.target.value)}>
            <option value="base">Base (bottom)</option><option value="corners">Base corners (mount-ish)</option>
            <option value="back">Back (−Y)</option><option value="front">Front (+Y)</option>
            <option value="left">Left end (−X)</option><option value="right">Right end (+X)</option>
            <option value="top">Top</option><option value="point">Tapped fixed point 🟢</option>
          </select>
        </Field>
        <Field label="Grid resolution">
          <select value={maxDim} onChange={e => setMaxDim(+e.target.value)}>
            <option value={24}>Coarse 24 (fast)</option>
            <option value={36}>Medium 36</option>
            <option value={48}>Fine 48 (slow)</option>
          </select>
        </Field>
      </div>
      {loadPreset === 'custom' && (
        <div className="grid">
          {['X','Y','Z'].map((a, i) => (
            <Field key={a} label={`Load point ${a} %`}>
              <input type="range" min="0" max="100" value={Math.round(loadPoint[i]*100)}
                onChange={e => { const p=[...loadPoint]; p[i]=+e.target.value/100; setLoadPoint(p) }} />
            </Field>
          ))}
        </div>
      )}
      {dirPreset === 'custom' && (
        <div className="grid">
          {['X','Y','Z'].map((a, i) => (
            <Field key={a} label={`Direction ${a}`}>
              <input type="number" step="0.1" value={loadDir[i]}
                onChange={e => { const d=[...loadDir]; d[i]=+e.target.value; setLoadDir(d) }} />
            </Field>
          ))}
        </div>
      )}
      {mode === 'sliced' && <p className="hint">Sliced model: {sliceCfg.walls} walls, {sliceCfg.infill}% infill, {sliceCfg.layerHeight}mm layers — {sliceCfg.source}. Shell voxels full density, interior scaled by infill; layer-normal tension checked vs Z strength.</p>}
      <div className="actions">
        {!running
          ? <button className="primary" disabled={!file} title={file ? '' : 'Load a model file first'} onClick={run}>▶ Run stress test</button>
          : <button className="danger" onClick={cancel}>Cancel solve</button>}
      </div>
      {!file && !running && <p className="hint">Run is disabled until a model file is loaded — use Open STL/3MF or Test part above.</p>}
      {running && progress && (
        <div className="progress"><div className="bar"><div style={{ width: `${progress.pct}%` }} /></div>
        <span>{progress.stage} {progress.pct}%</span></div>
      )}
      {error && <p className="notice">⚠ {error}</p>}
      {result && (
        <div>
          <canvas ref={canvasRef} className="stress-canvas" />
          <div className="actions">
            <button className={heatMode==='fail'?'on':''} onClick={() => setHeatMode('fail')}>Failure heat</button>
            <button className={heatMode==='vm'?'on':''} onClick={() => setHeatMode('vm')}>Stress heat</button>
          </div>
          <p className="hint">Drag to orbit · tap part to move load point · deflection exaggerated for display. Red = weakest.</p>
          <p className="stats">{verdict}</p>
          <ul>
            <li>Safety factor at {forceN}N ({(forceN/LB).toFixed(1)} lb): <strong>{sf === Infinity ? '∞' : sf.toFixed(2)}</strong></li>
            <li>Estimated failure load: <strong>{result.failureLoadN.toFixed(0)} N ({(result.failureLoadN/LB).toFixed(1)} lb)</strong></li>
            <li>Max deflection: <strong>{result.maxDeflectionMm.toFixed(2)} mm</strong> at [{result.maxDeflectionAt.map(v=>v.toFixed(0)).join(', ')}]</li>
            <li>Weakest spot: [{result.weakestAt.map(v=>v.toFixed(0)).join(', ')}] mm · peak stress ≈ {result.maxVonMisesMPa.toFixed(1)} MPa</li>
            <li>Grid {result.dims.join('×')} @ {result.voxelMm.toFixed(2)}mm voxels · {result.nodes.toLocaleString()} nodes · {result.iterations} iterations{result.stride > 1 ? ` · mesh decimated ×${result.stride} for solver` : ''}</li>
          </ul>
          {previous && (
            <div>
              <h3>Compare vs previous run</h3>
              <p className="hint">Previous: {previous.label}</p>
              <ul>
                <li>Safety factor {previous.safetyFactor.toFixed(2)} → {sf.toFixed(2)} ({delta(sf, previous.safetyFactor)})</li>
                <li>Failure load {previous.failureLoadN.toFixed(0)}N → {result.failureLoadN.toFixed(0)}N ({delta(result.failureLoadN, previous.failureLoadN)})</li>
                <li>Deflection {previous.maxDeflectionMm.toFixed(2)} → {result.maxDeflectionMm.toFixed(2)} mm ({delta(result.maxDeflectionMm, previous.maxDeflectionMm)})</li>
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>
}
