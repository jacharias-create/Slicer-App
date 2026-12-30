import { useEffect, useMemo, useRef, useState } from 'react'
import Viewport, { useSlicer } from 'three-slicer-viewer'
import { makeSlicerWorker } from 'three-slicer/client'
import { bundledCatalog } from 'three-slicer/settings'
import { PRINTERS } from './presets.js'
import { analyzeStl, suggestions } from './analyze.js'
import { testPartFile } from './testPart.js'
import { estimateSeconds, compactGcode, thinGcodeForPreview } from './gcode.js'
import StressPanel from './StressPanel.jsx'

const SEGMENT_CAP = 500000 // preview budget: above this, 3D preview is guarded/thinned (phone WebGL)

// Module-level: useSlicer is a hook, identity must not change between renders.
const slicer = (deps) => useSlicer({ ...deps, makeWorker: makeSlicerWorker })

const LS_SETTINGS = 'slicer.settings.v1'
const LS_PRESETS = 'slicer.presets.v1'
const LS_PRINTER = 'slicer.printer.v1'

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback } catch { return fallback }
}

const fmtTime = (s) => {
  if (!s && s !== 0) return '—'
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

export default function App() {
  const [printerId, setPrinterId] = useState(() => load(LS_PRINTER, 'neptune4'))
  const [settings, setSettings] = useState(() => { const s = load(LS_SETTINGS, PRINTERS[0].settings); const m = s.support_style === 'tree_strong' ? { ...s, support_style: 'default' } : s
    return m.enable_arc_fitting == null ? { ...m, enable_arc_fitting: 1 } : m })
  const [savedPresets, setSavedPresets] = useState(() => load(LS_PRESETS, []))
  const [tab, setTab] = useState('settings')
  const [file, setFile] = useState(null)          // {name, data:ArrayBuffer} | File
  const [stressFile, setStressFile] = useState(null) // mesh bytes for stress tab (any import route)
  const [stressSource, setStressSource] = useState('')
  const [mountKey, setMountKey] = useState(0)     // remount viewer to import / cancel
  const [sliceToken, setSliceToken] = useState(0)
  const [slicing, setSlicing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [rate, setRate] = useState(0)
  const [result, setResult] = useState(null)      // {stats, gcode, throughput}
  const [sliceSettings, setSliceSettings] = useState(null) // settings snapshot at slice time
  const [notice, setNotice] = useState('')
  const [analysis, setAnalysis] = useState(null)
  const [presetName, setPresetName] = useState('')
  const fileInput = useRef(null)
  const [kernel, setKernel] = useState({ state: 'loading', pct: 0 }) // loading|ready|error
  const [objectCount, setObjectCount] = useState(0)
  const kernelTimer = useRef(null)
  const [bigMeshWarn, setBigMeshWarn] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [staleFor, setStaleFor] = useState(0)
  const sliceStart = useRef(0)
  const [previewMode, setPreviewMode] = useState('viewer') // viewer|guarded|thinned
  const [previewCrashed, setPreviewCrashed] = useState(false)
  const [thinInfo, setThinInfo] = useState(null)
  const [thinnedGcode, setThinnedGcode] = useState(null)
  const viewportRef = useRef(null)
  const lastProgress = useRef({ value: 0, at: 0 })

  useEffect(() => { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)) }, [settings])
  useEffect(() => { localStorage.setItem(LS_PRESETS, JSON.stringify(savedPresets)) }, [savedPresets])
  useEffect(() => { localStorage.setItem(LS_PRINTER, JSON.stringify(printerId)) }, [printerId])

  useEffect(() => {
    if (!slicing) { setElapsed(0); setStaleFor(0); return }
    sliceStart.current = Date.now()
    lastProgress.current = { value: 0, at: Date.now() }
    const iv = setInterval(() => {
      setElapsed(Math.round((Date.now() - sliceStart.current) / 1000))
      setStaleFor(Math.round((Date.now() - lastProgress.current.at) / 1000))
    }, 1000)
    return () => clearInterval(iv)
  }, [slicing])

  const printer = PRINTERS.find((p) => p.id === printerId) || PRINTERS[0]
  const bed = useMemo(() => {
    const pa = settings.printable_area || [[0, 0], [230, 230]]
    const xs = pa.map((p) => p[0]), ys = pa.map((p) => p[1])
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
  }, [settings.printable_area])

  const applyPrinter = (id) => {
    const p = PRINTERS.find((x) => x.id === id)
    if (!p) return
    setPrinterId(id)
    setSettings(p.settings)
    setResult(null)
    setNotice(`${p.name} loaded — ${p.note}`)
  }

  const importFile = async (f) => {
    if (!f) return
    const buf = await f.arrayBuffer()
    setFile({ name: f.name, data: buf })
    setStressFile({ name: f.name, data: buf }); setStressSource('Open STL/3MF')
    setAnalysis(/\.stl$/i.test(f.name) ? analyzeStl(buf) : null)
    setResult(null); setPreviewMode('viewer'); setPreviewCrashed(false); setThinInfo(null); setThinnedGcode(null)
    setObjectCount(0); setKernel({ state: 'loading', pct: 0 }); setMountKey((k) => k + 1)
    setNotice(`Loaded ${f.name}. Place it on the plate, then Slice.`)
  }

  const loadTestPart = async () => {
    const f = testPartFile()
    const buf = await f.arrayBuffer()
    setFile({ name: f.name, data: buf })
    setStressFile({ name: f.name, data: buf }); setStressSource('Test part')
    setAnalysis(analyzeStl(buf))
    setResult(null); setPreviewMode('viewer'); setPreviewCrashed(false); setThinInfo(null); setThinnedGcode(null)
    setObjectCount(0); setKernel({ state: 'loading', pct: 0 }); setMountKey((k) => k + 1)
    setNotice('Calibration part loaded (plate + tower + wedge). Tap Slice.')
  }

  // Kernel load watchdog: if no ready signal within 60s of mount/retry, offer retry.
  useEffect(() => {
    if (kernel.state !== 'loading') return
    clearTimeout(kernelTimer.current)
    kernelTimer.current = setTimeout(() => {
      setKernel((k) => (k.state === 'loading' ? { state: 'error', pct: k.pct } : k))
    }, 60000)
    return () => clearTimeout(kernelTimer.current)
  }, [kernel.state, mountKey])

  const onEvent = (e) => {
    if (e.type === 'slicing') { setSlicing(e.value); if (!e.value) { setProgress(0); setRate(0) } }
    else if (e.type === 'progress') { setProgress(e.value); if (Math.abs(e.value - lastProgress.current.value) > 0.001) lastProgress.current = { value: e.value, at: Date.now() } }
    else if (e.type === 'sliceRate') setRate(e.value)
    else if (e.type === 'objects') setObjectCount(Array.isArray(e.value) ? e.value.length : 0)
    else if (e.type === 'error') {
      setNotice(`⚠ ${e.value}`)
      if (/kernel|worker|wasm|memory/i.test(String(e.value))) setKernel((k) => ({ state: 'error', pct: k.pct }))
    }
    else if (e.type === 'notice') setNotice(e.value)
    else if (e.type === 'kernelLoad') {
      // Viewer sends fraction while loading, then null when warm/ready.
      // Previously null was ignored, leaving "Loading… 100%" stuck forever.
      if (e.value == null) setKernel({ state: 'ready', pct: 100 })
      else setKernel({ state: 'loading', pct: Math.round(e.value * 100) })
    }
  }

  const retryKernel = () => {
    setKernel({ state: 'loading', pct: 0 })
    setMountKey((k) => k + 1)
    setNotice('Reloading slicing kernel…')
  }

  const download = () => {
    if (!result?.gcode) return
    const base = (file?.name || 'plate').replace(/\.(stl|3mf|obj)$/i, '')
    const blob = new Blob([compactGcode(result.gcode)], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${base}.gcode`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }

  const cancel = () => {
    // Remounting the viewer kills the worker slice and re-imports the file.
    setObjectCount(0); setKernel({ state: 'loading', pct: 0 }); setMountKey((k) => k + 1)
    setSlicing(false); setProgress(0); setRate(0); setPreviewMode('viewer'); setPreviewCrashed(false)
    setNotice('Slice cancelled.')
  }

  // WebGL context loss (phone GPU OOM on huge previews): keep result/download,
  // offer restore with a thinned preview instead of a white canvas.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onLost = (e) => { e.preventDefault(); setPreviewCrashed(true) }
    el.addEventListener('webglcontextlost', onLost, true)
    return () => el.removeEventListener('webglcontextlost', onLost, true)
  }, [previewMode, mountKey])

  // Capture mesh bytes from the viewer's OWN import routes (toolbar STL/Add
  // buttons, File > Open, drag-drop). The viewer API exposes no geometry and
  // renders in shadow DOM (event.target is retargeted to the host), but a
  // capture-phase listener on the container sees the real file input via
  // composedPath() before the viewer clears it. Without this, stress tab was
  // a dead end for viewer-loaded models (Jake, 2026-12-30).
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const MODEL_RE = /\.(stl|3mf|obj)$/i // formats the stress solver can parse
    const capture = async (files, route) => {
      const list = [...(files || [])]
      const f = list.find((x) => MODEL_RE.test(x.name))
      if (!f) return
      if (f.size > 64 * 1024 * 1024) { setNotice(`⚠ ${f.name} is over 64MB — stress test can't hold it in memory.`); return }
      try {
        const buf = await f.arrayBuffer()
        setStressFile({ name: f.name, data: buf })
        setStressSource(route)
        if (list.length > 1) setNotice(`Stress test will use ${f.name} (first model file).`)
      } catch { /* viewer still has it; stress tab will say mesh missing */ }
    }
    const onChange = (e) => {
      const input = (e.composedPath?.() || []).find((n) => n?.tagName === 'INPUT' && n.type === 'file')
      if (input?.files?.length) capture(input.files, 'viewer toolbar import')
    }
    const onDrop = (e) => { if (e.dataTransfer?.files?.length) capture(e.dataTransfer.files, 'drag & drop') }
    // The change event does NOT cross the viewer's shadow boundary to outside
    // listeners (verified headless), so attach inside every shadow root in
    // the viewport, and re-scan on DOM changes (viewer remounts on cancel /
    // preview restore create fresh shadow hosts).
    const wired = new WeakSet()
    const wire = (root) => {
      if (!root) return
      if (!wired.has(root)) {
        wired.add(root)
        root.addEventListener?.('change', onChange, true)
        root.addEventListener?.('drop', onDrop, true)
      }
      root.querySelectorAll?.('*').forEach((n) => { if (n.shadowRoot) wire(n.shadowRoot) })
    }
    wire(el)
    const mo = new MutationObserver(() => wire(el))
    mo.observe(el, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [])

  const showThinnedPreview = () => {
    if (!result?.gcode) return
    const t = thinGcodeForPreview(result.gcode, 450000)
    setThinInfo(t); setThinnedGcode(t.gcode); setPreviewCrashed(false)
    setPreviewMode('thinned'); setKernel({ state: 'loading', pct: 0 }); setMountKey((k) => k + 1)
  }
  const backToPrepare = () => {
    setPreviewMode('viewer'); setPreviewCrashed(false); setThinnedGcode(null)
    setObjectCount(0); setKernel({ state: 'loading', pct: 0 }); setMountKey((k) => k + 1)
  }

  const triangles = analysis?.triangles || 0
  const treeSupports = settings.enable_support && settings.support_type === 'tree(auto)'
  const startSlice = (force = false) => {
    if (!force && triangles > 300000 && treeSupports) { setBigMeshWarn(true); return }
    setBigMeshWarn(false)
    setSliceToken((t) => t + 1)
  }
  const stage = progress < 0.355 ? 'Contours + toolpaths (pass 1)'
    : progress < 0.865 ? 'Generating supports — % is an estimate and can sit at 84% while it works'
    : 'Writing G-code layers'
  const set = (key, value) => setSettings((s) => ({ ...s, [key]: value }))
  const setArr = (key, value) => setSettings((s) => ({ ...s, [key]: [value] }))
  const num = (key, d) => (Array.isArray(settings[key]) ? settings[key][0] : settings[key]) ?? d

  const stats = result?.stats
  const grams = stats?.filament_mm
    ? (stats.filament_mm * Math.PI * Math.pow((num('filament_diameter', 1.75)) / 2, 2) * (num('filament_density', 1.27)) / 1000)
    : null

  const tips = suggestions(analysis, settings, bed)
  const copyPrompt = async () => {
    const text = `Help me tune this 3D print slice.\nPrinter: ${printer.name}\nPart: ${file?.name || '(none loaded)'}${analysis ? `, ${analysis.size.map((v) => v.toFixed(1)).join('×')}mm, overhang ${analysis.overhangPct.toFixed(1)}%` : ''}\nSettings: ${JSON.stringify(settings)}\n${stats ? `Result: ${stats.layers} layers, est ${fmtTime(estimateSeconds(stats, result?.gcode, settings)?.seconds)}, ${grams?.toFixed(1)}g\n` : ''}What would you change for strength / quality / speed, and why?`
    try { await navigator.clipboard.writeText(text); setNotice('Prompt copied — paste it to Muse.') }
    catch { setNotice('Clipboard blocked here — long-press to copy from a desktop browser instead.') }
  }

  return (
    <div className="app">
      <header>
        <div>
          <h1>Slicer</h1>
          <span className="sub">free · in-browser Orca kernel · v1</span>
        </div>
        <select aria-label="Printer" value={printerId} onChange={(e) => applyPrinter(e.target.value)}>
          {PRINTERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </header>

      <div className="viewport" ref={viewportRef}>
        {previewMode === 'guarded' || previewCrashed ? (
          <div className="preview-guard">
            <strong>{previewCrashed ? 'Preview crashed (graphics memory) — your slice is safe.' : 'Slice done — 3D preview paused to protect your phone.'}</strong>
            <p>{stats?.path_segments ? `${stats.path_segments.toLocaleString()} toolpath segments is a lot for phone graphics. ` : ''}G-code download below works either way. Restore shows a thinned preview (display only — download stays full detail).</p>
            <div className="actions">
              <button className="primary" onClick={showThinnedPreview}>Restore thinned preview</button>
              <button onClick={backToPrepare}>Back to prepare</button>
            </div>
          </div>
        ) : (
        <Viewport
          key={mountKey}
          slicer={slicer}
          catalog={bundledCatalog}
          settings={settings}
          setSettings={setSettings}
          files={previewMode === 'thinned' ? undefined : (file ? [file] : undefined)}
          gcode={previewMode === 'thinned' ? thinnedGcode : undefined}
          sliceRequest={sliceToken}
          onEvent={onEvent}
          onSliced={(r) => {
            setResult(r); setSliceSettings(settings)
            const segs = r.stats?.path_segments || 0
            if (segs > SEGMENT_CAP) { setPreviewMode('guarded'); setNotice(`Sliced (${segs.toLocaleString()} segments). Preview guarded — download is ready, or restore a thinned preview.`) }
            else setNotice('Sliced. Scrub layers in Preview, then download G-code.')
          }}
          panels={{ sidebar: false }}
        />
        )}
      </div>
      {previewMode === 'thinned' && thinInfo && (
        <p className="notice">Preview thinned for display: {thinInfo.kept.toLocaleString()} of {thinInfo.total.toLocaleString()} segments shown. Downloaded G-code is full detail. <button onClick={backToPrepare}>Back to prepare</button></p>
      )}

      <div className="actions">
        <button onClick={() => fileInput.current?.click()}>📂 Open STL/3MF</button>
        <input ref={fileInput} type="file" accept=".stl,.3mf,.obj,.amf,.ply" hidden
          onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = '' }} />
        <button onClick={loadTestPart}>Test part</button>
        {!slicing
          ? <button className="primary" disabled={!(file || objectCount > 0) || kernel.state === 'error' || previewMode !== 'viewer' || previewCrashed} onClick={() => startSlice()}>Slice</button>
          : <button className="danger" onClick={cancel}>Cancel</button>}
        <button disabled={!result?.gcode} onClick={download}>⬇ G-code</button>
      </div>

      {slicing && (
        <div className="progress">
          <div className="bar"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          <span>Slicing… {Math.round(progress * 100)}% · {stage} · {elapsed}s elapsed{rate ? ` · ${rate.toFixed(0)} layers/s` : ''}</span>
        </div>
      )}
      {slicing && staleFor >= 45 && (
        <div className="warnbox">
          <strong>No progress change for {staleFor}s.</strong> Tree-support generation on big meshes can grind for minutes in-browser (it saturates at 84%). You can keep waiting, or cancel and retry with normal supports — much faster on large parts.
          <div className="actions">
            <button onClick={() => { cancel(); setSettings((s) => ({ ...s, enable_support: 1, support_type: 'normal(auto)', support_style: 'grid' })); setNotice('Switched to normal supports — tap Slice to retry.') }}>Cancel &amp; switch to normal supports</button>
            <button onClick={() => { lastProgress.current.at = Date.now(); setStaleFor(0) }}>Keep waiting</button>
          </div>
        </div>
      )}
      {bigMeshWarn && !slicing && (
        <div className="warnbox">
          <strong>Big mesh: {triangles.toLocaleString()} triangles.</strong> Tree supports on meshes this size can take minutes in-browser and appear stuck at 84% (support phase). Normal supports sliced this class of part far faster in testing. For a production print, server-side slicing via Muse (desktop Orca, tree-strong, preview embed) is still the best route — send Muse the file.
          <div className="actions">
            <button className="primary" onClick={() => { setSettings((s) => ({ ...s, enable_support: 1, support_type: 'normal(auto)', support_style: 'grid' })); setBigMeshWarn(false); setTimeout(() => setSliceToken((t) => t + 1), 50) }}>Slice with normal supports</button>
            <button onClick={() => startSlice(true)}>Continue with tree</button>
            <button onClick={() => setBigMeshWarn(false)}>Not now</button>
          </div>
        </div>
      )}
      <p className="kernel" role="status">
        {kernel.state === 'ready' && '✓ Slicing kernel ready'}
        {kernel.state === 'loading' && `Loading slicing kernel… ${kernel.pct}%`}
        {kernel.state === 'error' && <>⚠ Slicing kernel didn't finish loading. <button onClick={retryKernel}>Retry kernel</button></>}
      </p>
      {notice && <p className="notice">{notice}</p>}
      {stats && (
        <p className="stats">
          {stats.layers} layers · est {(() => { const e = estimateSeconds(stats, result.gcode, settings); return e ? `${e.approx ? '~' : ''}${fmtTime(e.seconds)}` : '—' })()} · {grams != null ? `${grams.toFixed(1)}g` : ''}{stats.path_segments ? ` · ${stats.path_segments.toLocaleString()} segments` : ''}
          {result.throughput ? ` · sliced in ${(result.throughput.ms / 1000).toFixed(1)}s` : ''}
          {stats.over_bed_model ? ' · ⚠ model extends beyond bed' : ''}
        </p>
      )}

      <nav className="tabs">
        {[['settings', 'Settings'], ['stress', 'Stress'], ['presets', 'Presets'], ['tips', 'Tips / AI'], ['status', 'Status']].map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>

      <main>
        {tab === 'settings' && (
          <div className="grid">
            <Field label="Nozzle °C"><input type="number" value={num('nozzle_temperature', 255)} onChange={(e) => { setArr('nozzle_temperature', +e.target.value); setArr('nozzle_temperature_initial_layer', +e.target.value) }} /></Field>
            <Field label="Bed °C"><input type="number" value={num('textured_plate_temp', 80)} onChange={(e) => { setArr('textured_plate_temp', +e.target.value); setArr('textured_plate_temp_initial_layer', +e.target.value); setArr('hot_plate_temp', +e.target.value) }} /></Field>
            <Field label="Layer height mm"><input type="number" step="0.04" min="0.08" max="0.32" value={num('layer_height', 0.2)} onChange={(e) => { set('layer_height', +e.target.value); set('initial_layer_print_height', +e.target.value) }} /></Field>
            <Field label="Walls"><input type="number" min="1" max="10" value={num('wall_loops', 3)} onChange={(e) => set('wall_loops', +e.target.value)} /></Field>
            <Field label="Infill %"><input type="number" min="0" max="100" value={num('sparse_infill_density', 15)} onChange={(e) => set('sparse_infill_density', +e.target.value)} /></Field>
            <Field label="Infill pattern">
              <select value={settings.sparse_infill_pattern || 'gyroid'} onChange={(e) => set('sparse_infill_pattern', e.target.value)}>
                {['gyroid', 'grid', 'rectilinear', 'triangles', 'honeycomb', 'cubic', 'concentric', 'zigzag'].map((p) => <option key={p}>{p}</option>)}
              </select>
            </Field>
            <Field label="Supports">
              <select value={!settings.enable_support ? 'off' : (settings.support_type === 'tree(auto)' ? 'tree' : 'normal')}
                onChange={(e) => {
                  if (e.target.value === 'off') set('enable_support', 0)
                  else if (e.target.value === 'tree') setSettings((s) => ({ ...s, enable_support: 1, support_type: 'tree(auto)', support_style: 'default' }))
                  else setSettings((s) => ({ ...s, enable_support: 1, support_type: 'normal(auto)', support_style: 'grid' }))
                }}>
                <option value="tree">Tree</option><option value="normal">Normal/grid</option><option value="off">Off</option>
              </select>
            </Field>
            <Field label="Support top Z mm"><input type="number" step="0.02" value={num('support_top_z_distance', 0.28)} onChange={(e) => set('support_top_z_distance', +e.target.value)} /></Field>
            <Field label="Interface layers"><input type="number" min="0" max="6" value={num('support_interface_top_layers', 3)} onChange={(e) => set('support_interface_top_layers', +e.target.value)} /></Field>
            <Field label="Interface spacing mm"><input type="number" step="0.05" value={num('support_interface_spacing', 0.25)} onChange={(e) => set('support_interface_spacing', +e.target.value)} /></Field>
            <Field label="Brim mm"><input type="number" min="0" max="20" value={num('brim_width', 5)} onChange={(e) => set('brim_width', +e.target.value)} /></Field>
            <Field label="Brim gap mm"><input type="number" step="0.1" value={num('brim_object_gap', 0.4)} onChange={(e) => set('brim_object_gap', +e.target.value)} /></Field>
            <Field label="Arc fitting (smaller G-code)">
              <select value={settings.enable_arc_fitting ? 'on' : 'off'} onChange={(e) => set('enable_arc_fitting', e.target.value === 'on' ? 1 : 0)}>
                <option value="on">On</option><option value="off">Off</option>
              </select>
            </Field>
            <Field label="Seam">
              <select value={settings.seam_position || 'aligned'} onChange={(e) => set('seam_position', e.target.value)}>
                {['aligned', 'back', 'nearest', 'random'].map((p) => <option key={p}>{p}</option>)}
              </select>
            </Field>
            <Field label="Outer wall mm/s"><input type="number" value={num('outer_wall_speed', 60)} onChange={(e) => set('outer_wall_speed', +e.target.value)} /></Field>
            <Field label="Inner wall mm/s"><input type="number" value={num('inner_wall_speed', 80)} onChange={(e) => set('inner_wall_speed', +e.target.value)} /></Field>
            <Field label="Infill mm/s"><input type="number" value={num('sparse_infill_speed', 100)} onChange={(e) => set('sparse_infill_speed', +e.target.value)} /></Field>
            <Field label="First layer mm/s"><input type="number" value={num('initial_layer_speed', 30)} onChange={(e) => set('initial_layer_speed', +e.target.value)} /></Field>
            <Field label="Fan %"><input type="number" min="0" max="100" value={num('fan_max_speed', 50)} onChange={(e) => { setArr('fan_max_speed', +e.target.value); setArr('fan_min_speed', +e.target.value) }} /></Field>
            <Field label="Retraction mm"><input type="number" step="0.1" value={num('retraction_length', 0.5)} onChange={(e) => setArr('retraction_length', +e.target.value)} /></Field>
            <Field label="Retract speed mm/s"><input type="number" value={num('retraction_speed', 40)} onChange={(e) => setArr('retraction_speed', +e.target.value)} /></Field>
            <Field label="Pressure advance"><input type="number" step="0.01" value={num('pressure_advance', 0.05)} onChange={(e) => { setArr('pressure_advance', +e.target.value); setArr('enable_pressure_advance', +e.target.value > 0 ? 1 : 0) }} /></Field>
            <Field label="Flow ratio"><input type="number" step="0.01" value={num('filament_flow_ratio', 0.98)} onChange={(e) => setArr('filament_flow_ratio', +e.target.value)} /></Field>
          </div>
        )}

        {tab === 'stress' && <StressPanel file={stressFile || file} meshSource={stressSource} settings={settings} sliceResult={result} sliceSettings={sliceSettings} onOpen={() => fileInput.current?.click()} onTestPart={loadTestPart} />}

        {tab === 'presets' && (
          <div>
            <p className="hint">Printer presets set bed, temps and process together. Your edits auto-save on this device.</p>
            {PRINTERS.map((p) => (
              <button key={p.id} className="row" onClick={() => applyPrinter(p.id)}>
                <strong>{p.name}</strong><span>{p.note}</span>
              </button>
            ))}
            <h3>Saved presets</h3>
            {savedPresets.length === 0 && <p className="hint">None yet — tune settings, name it, save.</p>}
            {savedPresets.map((p, i) => (
              <div key={i} className="row">
                <button className="grow" onClick={() => { setSettings(p.settings); setResult(null); setNotice(`Preset “${p.name}” loaded.`) }}><strong>{p.name}</strong></button>
                <button onClick={() => setSavedPresets(savedPresets.filter((_, j) => j !== i))}>Delete</button>
              </div>
            ))}
            <div className="row">
              <input className="grow" placeholder="Preset name" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
              <button disabled={!presetName.trim()} onClick={() => { setSavedPresets([...savedPresets, { name: presetName.trim(), settings }]); setPresetName('') }}>Save current</button>
            </div>
          </div>
        )}

        {tab === 'tips' && (
          <div>
            <h3>Local suggestions (rule-based, offline)</h3>
            <ul>{tips.map((t, i) => <li key={i}>{t}</li>)}</ul>
            <h3>Ask Muse</h3>
            <p className="hint">Free AI route: copy a prompt with your part + settings and paste it to Muse. No account, no paid tier in this app.</p>
            <button className="primary big" onClick={copyPrompt}>Copy Muse prompt</button>
          </div>
        )}

        {tab === 'status' && (
          <div>
            <h3>Honest status</h3>
            <ul>
              <li><strong>Implemented:</strong> real OrcaSlicer WASM kernel slicing in-browser (three-slicer), STL/3MF/OBJ import, plate placement, multi-printer presets, editable basics, tree/normal supports, layer preview with feature colors, G-code download, local preset saving, PWA offline cache, stress testing (voxel-lattice estimate: push/pull/weight, raw + sliced walls/infill, material presets, heatmap, safety factor, compare runs).</li>
              <li><strong>Partial:</strong> support painting exists in the viewer brush tools but is untested by us on phone; geometry tips analyze binary STL only; cancel restarts the viewer; no COLPIC preview embed yet (Neptune screen preview needs the server-side step). Stress test is a simplified estimate (bbox load/fixed faces, 3MF component transforms not applied, viewer move/rotate/scale not reflected in the captured mesh) — compare orientations/settings, don't certify parts with it.</li>
              <li><strong>Planned:</strong> weak-layer analyzer migration from Mobile CAD, send-to-slicer from Mobile CAD, server-side Orca fallback for huge plates.</li>
            </ul>
            <h3>License</h3>
            <p className="hint">Slicing kernel: three-slicer (AGPL-3.0-or-later), derived from OrcaSlicer. Viewer: three-slicer-viewer (MIT). This app is AGPL-3.0-or-later; source must be offered to users — repo link goes here once published. Free, no paid options, no personal data collected.</p>
          </div>
        )}
      </main>
    </div>
  )
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>
}
