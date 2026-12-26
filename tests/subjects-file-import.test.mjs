import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildFromTable, planImport, tableFromCsvText, decodeCsvBytes, readTableFile, buildTemplateSheets, findTerm, COLUMNS } from '../src/components/subjectsFileImport.js'

const T = (name, extra = {}) => ({ identifier: `id-${name}`, name, ...extra })
const lookups = {
  biosex: [T('male'), T('female')],
  species: [T('Homo sapiens'), T('Mus musculus')],
  strain: [T('C57BL/6', { species: 'id-Mus musculus' })],
  handedness: [T('right handedness'), T('left handedness')],
  agecategory: [T('adult'), T('late adult'), T('young adult')],
  disease: [T('stroke'), T('diabetes')],
  diseaseModel: [],
  subjectAttribute: [T('alive'), T('deceased')],
  ageUnits: [T('year'), T('month')],
  weightUnits: [T('kilogram'), T('gram')],
  timeUnits: [T('year'), T('week')],
}
const HEAD = ['subject_id', 'group', 'TP', 'Sex', 'species', 'age', 'age unit', 'Age category', 'pathology', 'attribute', 'remarks']

test('findTerm: name, case, identifier, plural unit', () => {
  assert.equal(findTerm(lookups.biosex, ' MALE ').name, 'male')
  assert.equal(findTerm(lookups.biosex, 'id-female').name, 'female')
  assert.equal(findTerm(lookups.ageUnits, 'years').name, 'year')
  assert.equal(findTerm(lookups.biosex, 'other'), null)
})

test('CSV: semicolon, quotes, BOM, line endings', () => {
  const rows = tableFromCsvText('\uFEFFsubject_id;remarks\r\nsub-001;"a; b ""c"""\r\nsub-002;x\r\n')
  assert.deepEqual(rows, [['subject_id', 'remarks'], ['sub-001', 'a; b "c"'], ['sub-002', 'x']])
  assert.deepEqual(tableFromCsvText('a,b\n1,2'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(tableFromCsvText('a\tb\n1\t2'), [['a', 'b'], ['1', '2']])
})

test('CSV bytes: UTF-8 and Windows-1252', () => {
  assert.equal(decodeCsvBytes(new TextEncoder().encode('Ørjan')), 'Ørjan')
  assert.equal(decodeCsvBytes(Uint8Array.from([0xD8, 0x72, 0x6A, 0x61, 0x6E])), 'Ørjan')
})

test('subjects with time points, groups, sorted by timepoint', () => {
  const table = [HEAD,
    ['sub-001', 'controls', 2, 'male', 'Homo sapiens', 35, 'year', 'adult', '', 'alive', 'second'],
    ['sub-001', 'controls', 1, 'male', 'Homo sapiens', 34, 'year', 'adult', 'stroke; diabetes', 'alive', 'first'],
    ['sub-002', 'patients', 1, 'FEMALE', 'Homo sapiens', 67, 'years', 'late adult', 'stroke', 'alive', ''],
  ]
  const r = buildFromTable(table, lookups)
  assert.equal(r.fatal, null)
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems))
  assert.equal(r.subjects.length, 2); assert.equal(r.statesRead, 3)
  const s1 = r.subjects[0]
  assert.equal(s1.subjectID, 'sub-001'); assert.equal(s1.bioSex, 'id-male'); assert.equal(s1.species, 'id-Homo sapiens')
  assert.deepEqual(s1.states.map(s => s.additionalRemarks), ['first', 'second'])
  assert.deepEqual(s1.states[0].disease, ['id-stroke', 'id-diabetes'])
  assert.equal(s1.states[0].age, '34'); assert.equal(s1.states[0].ageUnit, 'id-year'); assert.equal(s1.states[0].ageCategory, 'id-adult')
  assert.deepEqual(s1.states[0].subjectAttribute, ['id-alive'])
  assert.equal(r.subjects[1].bioSex, 'id-female'); assert.equal(r.subjects[1].states[0].ageUnit, 'id-year')
  assert.equal(r.hasGroupColumn, true); assert.deepEqual(r.groups.map(g => [g.name, g.subjects.length]), [['controls', 1], ['patients', 1]])
})

test('no group column: flat subjects, and only subject_id is required', () => {
  const r = buildFromTable([['Subject'], ['a'], ['b'], ['a']], lookups)
  assert.equal(r.hasGroupColumn, false); assert.equal(r.groups.length, 0)
  assert.deepEqual(r.subjects.map(s => [s.subjectID, s.states.length]), [['a', 2], ['b', 1]])
})

test('no subject column is fatal', () => {
  assert.match(buildFromTable([['age'], [1]], lookups).fatal, /subject ID/)
  assert.match(buildFromTable([], lookups).fatal, /empty/)
})

