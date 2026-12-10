// Removing an entry that was loaded from the Knowledge Graph (one with a kgId) asks first and says it stays in the
// Knowledge Graph; removing a new entry, or a copy of a loaded one, does not ask.
// Run: npx vite build && npx vite preview --port 4173 &  NODE_PATH=$(npm root -g) node tests/kg-removal-warning.e2e.cjs
const { chromium } = require('playwright')
const fs = require('fs'); const os = require('os'); const path = require('path')
const base = 'http://localhost:4173'
const out = []; const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'}  ${n} ${x}`); console.log(out[out.length - 1]) }
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) })
process.on('unhandledRejection', (e) => { console.log('ERROR', String(e).slice(0, 400)); process.exit(1) })
const K = (n) => `https://kg.ebrains.eu/api/instances/${n}`
const state = (id, extra = {}) => ({ id, ageCategory: '', subjectAttribute: [], disease: [], diseaseModel: [], ...extra })
;(async () => {
  const draft = {
    datasetVersionId: '1bd8c07c-18dc-46c2-a501-2dc1aef72205',
    experiments: { subjectschoice: 'Yes' },
    subjectMetadata: {
      subjects: [
        { id: 1000, kgId: K('s1'), loadedStates: [{ kgId: K('a'), lookupLabel: 'm110 state' }, { kgId: K('b'), lookupLabel: 'm110 later' }],
          subjectID: 'm110', bioSex: '', species: '', handedness: '',
          states: [state(1, { kgId: K('a'), lookupLabel: 'm110 state' }), state(2, { kgId: K('b'), lookupLabel: 'm110 later' })] },
        { id: 2000, subjectID: 'fresh', bioSex: '', species: '', handedness: '', states: [state(3), state(4)] },
      ],
      subjectGroups: [], tissueSamples: [], tissueCollections: [],
    },
  }
  const file = path.join(os.tmpdir(), 'draft-kg-removal.json'); fs.writeFileSync(file, JSON.stringify(draft))
  const browser = await chromium.launch(); const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage()
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/auth/me') return route.fulfill(json({ active: true, user: { fullname: 'Maya K', email: 'm@x.no', username: 'maya' } }))
    if (u.pathname === '/api/drive/draft/info') return route.fulfill(json({ exists: false, library: true }))
    if (u.pathname === '/api/bucket/structure') return route.fulfill(json({ text: '/t\n', tree: '', formats: [], totals: { files: 1, size: '1 KB' }, summarySentence: '', checks: [] }))
    return route.fulfill(json({}))
  })
  await page.goto(base + '/?TicketNumber=4826029'); await page.waitForTimeout(2500)
  await page.locator('.ant-steps-item').nth(4).click({ force: true }); await page.waitForTimeout(1200)
  await page.locator('input[type=file]').first().setInputFiles(file); await page.waitForTimeout(800)
  await page.getByRole('button', { name: /Apply to form/ }).evaluate((el) => el.click()); await page.waitForTimeout(2000)

  const removeTimePoint = page.getByRole('button', { name: 'Remove time point' })
  const dialog = page.locator('.ant-modal-confirm')
  const subjectIds = async () => (await page.locator('input').evaluateAll(els => els.map(e => e.value))).filter(v => v === 'm110' || v === 'fresh')
  const before = await removeTimePoint.count()
  ok('each subject shows its second time point', before === 2, `found ${before} "Remove time point" buttons`)   // the first time point has no remove button

  await removeTimePoint.first().click(); await page.waitForTimeout(500)
  ok('removing a loaded time point asks first', await dialog.isVisible())
  const text = await dialog.innerText().catch(() => '')
  ok('the warning says it stays in the Knowledge Graph and the curator deletes it', /stays in the Knowledge Graph/.test(text) && /curator/.test(text), JSON.stringify(text.slice(0, 200)))
  await dialog.getByRole('button', { name: 'Keep' }).click(); await page.waitForTimeout(500)
  ok('"Keep" leaves the time point in the form', await removeTimePoint.count() === before)

  await removeTimePoint.first().click(); await page.waitForTimeout(500)
  await dialog.getByRole('button', { name: 'Remove' }).click(); await page.waitForTimeout(800)
  ok('"Remove" takes it out of the form', await removeTimePoint.count() === before - 1, `now ${await removeTimePoint.count()}`)

  await removeTimePoint.first().click(); await page.waitForTimeout(500)     // the time point of the new subject "fresh"
  ok('removing a new time point does not ask', !(await dialog.isVisible()) && await removeTimePoint.count() === 0)

  await page.getByRole('button', { name: 'Duplicate subject' }).first().click(); await page.waitForTimeout(800)
  ok('the loaded subject is duplicated', (await subjectIds()).filter(v => v === 'm110').length === 2)
  await page.getByRole('button', { name: 'Remove subject' }).nth(1).click(); await page.waitForTimeout(500)
  ok('removing the copy of a loaded subject does not ask', !(await dialog.isVisible()) && (await subjectIds()).filter(v => v === 'm110').length === 1)
  await page.getByRole('button', { name: 'Remove subject' }).first().click(); await page.waitForTimeout(500)
  ok('removing the loaded subject asks first', await dialog.isVisible() && /no longer linked to this dataset/.test(await dialog.innerText()))
  await page.screenshot({ path: path.join(os.tmpdir(), 'kg-removal-warning.png'), fullPage: false })
  await browser.close(); process.exit(out.some(r => r.startsWith('FAIL')) ? 1 : 0)
})()
