import puppeteer from 'puppeteer-core'
const browser = await puppeteer.launch({
  executablePath: '/opt/meta-chromium/chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message))
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle2', timeout: 120000 })
console.log('crossOriginIsolated', await page.evaluate(() => window.crossOriginIsolated))
await new Promise((r) => setTimeout(r, 3000))
const clickText = async (txt) => {
  const ok = await page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === t)
    if (b) { b.click(); return true } return false
  }, txt)
  console.log('click', txt, ok)
}
await clickText('Test part')
await new Promise((r) => setTimeout(r, 4000))
await page.screenshot({ path: '/tmp/slicer-prepare.png' })
await clickText('Slice')
let stats = ''
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 2000))
  stats = await page.evaluate(() => document.querySelector('.stats')?.textContent || '')
  const notice = await page.evaluate(() => document.querySelector('.notice')?.textContent || '')
  if (stats) { console.log('STATS', stats); break }
  if (i % 5 === 0) console.log('waiting', i * 2, 's notice:', notice)
}
await new Promise((r) => setTimeout(r, 2000))
await page.screenshot({ path: '/tmp/slicer-preview.png' })
console.log('notice', await page.evaluate(() => document.querySelector('.notice')?.textContent || ''))
console.log('download enabled', await page.evaluate(() => ![...document.querySelectorAll('button')].find((b) => b.textContent.includes('G-code'))?.disabled))
console.log('errors', errors.slice(0, 10))
await browser.close()
process.exit(stats ? 0 : 1)
