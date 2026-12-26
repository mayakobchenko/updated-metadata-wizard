// The Subjects check works on the data: a complete draft needs no walk through the step.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { subjectProblems, missingRequired, withoutBlankSpecimens, isNumberText } from '../src/components/requiredFields.js'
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

test('isNumberText: whole and decimal numbers, with a dot or a comma', () => {
  for (const v of ['21', ' 2.5 ', '2,5', '0', '-1', '.5', '3.', '1e3']) assert.ok(isNumberText(v), v)
  for (const v of ['', 'P21', '3-4', '~10', 'nan', 'Infinity', '0x10', '2,5,1', '1 000']) assert.ok(!isNumberText(v), v)
})

test('an age, weight, time or age range that is not a number is a problem', () => {
  const st = (o) => ({ id: 1, ageCategory: 'a', subjectAttribute: ['x'], ageUnit: 'u', weightUnit: 'u', relativeTimeUnit: 'u', ...o })
  const subjects = (o) => ({ subjects: [{ id: 1, species: 's', states: [st(o)] }] })
  const subjectLine = /subject state\(s\) with an age, weight or time since the previous time point that is not a number/
  assert.ok(!subjectProblems(subjects({ age: '21', weight: '2,5', relativeTimeValue: '3' })).some(p => subjectLine.test(p)))
  for (const o of [{ age: 'P21' }, { weight: '20g' }, { relativeTimeValue: '3-4' }]) {
    assert.ok(subjectProblems(subjects(o)).some(p => subjectLine.test(p)), JSON.stringify(o))
  }
  const sample = { tissueSamples: [{ id: 2, type: 't', origin: 'o', states: [{ id: 3, tissueSampleAttribute: ['x'], age: 'P5', ageUnit: 'u' }] }] }
  assert.ok(subjectProblems(sample).some(p => /tissue sample state\(s\) with an age, weight or time .* not a number/.test(p)))
  const group = { subjectGroups: [{ id: 4, name: 'G', groupState: { ageMin: '3', ageMax: 'adult' }, subjects: [{ id: 5, species: 's', states: [st({})] }] }] }
  assert.ok(subjectProblems(group).some(p => /subject group\(s\) with an age range that is not a number/.test(p)))
  const collection = { tissueCollections: [{ id: 6, collectionID: 'C', collectionState: { ageMin: 'P7' }, samples: [] }] }
  assert.ok(subjectProblems(collection).some(p => /tissue sample collection\(s\) with an age range that is not a number/.test(p)))
})
