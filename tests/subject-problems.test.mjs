// The Subjects check works on the data: a complete draft needs no walk through the step.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { subjectProblems, missingRequired, withoutBlankSpecimens } from '../src/components/requiredFields.js'
const state = (o = {}) => ({ ageCategory: 'a', subjectAttribute: ['x'], ...o })
const sub = (o = {}) => ({ id: 1, species: 's', states: [state()], ...o })
test('complete subjects: no problems', () => assert.deepEqual(subjectProblems({ subjects: [sub(), sub({ id: 2 })] }), []))
test('missing species, age category and attribute are counted', () => {
  const p = subjectProblems({ subjects: [sub({ species: '' }), sub({ id: 2, states: [state({ ageCategory: '' }), state({ subjectAttribute: [] })] })] })
  assert.deepEqual(p, ['1 subject(s) without a species', '1 subject state(s) without an age category', '1 subject state(s) without an attribute'])
})
test('nothing entered', () => assert.deepEqual(subjectProblems({}), ['no subjects or tissue samples entered']))
test('a tissue sample without link, type or origin', () => {
  const p = subjectProblems({ subjects: [sub()], tissueSamples: [{ id: 5, states: [{ tissueSampleAttribute: ['t'] }] }] })
  assert.ok(p.some(x => /without a type/.test(x)) && p.some(x => /without an origin/.test(x)) && p.some(x => /not linked/.test(x)))
})
const blankState = () => ({ id: 9, age: '', ageUnit: '', tissueSampleAttribute: [], additionalRemarks: '' })
const blankSample = () => ({ id: 8, sampleID: '', type: '', origin: '', pathology: [], linkedSubjectId: null, states: [blankState()] })
const blankCollection = () => ({ id: 7, collectionID: '', additionalRemarks: '', linkedSubjectId: null, collectionState: { attribute: [], ageMin: '' }, samples: [blankSample()] })

test('an empty row or collection (left after removing everything) is not checked and not submitted', () => {
  const sm = { subjects: [sub()], tissueSamples: [blankSample()], tissueCollections: [blankCollection()] }
  assert.deepEqual(subjectProblems(sm), [])
  const cleaned = withoutBlankSpecimens(sm)
  assert.deepEqual([cleaned.tissueSamples, cleaned.tissueCollections], [[], []])
})

test('a collection or sample with anything entered, or from the KG, is still checked and kept', () => {
  const named = { ...blankCollection(), collectionID: 'C1' }
  const fromKg = { ...blankSample(), kgId: 'K/1' }
  const sm = { subjects: [sub()], tissueSamples: [fromKg], tissueCollections: [named] }
  assert.equal(withoutBlankSpecimens(sm).tissueCollections.length, 1)
  assert.equal(withoutBlankSpecimens(sm).tissueSamples.length, 1)
  assert.ok(subjectProblems(sm).some(x => /not linked to a subject \(Tissue Samples tab\)/.test(x)))
})

test('missingRequired: complete subjects do not block a draft that was never opened in the Subjects step', () => {
  const d = { experiments: { subjectschoice: 'Yes' }, subjectMetadata: { subjects: [sub()] } }
  assert.ok(!missingRequired(d, { subjectsDone: false }).some(x => x.title === 'Subjects'))
  const bad = { experiments: { subjectschoice: 'Yes' }, subjectMetadata: { subjects: [sub({ species: '' })] } }
  const r = missingRequired(bad, { subjectsDone: false }).find(x => x.title === 'Subjects')
  assert.match(r.items[0], /1 subject\(s\) without a species/)
})
const real = '/mnt/user-data/attachments/e33fbf99-34f8-535c-8101-4bf56a2a4430/87c2026c-metadata_Spatial_navigation_during_development_1794989072673.json'
test('the Spatial navigation draft (23 subjects) is complete', { skip: !fs.existsSync(real) }, () => {
  assert.deepEqual(subjectProblems(JSON.parse(fs.readFileSync(real, 'utf8')).subjectMetadata), [])
})

test('an age or weight without a unit is a problem (issue #9)', () => {
  const sm = { subjects: [{ id: 1, species: 's', states: [{ id: 1, ageCategory: 'a', subjectAttribute: ['x'], age: '8', weight: '20', weightUnit: 'g' }] }] }
  assert.ok(subjectProblems(sm).some(p => /age but no unit/.test(p)))
  assert.ok(!subjectProblems(sm).some(p => /weight but no unit/.test(p)))
})

test('a time since the previous time point without a unit is a problem', () => {
  const sm = { subjects: [{ id: 1, species: 's', states: [{ id: 1, ageCategory: 'a', subjectAttribute: ['x'] }, { id: 2, ageCategory: 'a', subjectAttribute: ['x'], relativeTimeValue: '4' }] }] }
  assert.ok(subjectProblems(sm).some(p => /time since the previous time point but no unit/.test(p)))
})
