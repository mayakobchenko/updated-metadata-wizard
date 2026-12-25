import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTissueFromTable, planTissueImport, buildTissueTemplateSheets, TISSUE_COLUMNS } from '../src/components/tissueFileImport.js'
import { tableFromCsvText, csvFromRows, buildTemplateSheets, buildFromTable } from '../src/components/subjectsFileImport.js'

const T = (name, extra = {}) => ({ identifier: `id-${name}`, name, ...extra })
const lookups = {
  biosex: [T('male'), T('female')], species: [T('Homo sapiens'), T('Mus musculus')], strain: [T('C57BL/6', { species: 'id-Mus musculus' })],
  laterality: [T('left'), T('right')], tissueSampleType: [T('tissue sample'), T('tissue sample (brain slice)')],
  origin: [T('brain', { originType: 'Organ' }), T('liver', { originType: 'Organ' }), T('blood', { originType: 'Organ' }), T('blood', { originType: 'Organism substance' })],
  tissueSampleAttribute: [T('fresh'), T('fixed')], disease: [T('stroke')], diseaseModel: [T('knockout')],
  ageUnits: [T('hour'), T('year')], weightUnits: [T('gram')], timeUnits: [T('hour')],
}
const HEAD = ['sample_id', 'collection', 'subject_id', 'subject_timepoint', 'timepoint', 'type', 'origin', 'laterality', 'attribute', 'age', 'age_unit', 'remarks']
const subjects = [
  { id: 11, subjectID: 'sub-001', species: 'id-Homo sapiens', strain: '', bioSex: 'id-male', linkedSampleIds: [],
    states: [{ id: 111, disease: ['id-stroke'], diseaseModel: [] }, { id: 112, disease: [], diseaseModel: [] }] },
]
const groups = [{ id: 5, name: 'g', subjects: [{ id: 12, subjectID: 'sub-002', species: 'id-Mus musculus', bioSex: 'id-female', linkedSampleIds: [], states: [{ id: 121, disease: [], diseaseModel: ['id-knockout'] }] }] }]

test('samples with time points, linked to a subject (prefill from the subject state)', () => {
  const b = buildTissueFromTable([HEAD,
    ['s1', '', 'sub-001', 2, 2, 'tissue sample', 'brain', 'left', 'fixed', 3, 'hour', 'second'],
    ['s1', '', 'sub-001', 2, 1, 'tissue sample', 'brain', 'left', 'fresh', 1, 'hour', 'first'],
    ['s2', '', '', '', 1, 'tissue sample', 'liver', '', 'fresh', '', '', ''],
  ], lookups)
  assert.equal(b.fatal, null); assert.equal(b.problems.length, 0, JSON.stringify(b.problems))
  assert.equal(b.samples.length, 2); assert.equal(b.statesRead, 3)
  assert.deepEqual(b.samples[0].states.map(s => s.additionalRemarks), ['first', 'second'])
  const plan = planTissueImport({ subjects, subjectGroups: groups }, b, 'add')
  assert.equal(plan.problems.length, 0); assert.equal(plan.added, 2); assert.equal(plan.mode, 'flat')
  const s1 = plan.tissueSamples[0]
  assert.equal(s1.linkedSubjectId, 11); assert.equal(s1.linkedSubjectStateId, 112); assert.equal(s1.species, 'id-Homo sapiens'); assert.equal(s1.biologicalSex, 'id-male')
  assert.deepEqual(s1.pathology, [])
  assert.deepEqual(plan.subjects[0].linkedSampleIds, [s1.id])
  assert.equal(plan.tissueSamples[1].linkedSubjectId, null)
})

test('the first time point of the subject is the default, and its pathology is inherited', () => {
  const b = buildTissueFromTable([HEAD, ['s1', '', 'sub-001', '', 1, 'tissue sample', 'brain', '', 'fresh', '', '', '']], lookups)
  const plan = planTissueImport({ subjects, subjectGroups: groups }, b, 'add')
  assert.equal(plan.tissueSamples[0].linkedSubjectStateId, 111); assert.deepEqual(plan.tissueSamples[0].pathology, ['id-stroke'])
})

test('subjects in groups can be linked too; an unknown subject or time point is reported', () => {
  const b = buildTissueFromTable([HEAD,
    ['a', '', 'sub-002', 1, 1, 'tissue sample', 'brain', '', 'fresh', '', '', ''],
    ['b', '', 'nobody', 1, 1, 'tissue sample', 'brain', '', 'fresh', '', '', ''],
    ['c', '', 'sub-002', 5, 1, 'tissue sample', 'brain', '', 'fresh', '', '', '']], lookups)
  const plan = planTissueImport({ subjects, subjectGroups: groups }, b, 'add')
  assert.equal(plan.tissueSamples[0].linkedSubjectId, 12); assert.deepEqual(plan.tissueSamples[0].pathology, ['id-knockout'])
  assert.equal(plan.tissueSamples[1].linkedSubjectId, null)
  assert.ok(plan.problems.some(p => /not in the form/.test(p.message))); assert.ok(plan.problems.some(p => /has 1 time point/.test(p.message)))
  assert.deepEqual(plan.subjectGroups[0].subjects[0].linkedSampleIds.length, 2)
})