test('sex that changes between time points is reported and the first one kept', () => {
  const r = buildFromTable([HEAD,
    ['smri-064', '', 1, 'male', 'Homo sapiens', 50, 'year', 'adult', '', 'alive', ''],
    ['smri-064', '', 2, 'female', 'Homo sapiens', 51, 'year', 'adult', '', 'alive', '']], lookups)
  assert.equal(r.subjects[0].bioSex, 'id-male')
  assert.ok(r.problems.some(p => p.column === 'sex' && /differs/.test(p.message)))
})

test('age that is a range, an unknown term, a missing unit and a missing category are reported, not guessed', () => {
  const r = buildFromTable([HEAD,
    ['s1', '', 1, 'unknown', 'Homo sapiens', '23-64', 'year', 'adult', 'flu', 'alive', ''],
    ['s2', '', 1, 'male', 'Homo sapiens', '40', '', '', '', 'alive', '']], lookups)
  const cols = r.problems.map(p => `${p.subject}:${p.column}`)
  assert.ok(cols.includes('s1:sex')); assert.ok(cols.includes('s1:age')); assert.ok(cols.includes('s1:pathology'))
  assert.ok(cols.includes('s2:age_unit')); assert.ok(cols.includes('s2:age_category'))
  assert.equal(r.subjects[0].bioSex, ''); assert.equal(r.subjects[0].states[0].age, ''); assert.deepEqual(r.subjects[0].states[0].disease, [])
  const r2 = buildFromTable([HEAD, ['s2', '', 1, 'male', 'Homo sapiens', '40,5', '', 'adult', '', 'alive', '']], lookups, { defaultAgeUnit: 'id-year' })
  assert.equal(r2.subjects[0].states[0].age, '40.5'); assert.equal(r2.subjects[0].states[0].ageUnit, 'id-year'); assert.equal(r2.problems.length, 0)
})

test('strain must belong to the species', () => {
  const h = ['subject_id', 'species', 'strain', 'age category']
  const bad = buildFromTable([h, ['m1', 'Homo sapiens', 'C57BL/6', 'adult']], lookups)
  assert.equal(bad.subjects[0].strain, ''); assert.ok(bad.problems.some(p => p.column === 'strain'))
  const ok = buildFromTable([h, ['m1', 'Mus musculus', 'C57BL/6', 'adult']], lookups)
  assert.equal(ok.subjects[0].strain, 'id-C57BL/6'); assert.equal(ok.problems.length, 0)
})

test('a time point that appears twice is skipped; timepoint numbers like TP2 work', () => {
  const r = buildFromTable([['subject_id', 'timepoint', 'age category'], ['a', 'TP2', 'adult'], ['a', 'TP1', 'adult'], ['a', 'TP1', 'adult']], lookups)
  assert.equal(r.subjects[0].states.length, 2)
  assert.ok(r.problems.some(p => /twice/.test(p.message)))
})

test('empty rows are ignored, a row without subject is reported', () => {
  const r = buildFromTable([['subject_id', 'age category'], ['', ''], ['', 'adult'], ['a', 'adult']], lookups)
  assert.equal(r.subjects.length, 1); assert.ok(r.problems.some(p => /no subject ID/.test(p.message)))
})

test('subjects without a group in a file with a group column go to "Ungrouped"', () => {
  const r = buildFromTable([['subject_id', 'group', 'age category'], ['a', 'g1', 'adult'], ['b', '', 'adult']], lookups)
  assert.deepEqual(r.groups.map(g => g.name), ['g1', 'Ungrouped'])
})

test('planImport: add skips existing subject IDs, replace lists the removed subjects', () => {
  const built = buildFromTable([['subject_id', 'group', 'age category'], ['a', 'g1', 'adult'], ['b', 'g1', 'adult'], ['c', 'g2', 'adult']], lookups)
  const existing = { subjects: [{ id: 1, subjectID: 'X' }], subjectGroups: [{ id: 5, name: 'G1', subjects: [{ id: 6, subjectID: 'A' }] }] }
  const add = planImport(existing, built, 'add')
  assert.equal(add.mode, 'grouped'); assert.deepEqual(add.skipped, ['a']); assert.equal(add.added, 2)
  assert.deepEqual(add.subjectGroups.map(g => [g.name, g.subjects.map(s => s.subjectID)]), [['G1', ['A', 'b']], ['g2', ['c']]])
  assert.equal(add.subjects.length, 1)
  const rep = planImport(existing, built, 'replace')
  assert.deepEqual(rep.removedIds.sort(), [1, 6]); assert.equal(rep.subjects.length, 0); assert.equal(rep.subjectGroups.length, 2)
  const flat = buildFromTable([['subject_id', 'age category'], ['a', 'adult'], ['x', 'adult']], lookups)
  const addFlat = planImport({ subjects: [{ id: 1, subjectID: 'X' }], subjectGroups: [] }, flat, 'add')
  assert.equal(addFlat.mode, 'flat'); assert.deepEqual(addFlat.skipped, ['x']); assert.deepEqual(addFlat.subjects.map(s => s.subjectID), ['X', 'a'])
})

