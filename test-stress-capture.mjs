import puppeteer from 'puppeteer-core'
const browser = await puppeteer.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome', headless: 'new',
  args: ['--no-sandbox','--disable-gpu','--use-gl=swiftshader','--enable-unsafe-swiftshader'] })
const page = await browser.newPage()
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
const errors = []
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', e => errors.push('PAGEERROR ' + e.message))
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle2', timeout: 120000 })
await new Promise(r => setTimeout(r, 4000))

// 1) Dead-end guard: Stress tab with no mesh -> Run disabled + Open button present
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Stress')?.click())
await new Promise(r => setTimeout(r, 500))
let body = await page.evaluate(() => document.body.innerText)
const runDisabled = await page.evaluate(() =>
  [...document.querySelectorAll('button')].find(b => b.textContent.includes('Run stress test'))?.disabled)
console.log('no-mesh: runDisabled =', runDisabled, '| guard text =', body.includes('No mesh yet'))

// 2) Viewer toolbar route: set file on the viewer's own hidden input (shadow DOM)
const inputHandle = await page.evaluateHandle(() => {
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { const hit = walk(el.shadowRoot); if (hit) return hit }
      if (el.tagName === 'INPUT' && el.type === 'file' && (el.dataset.testid === 'stl-input')) return el
    }
    return null
  }
  return walk(document)
})
console.log('viewer stl-input found =', !!inputHandle.asElement())
await inputHandle.asElement().uploadFile('/home/hatch/workspace/your_files/toy-tow-hitch/toy-tow-hitch.stl')
await new Promise(r => setTimeout(r, 4000))
body = await page.evaluate(() => document.body.innerText)
console.log('after viewer import: mesh captured =', body.includes('toy-tow-hitch.stl'), '| via viewer =', body.includes('viewer toolbar import'))
const runEnabled = await page.evaluate(() =>
  [...document.querySelectorAll('button')].find(b => b.textContent.includes('Run stress test'))?.disabled === false)
console.log('run enabled =', runEnabled)

// 2b) Tap-to-pick on model preview (center tap should set custom load point)
const canvasBox = await page.evaluate(() => {
  const c = document.querySelector('.stress-canvas')
  if (!c) return null
  c.scrollIntoView(); const r = c.getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
})
console.log('preview canvas =', !!canvasBox)
if (canvasBox) {
  let picked = false
  for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7]) for (const fy of [0.5, 0.4, 0.6, 0.35, 0.65]) {
    const box = await page.evaluate(() => { const r = document.querySelector('.stress-canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
    await page.mouse.click(box.x + box.w * fx, box.y + box.h * fy)
    await new Promise(r => setTimeout(r, 250))
    body = await page.evaluate(() => document.body.innerText)
    if (body.includes('Load point X %')) { picked = true; break }
  }
  console.log('tap pick -> custom sliders =', picked)
}

// 3) Run stress on captured mesh
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Run stress test'))?.click())
for (let i = 0; i < 45; i++) {
  await new Promise(r => setTimeout(r, 2000))
  body = await page.evaluate(() => document.body.innerText)
  if (body.includes('Safety factor')) break
}
console.log(body.split('\n').filter(l => /Safety|failure load|deflection|Weakest|Grid|Mesh:/.test(l)).join('\n'))
await page.screenshot({ path: '/tmp/slicer-stress-capture.png', fullPage: true })
console.log('errors', errors.slice(0, 8))
await browser.close()
process.exit(body.includes('Safety factor') && runDisabled && runEnabled ? 0 : 1)