test('collections: one subject per collection, collection state computed', () => {
  const b = buildTissueFromTable([HEAD,
    ['a', 'brain A', 'sub-001', 1, 1, 'tissue sample', 'brain', '', 'fresh', 1, 'hour', ''],
    ['b', 'brain A', 'sub-001', 1, 1, 'tissue sample', 'brain', '', 'fixed', 5, 'hour', ''],
    ['c', 'brain B', 'sub-002', 1, 1, 'tissue sample', 'liver', '', 'fresh', '', '', '']], lookups)
  assert.equal(b.hasCollectionColumn, true); assert.deepEqual(b.collections.map(c => [c.collectionID, c.samples.length]), [['brain A', 2], ['brain B', 1]])
  const plan = planTissueImport({ subjects, subjectGroups: groups }, b, 'add', lookups.ageUnits)
  assert.equal(plan.mode, 'collections'); assert.equal(plan.tissueSamples.length, 0)
  const A = plan.tissueCollections[0]
  assert.equal(A.linkedSubjectId, 11); assert.equal(A.linkedSubjectStateId, 111)
  assert.deepEqual(A.collectionState.attribute.sort(), ['id-fixed', 'id-fresh']); assert.equal(A.collectionState.ageMin, '1'); assert.equal(A.collectionState.ageMax, '5')
  assert.ok(A.samples.every(s => s.linkedSubjectId === 11))
  assert.equal(plan.subjects[0].linkedSampleIds.length, 2)
  const bad = buildTissueFromTable([HEAD,
    ['a', 'X', 'sub-001', 1, 1, 'tissue sample', 'brain', '', 'fresh', '', '', ''], ['b', 'X', 'sub-002', 1, 1, 'tissue sample', 'brain', '', 'fresh', '', '', '']], lookups)
  assert.ok(bad.problems.some(p => /same subject and time point/.test(p.message)))
})

test('unknown terms, missing type/origin/attribute and ambiguous origins are reported, not guessed', () => {
  const b = buildTissueFromTable([HEAD,
    ['a', '', '', '', 1, 'nonsense', 'blood', 'up', '', '', '', ''],
    ['b', '', '', '', 1, 'tissue sample', 'Organism substance: blood', '', 'fresh', '', '', '']], lookups)
  const cols = b.problems.map(p => `${p.subject}:${p.column}`)
  for (const c of ['a:type', 'a:origin', 'a:laterality', 'a:attribute']) assert.ok(cols.includes(c), c)
  assert.ok(b.problems.find(p => p.column === 'origin' && /several types/.test(p.message)))
  assert.equal(b.samples[0].origin, ''); assert.equal(b.samples[1].origin, 'id-blood'); assert.equal(b.problems.filter(p => p.subject === 'b').length, 0)
})

test('add skips existing sample IDs; replace removes the old samples from the subjects', () => {
  const existing = { subjects: [{ ...subjects[0], linkedSampleIds: [900] }], subjectGroups: groups,
    tissueSamples: [{ id: 900, sampleID: 'OLD', linkedSubjectId: 11 }, { id: 901, sampleID: 'dup' }], tissueCollections: [] }
  const b = buildTissueFromTable([HEAD, ['dup', '', '', '', 1, 'tissue sample', 'brain', '', 'fresh', '', '', ''], ['new', '', 'sub-001', '', 1, 'tissue sample', 'brain', '', 'fresh', '', '', '']], lookups)
  const add = planTissueImport(existing, b, 'add')
  assert.deepEqual(add.skipped, ['dup']); assert.equal(add.added, 1); assert.equal(add.tissueSamples.length, 3)
  const rep = planTissueImport(existing, b, 'replace')
  assert.deepEqual(rep.removedSampleIds.sort(), [900, 901]); assert.equal(rep.tissueSamples.length, 2)
  assert.equal(rep.subjects[0].linkedSampleIds.includes(900), false); assert.equal(rep.subjects[0].linkedSampleIds.length, 1)
})

test('no sample column is fatal; a collection column in which nothing is filled counts as none', () => {
  assert.match(buildTissueFromTable([['age'], [1]], lookups).fatal, /sample ID/)
  const b = buildTissueFromTable([['sample_id', 'collection'], ['a', ''], ['b', '']], lookups)
  assert.equal(b.hasCollectionColumn, false)
})

test('the tissue template: header = all columns, an example file imports without a problem about the terms', () => {
  const sheets = buildTissueTemplateSheets(lookups)
  assert.deepEqual(sheets['Tissue samples'][0], TISSUE_COLUMNS.map(c => c.title))
  const b = buildTissueFromTable(sheets['Tissue samples'], lookups)
  assert.equal(b.problems.length, 0, JSON.stringify(b.problems)); assert.equal(b.samples.length, 3); assert.equal(b.collections.length, 2)
})

test('CSV template: "sep=," line, BOM, quotes; read back unchanged', () => {
  const rows = [['a', 'b'], ['x, y', 'say "hi"'], ['line1\nline2', '']]
  const csv = csvFromRows(rows)
  assert.ok(csv.startsWith('\uFEFFsep=,\r\n'))
  assert.deepEqual(tableFromCsvText(csv), rows)
  const sub = buildTemplateSheets({ biosex: [T('male'), T('female')], species: [T('Homo sapiens')], agecategory: [T('adult'), T('late adult')], ageUnits: [T('year')], timeUnits: [T('year')], subjectAttribute: [T('alive')] }).Subjects
  const r = buildFromTable(tableFromCsvText(csvFromRows(sub)), { biosex: [T('male'), T('female')], species: [T('Homo sapiens')], agecategory: [T('adult'), T('late adult')], ageUnits: [T('year')], timeUnits: [T('year')], subjectAttribute: [T('alive')] })
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems)); assert.equal(r.subjects.length, 2)
})