test('readTableFile: xlsx (sheet "Subjects" preferred) and csv', async () => {
  const XLSX = createRequire(import.meta.url)('xlsx')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['other']]), 'Notes')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['subject_id', 'age', 'age category'], ['sub-1', 45.5, 'adult'], ['sub-2', 70, 'late adult']]), 'Subjects')
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const file = (name, bytes) => ({ name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
  const table = await readTableFile(file('s.xlsx', buf))
  assert.deepEqual(table[0], ['subject_id', 'age', 'age category'])
  const r = buildFromTable(table, lookups, { defaultAgeUnit: 'id-year' })
  assert.deepEqual(r.subjects.map(s => s.states[0].age), ['45.5', '70']); assert.equal(r.problems.length, 0)
  const csv = await readTableFile(file('s.csv', Buffer.from('subject_id;age category\nsub-1;adult\n')))
  assert.equal(buildFromTable(csv, lookups).subjects[0].states[0].ageCategory, 'id-adult')
  await assert.rejects(readTableFile(file('s.xls', Buffer.from('x'))), /\.xlsx/)
  await assert.rejects(readTableFile(file('s.pdf', Buffer.from('x'))), /Excel file/)
})

test('the template: header = all columns, examples use real terms, an example file can be imported without problems', () => {
  const sheets = buildTemplateSheets(lookups)
  assert.deepEqual(sheets.Subjects[0], COLUMNS.map(c => c.title))
  assert.ok(sheets['Allowed values'][0].includes('age_category'))
  const r = buildFromTable(sheets.Subjects, lookups)
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems))
  assert.equal(r.subjects.length, 2); assert.equal(r.groups.length, 2)
})

test('findTerm: "right" finds "right handedness" when it is the only term that starts so', async () => {
  const { findTerm } = await import('../src/components/subjectsFileImport.js')
  const list = [{ identifier: 'a', name: 'left handedness' }, { identifier: 'b', name: 'right handedness' }, { identifier: 'c', name: 'ambidextrous handedness' }]
  assert.equal(findTerm(list, 'right').identifier, 'b')
  assert.equal(findTerm(list, 'Ambidextrous').identifier, 'c')
  assert.equal(findTerm(list, 'up'), null)
  assert.equal(findTerm([{ identifier: 'x', name: 'mixed one' }, { identifier: 'y', name: 'mixed two' }], 'mixed'), null)
})

test('the template lists the strains with their species', () => {
  const sheets = buildTemplateSheets({ species: [{ identifier: 's1', name: 'Mus musculus' }, { identifier: 's2', name: 'Rattus norvegicus' }],
    strain: [{ identifier: 'a', name: 'Wistar', species: 's2' }, { identifier: 'b', name: 'C57BL/6', species: 's1' }] })
  const rows = sheets['Allowed values']
  const i = rows[0].indexOf('strain')
  assert.ok(i > 0 && rows[0][i + 1] === 'strain: species')
  assert.deepEqual([rows[1][i], rows[1][i + 1]], ['C57BL/6', 'Mus musculus'])
  assert.deepEqual([rows[2][i], rows[2][i + 1]], ['Wistar', 'Rattus norvegicus'])
})

test('decimals with a comma or a dot are both read (age, weight, time since the previous time point); in Excel cells too', () => {
  const lookups = { biosex: [{ identifier: 'm', name: 'male' }], species: [{ identifier: 'h', name: 'Homo sapiens' }],
    ageUnits: [{ identifier: 'y', name: 'year' }, { identifier: 'w', name: 'week' }], weightUnits: [{ identifier: 'k', name: 'kilogram' }],
    agecategory: [{ identifier: 'a', name: 'adult' }], timeUnits: [{ identifier: 'w', name: 'week' }] }
  const table = { headers: ['subject_id', 'timepoint', 'age', 'age_unit', 'age_category', 'weight', 'weight_unit', 'time_since_previous', 'time_since_previous_unit'],
    rows: [], };
  const csv = 'subject_id;timepoint;age;age_unit;age_category;weight;weight_unit;time_since_previous;time_since_previous_unit\n' +
    'a;1;2,5;year;adult;70,25;kilogram;;\n' +
    'a;2;2.5;year;adult;70.25;kilogram;1,5;week\n' +
    'b;1;3;year;adult;1 000;kilogram;;\n'
  const built = buildFromTable(tableFromCsvText(csv), lookups, {})
  const a = built.subjects.find(s => s.subjectID === 'a')
  assert.deepEqual(a.states.map(s => s.age), ['2.5', '2.5'])
  assert.deepEqual(a.states.map(s => s.weight), ['70.25', '70.25'])
  assert.equal(a.states[1].relativeTimeValue, '1.5')
  // a number that is not one is reported and left empty
  const b = built.subjects.find(s => s.subjectID === 'b')
  assert.equal(b.states[0].weight, '')
  assert.ok(built.problems.some(p => p.column === 'weight'))
  void table
})
