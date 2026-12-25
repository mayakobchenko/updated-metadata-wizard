// Prefill of the Subjects step from a CSV file: preview with the problems, import into groups, add again (existing IDs are skipped).
// Run: npx vite preview --port 4173 &  NODE_PATH=$(npm root -g) node tests/subjects-file-import.e2e.cjs
const { chromium } = require('playwright')
const fs = require('fs'); const os = require('os'); const path = require('path')
const base = 'http://localhost:4173'
const out = []; const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'}  ${n} ${x}`); console.log(out[out.length - 1]) }
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) })
process.on('unhandledRejection', (e) => { console.log('ERROR', String(e).slice(0, 400)); process.exit(1) })
const N = (names, extra = {}) => names.map(n => ({ identifier: `id-${n}`, name: n, definition: n, ...extra }))
const lists = {
  sex: { biosex: N(['male', 'female']) }, species: { species: N(['Homo sapiens']) }, handedness: { handedness: N(['right handedness', 'left handedness']) },
  agecategory: { age_cat: N(['adult', 'late adult']) }, disease: { disease: N(['stroke']) }, diseasemodel: { diseaseModel: [] }, strain: { strain: [] },
  subjectattribute: { subjectAttribute: N(['alive']) }, units: { units: N(['year', 'month', 'week', 'gram', 'kilogram']) },
}
;(async () => {
  const draft = { datasetVersionId: '1bd8c07c-18dc-46c2-a501-2dc1aef72205', experiments: { subjectschoice: 'Yes' }, subjectMetadata: { subjects: [], subjectGroups: [], tissueSamples: [], tissueCollections: [] } }
  const draftFile = path.join(os.tmpdir(), 'draft-empty.json'); fs.writeFileSync(draftFile, JSON.stringify(draft))
  const csv1 = path.join(os.tmpdir(), 'subjects1.csv')
  fs.writeFileSync(csv1, '\uFEFFsubject_id;group;TP;sex;species;age;age_unit;age_category;pathology;attribute\n' +
    'sub-001;controls;1;male;Homo sapiens;34;year;adult;;alive\n' +
    'sub-001;controls;2;male;Homo sapiens;35;year;adult;;alive\n' +
    'sub-002;patients;1;female;Homo sapiens;67;year;late adult;stroke;alive\n' +
    'sub-003;patients;1;unknown;Homo sapiens;23-64;;adult;;alive\n')
  const browser = await chromium.launch(); const page = await (await browser.newContext({ viewport: { width: 1500, height: 1100 } })).newPage()
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname === '/api/auth/me') return route.fulfill(json({ active: true, user: { fullname: 'Maya K', email: 'm@x.no', username: 'maya' } }))
    if (u.pathname === '/api/drive/draft/info') return route.fulfill(json({ exists: false, library: true }))
    if (u.pathname === '/api/bucket/structure') return route.fulfill(json({ text: '/t\n', tree: '', formats: [], totals: { files: 1, size: '1 KB' }, summarySentence: '', checks: [] }))
    const m = u.pathname.match(/^\/api\/subjects\/(\w+)$/)
    if (m && lists[m[1]]) return route.fulfill(json(lists[m[1]]))
    return route.fulfill(json({}))
  })
  await page.goto(base + '/?TicketNumber=4826029'); await page.waitForTimeout(2500)
  await page.locator('.ant-steps-item').nth(4).click({ force: true }); await page.waitForTimeout(1200)
  await page.locator('input[type=file]').first().setInputFiles(draftFile); await page.waitForTimeout(800)
  await page.getByRole('button', { name: /Apply to form/ }).evaluate((el) => el.click()); await page.waitForTimeout(1500)

  const dlg = () => page.getByRole('dialog', { name: /Import subjects from/ })
  const body = async () => page.locator('body').innerText()
  ok('the button and the template link are there', /Fill in from an Excel or CSV file/.test(await body()) && /Download the template/.test(await body()))
  await page.locator('[data-testid=subjects-file-input]').setInputFiles(csv1); await page.waitForTimeout(800)
  let t = await dlg().innerText()
  ok('the preview counts the subjects, time points and groups', /3 subjects with 4 time points, in 2 groups \(controls, patients\)/.test(t), t.slice(0, 200).replace(/\n/g, ' | '))
  ok('the preview reports the unknown sex and the age that is a range', /"unknown" is not a known value/.test(t) && /"23-64" is not a single number/.test(t))
  ok('the unit question appears only when an age has no unit (not here)', !/Unit for the ages that have no unit/.test(t))
  await page.screenshot({ path: '/tmp/import-preview.png' })
  await dlg().locator('.ant-btn-primary').click(); await page.waitForTimeout(1200)
  const values = await page.locator('input').evaluateAll(els => els.map(e => e.value))
  t = await body()
  ok('the subjects are in the form', ['sub-001', 'sub-002', 'sub-003'].every(v => values.includes(v)), values.filter(v => /^sub-/.test(v)).join(','))
  ok('the groups are shown with their names', values.includes('controls') && values.includes('patients'))
  ok('the success message appears', /3 subjects imported/.test(t))
  await page.screenshot({ path: '/tmp/import-done.png' })
  // second import: the same IDs are skipped, a new one is added
  const csv2 = path.join(os.tmpdir(), 'subjects2.csv')
  fs.writeFileSync(csv2, 'subject_id,group,age_category\nsub-001,controls,adult\nsub-004,controls,adult\n')
  await page.locator('[data-testid=subjects-file-input]').setInputFiles(csv2); await page.waitForTimeout(800)
  t = await dlg().innerText()
  ok('with subjects in the form the dialog offers add or replace', /Add the subjects of the file/.test(t) && /Replace all subjects and groups/.test(t))
  await dlg().locator('.ant-btn-primary').click(); await page.waitForTimeout(1200)
  const values2 = await page.locator('input').evaluateAll(els => els.map(e => e.value))
  t = await body()
  ok('sub-004 was added, sub-001 not twice', values2.includes('sub-004') && values2.filter(v => v === 'sub-001').length === 1)
  ok('the skipped subject is reported', /1 subject imported, 1 skipped/.test(t))
  // the template: downloads as .xlsx with the three sheets, and the examples are terms of the lists
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Download the template/ }).click()])
  const tpl = path.join(os.tmpdir(), 'tpl.xlsx'); await download.saveAs(tpl)
  const XLSX = require(path.join(process.cwd(), 'node_modules/xlsx'))
  const wb = XLSX.readFile(tpl)
  ok('the template has the sheets Subjects, Allowed values and Instructions', wb.SheetNames.join(',') === 'Subjects,Allowed values,Instructions', wb.SheetNames.join(','))
  const rows = XLSX.utils.sheet_to_json(wb.Sheets.Subjects, { header: 1 })
  ok('the template header starts with subject_id and has example rows', rows[0][0] === 'subject_id' && rows.length === 4, JSON.stringify(rows[0]).slice(0, 80))
  ok('the examples use terms of the lists (sex male, species Homo sapiens)', rows[1].includes('male') && rows[1].includes('Homo sapiens'))
  // and the template itself (an .xlsx) can be imported again, in the browser
  await page.locator('[data-testid=subjects-file-input]').setInputFiles(tpl); await page.waitForTimeout(1500)
  t = await dlg().innerText()
  ok('an .xlsx file is read in the browser: 2 subjects, 3 time points, no problems', /2 subjects with 3 time points, in 2 groups \(controls, patients\)/.test(t) && !/to check/.test(t), t.slice(0, 160).replace(/\n/g, ' | '))
  await page.screenshot({ path: '/tmp/import-xlsx.png' })
  await browser.close(); process.exit(out.some(r => r.startsWith('FAIL')) ? 1 : 0)
})()
