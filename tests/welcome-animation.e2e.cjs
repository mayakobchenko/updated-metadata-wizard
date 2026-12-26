// Browser test of the welcome screen animation (needs Playwright and `npx vite preview --port 4173` running).
// Run: NODE_PATH=$(npm root -g) node tests/welcome-animation.e2e.cjs      (pictures go to /tmp/welcome-*.png)
const { chromium } = require('playwright')
const results = []
const ok = (n, c, extra = '') => results.push(`${c ? 'PASS' : 'FAIL'}  ${n} ${extra}`)
;(async () => {
  const b = await chromium.launch()
  for (const [name, vp, reduced] of [['wide', { width: 1845, height: 890 }, false], ['laptop', { width: 1280, height: 720 }, false],
    ['tablet', { width: 820, height: 1100 }, false], ['phone', { width: 390, height: 800 }, false], ['still', { width: 1440, height: 800 }, true]]) {
    const ctx = await b.newContext({ viewport: vp, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const p = await ctx.newPage()
    const errors = []
    p.on('pageerror', e => errors.push(String(e)))
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await p.route('**/api/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ active: false }) }))
    await p.goto('http://localhost:4173/')
    const times = reduced ? [1500] : [1800, 4500, 8000]
    let prev = null, changed = false
    for (const t of times) {
      await p.waitForTimeout(t - (times[times.indexOf(t) - 1] || 0))
      const png = await p.screenshot({ path: `/tmp/welcome-${name}-${times.indexOf(t) + 1}.png` })
      if (prev && !prev.equals(png)) changed = true
      prev = png
    }
    ok(`${name}: no script errors`, errors.length === 0, errors.slice(0, 2).join(' | '))
    ok(`${name}: login card visible`, await p.locator('.welcome-card').isVisible())
    if (!reduced) ok(`${name}: the picture changes over time`, changed)
    else {
      const a = await p.screenshot(); await p.waitForTimeout(1500); const c = await p.screenshot()
      ok('reduced motion: the picture stays still', a.equals(c))
    }
    await ctx.close()
  }
  await b.close()
  console.log(results.join('\n')); process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0)
})()
