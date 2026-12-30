import puppeteer from 'puppeteer-core'
const browser = await puppeteer.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome', headless: 'new',
  args: ['--no-sandbox','--disable-gpu','--use-gl=swiftshader','--enable-unsafe-swiftshader'] })
const page = await browser.newPage()
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
const errors = []
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', e => errors.push('PAGEERROR ' + e.message))
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle2', timeout: 120000 })
const clickText = async (txt) => page.evaluate((t) => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes(t))
  if (b) { b.click(); return true } return false
}, txt)
await new Promise(r => setTimeout(r, 3000))
console.log('test part', await clickText('Test part'))
await new Promise(r => setTimeout(r, 3000))
console.log('stress tab', await clickText('Stress'))
await new Promise(r => setTimeout(r, 500))
console.log('run', await clickText('Run stress test'))
let body = ''
for (let i = 0; i < 45; i++) {
  await new Promise(r => setTimeout(r, 2000))
  body = await page.evaluate(() => document.body.innerText)
  if (body.includes('Safety factor')) break
  if (i % 5 === 0) console.log('waiting', i*2, 's')
}
console.log(body.split('\n').filter(l => /Safety|failure load|deflection|Weakest|Grid|margin|fail|close/.test(l)).join('\n'))
await page.screenshot({ path: '/tmp/slicer-stress.png', fullPage: true })
// Compare: run again (raw mode) via select change
await page.evaluate(() => {
  const sel = document.querySelectorAll('main select')[0]
  sel.value = 'raw'; sel.dispatchEvent(new Event('change', { bubbles: true }))
})
// React controlled select: use native setter trick
await page.evaluate(() => {
  const sel = document.querySelectorAll('main select')[0]
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
  setter.call(sel, 'raw'); sel.dispatchEvent(new Event('change', { bubbles: true }))
})
await new Promise(r => setTimeout(r, 500))
console.log('run2', await clickText('Run stress test'))
for (let i = 0; i < 45; i++) {
  await new Promise(r => setTimeout(r, 2000))
  body = await page.evaluate(() => document.body.innerText)
  if (body.includes('Compare vs previous')) break
}
console.log(body.split('\n').filter(l => /Compare|Previous|Safety factor|Failure load|Deflection/.test(l)).join('\n'))
console.log('errors', errors.slice(0, 8))
await browser.close()
process.exit(body.includes('Compare vs previous') ? 0 : 1)
