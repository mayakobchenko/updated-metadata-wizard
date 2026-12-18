// A value field of the Subjects step (age, weight, time since the previous time point) whose text is not a number is
// marked red; a number, also with a comma decimal separator, is not.
// Run: npx vite build && npx vite preview --port 4173 &  NODE_PATH=$(npm root -g) node tests/value-not-number.e2e.cjs
const { chromium } = require('playwright')
const fs = require('fs'); const os = require('os'); const path = require('path')
const base = 'http://localhost:4173'
const out = []; const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'}  ${n} ${x}`); console.log(out[out.length - 1]) }
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) })
process.on('unhandledRejection', (e) => { console.log('ERROR', String(e).slice(0, 400)); process.exit(1) })
;(async () => {
  const draft = {
    datasetVersionId: '1bd8c07c-18dc-46c2-a501-2dc1aef72205',
    experiments: { subjectschoice: 'Yes' },
    subjectMetadata: {
      subjects: [{ id: 1000, subjectID: 'm1', bioSex: '', species: '', handedness: '',
        states: [{ id: 1, ageCategory: '', subjectAttribute: [], disease: [], diseaseModel: [], age: 'P21', weight: '2,5' }] }],
      subjectGroups: [], tissueSamples: [], tissueCollections: [],
    },
  }
  const file = path.join(os.tmpdir(), 'draft-value-not-number.json'); fs.writeFileSync(file, JSON.stringify(draft))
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

  const age = page.locator('input[placeholder="value"]').nth(0)
  const weight = page.locator('input[placeholder="value"]').nth(1)
  const isRed = (input) => input.evaluate((el) => el.classList.contains('ant-input-status-error'))
  ok('the age "P21" is marked red', (await age.inputValue()) === 'P21' && await isRed(age), await age.inputValue())
  ok('the weight "2,5" is not marked red', (await weight.inputValue()) === '2,5' && !(await isRed(weight)))
  ok('it says what to enter', (await age.getAttribute('title')) === 'Please enter a number, for example 21 or 2.5')
  await age.fill('21'); await page.waitForTimeout(300)
  ok('the age "21" is not marked red', !(await isRed(age)))

  await browser.close()
  process.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0)
})()
