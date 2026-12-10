import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeKgIntoForm, describeAdded } from '../src/components/kgMerge.js'
import { readWizardParams, buildWizardSearch } from '../src/components/wizardUrl.js'

const kg = {
  datasetVersionId: 'kg-id',
  dataset1: { dataTitle: 'KG title', briefSummary: 'KG summary', license: 'L', embargo: true, optionsData: ['a', 'b'] },
  dataset2: { supportChannels: [{ id: 1, newChannel: 'a@b.no' }], relatedPublications: [{ id: 2, newPublication: '10.1/x' }] },
  contribution: { custodianPosition: 2, authors: [
    { id: 1, firstName: 'Ann', lastName: 'Lee', orcid: '0000-0001-0000-0000' },
    { id: 2, firstName: 'Bo', lastName: 'Ek', orcid: '' } ] },
  experiments: { techniques: ['t1', 't2'] },
  subjectMetadata: { subjects: [{ id: 1, subjectID: 'sub-1', states: [{}] }, { id: 2, subjectID: 'sub-2', states: [{}] }] },
}

test('empty base: everything from the KG, the dataset id is never changed', () => {
  const { data, added } = mergeKgIntoForm({ datasetVersionId: 'mine' }, kg)
  assert.equal(data.datasetVersionId, 'mine')
  assert.equal(data.dataset1.dataTitle, 'KG title')
  assert.equal(data.subjectMetadata.subjects.length, 2)
  assert.equal(added.subjects, 2)
  assert.equal(added.authors, 2)
})

test('what the draft has stays; only the gaps are filled and missing entries added', () => {
  const base = {
    datasetVersionId: 'mine',
    dataset1: { dataTitle: 'My title', briefSummary: '', embargo: false, optionsData: ['b', 'c'] },
    contribution: { authors: [{ id: 9, firstName: 'ann', lastName: 'LEE', orcid: 'https://orcid.org/0000-0001-0000-0000' }] },
    experiments: { techniques: ['t2'] },
    subjectMetadata: { subjects: [{ id: 5, subjectID: 'SUB-1', states: [{ age: '3' }] }] },
  }
  const { data, added } = mergeKgIntoForm(base, kg)
  assert.equal(data.dataset1.dataTitle, 'My title')              // kept
  assert.equal(data.dataset1.briefSummary, 'KG summary')         // gap filled
  assert.equal(data.dataset1.embargo, true)                      // false counts as empty
  assert.deepEqual(data.dataset1.optionsData, ['b', 'c', 'a'])
  assert.deepEqual(data.experiments.techniques, ['t2', 't1'])
  assert.equal(data.contribution.authors.length, 2)              // Ann Lee is the same person (ORCID), Bo Ek is new
  assert.equal(data.contribution.authors[0].id, 9)
  assert.equal(data.subjectMetadata.subjects.length, 2)          // sub-1 is in the draft (any case), sub-2 is new
  assert.deepEqual(data.subjectMetadata.subjects[0].states, [{ age: '3' }])
  assert.equal(added.subjects, 1)
  assert.equal(added.authors, 1)
  assert.match(describeAdded(added), /1 subject, 1 author/)
})

test('prefer kg: the KG wins where it has a value, nothing of the form is removed', () => {
  const base = { dataset1: { dataTitle: 'My title', shortTitle: 'mine' }, subjectMetadata: { subjects: [{ id: 5, subjectID: 'sub-1', states: [{ age: '3' }] }, { id: 6, subjectID: 'only-mine', states: [] }] } }
  const { data } = mergeKgIntoForm(base, kg, { prefer: 'kg' })
  assert.equal(data.dataset1.dataTitle, 'KG title')
  assert.equal(data.dataset1.shortTitle, 'mine')
  assert.deepEqual(data.subjectMetadata.subjects.map(s => s.subjectID), ['sub-1', 'only-mine', 'sub-2'])
  assert.deepEqual(data.subjectMetadata.subjects[0].states, [{}])
})

test('dayjs-like objects are values, not merged', () => {
  class D { constructor(v) { this.v = v } }
  const d = new D(1)
  const { data } = mergeKgIntoForm({ dataset1: { embargoDate: d } }, { dataset1: { embargoDate: '2027-01-01' } })
  assert.equal(data.dataset1.embargoDate, d)
})

test('nothing to add reports no change', () => {
  const { changed } = mergeKgIntoForm({ dataset1: { dataTitle: 'x' } }, { dataset1: { dataTitle: 'y' } })
  assert.equal(changed, false)
})

test('link parameters: ticket, dataset version, both, any letter case', () => {
  const id = '3e860b3e-967c-425d-aa68-120451c5fe4b'
  assert.deepEqual(readWizardParams('?TicketNumber=4829200'), { ticket: '4829200', datasetVersionId: '' })
  assert.deepEqual(readWizardParams(`?DatasetVersionUUID=${id}`), { ticket: '', datasetVersionId: id })
  assert.deepEqual(readWizardParams(`?ticketnumber=1&datasetversionuuid=${id.toUpperCase()}`), { ticket: '1', datasetVersionId: id })
  assert.deepEqual(readWizardParams('?DatasetVersionUUID=not-a-uuid&TicketNumber=<script>'), { ticket: '', datasetVersionId: '' })
  assert.equal(buildWizardSearch({ ticket: '1', datasetVersionId: id }), `?TicketNumber=1&DatasetVersionUUID=${id}`)
  assert.equal(buildWizardSearch({}), '')
})

test('tissue samples from the KG are linked to the form\'s own subject, groups and collections get missing members', () => {
  const base = { subjectMetadata: {
    subjects: [{ id: 'draft-s1', subjectID: 'sub-1', linkedSampleIds: [], states: [{ id: 'draft-st1' }, { id: 'draft-st2' }] }],
    subjectGroups: [{ id: 'g', name: 'Patients', subjects: [{ id: 'gp1', subjectID: 'p-1', states: [{}] }] }],
    tissueCollections: [{ id: 'c', collectionID: 'C1', samples: [{ id: 'cs1', sampleID: 'cs-1' }] }],
  } }
  const kgd = { subjectMetadata: {
    subjects: [{ id: 'kg-s1', subjectID: 'sub-1', linkedSampleIds: ['kg-t1'], states: [{ id: 'kg-st1' }, { id: 'kg-st2' }] }],
    subjectGroups: [{ id: 'kg-g', name: 'patients', subjects: [{ id: 'k', subjectID: 'p-1', states: [{}] }, { id: 'k2', subjectID: 'p-2', states: [{}] }] }],
    tissueSamples: [{ id: 'kg-t1', sampleID: 'ts-1', linkedSubjectId: 'kg-s1', linkedSubjectStateId: 'kg-st2', states: [{}] }],
    tissueCollections: [{ id: 'kc', collectionID: 'c1', linkedSubjectId: 'kg-s1', linkedSubjectStateId: 'kg-st1', samples: [{ id: 'x', sampleID: 'cs-1' }, { id: 'y', sampleID: 'cs-2' }] }, { id: 'kc2', collectionID: 'C2', linkedSubjectId: 'kg-s1', linkedSubjectStateId: 'kg-st2', samples: [] }],
  } }
  const { data, added } = mergeKgIntoForm(base, kgd)
  const sm = data.subjectMetadata
  assert.equal(sm.tissueSamples[0].linkedSubjectId, 'draft-s1')
  assert.equal(sm.tissueSamples[0].linkedSubjectStateId, 'draft-st2')
  assert.deepEqual(sm.subjects[0].linkedSampleIds, ['kg-t1'])
  assert.deepEqual(sm.subjectGroups[0].subjects.map(s => s.subjectID), ['p-1', 'p-2'])
  assert.deepEqual(sm.tissueCollections[0].samples.map(s => s.sampleID), ['cs-1', 'cs-2'])
  const c2 = sm.tissueCollections.find(c => c.collectionID === 'C2')
  assert.equal(c2.linkedSubjectId, 'draft-s1'); assert.equal(c2.linkedSubjectStateId, 'draft-st2')
  assert.equal(sm.tissueCollections.length, 2)                      // C1 / c1 are the same collection
  assert.ok(added.subjects >= 3)
})

// ── the @id of Knowledge Graph instances (kgId) ──────────────────────────────────────────
const K = (n) => `https://kg.ebrains.eu/api/instances/${n}`

test('entries added from the KG keep their kgId and the kgId of their states', () => {
  const fromKg = { subjectMetadata: { subjects: [{ id: 1, kgId: K('s1'), loadedStates: [{ kgId: K('st1'), lookupLabel: 'm1 state' }], subjectID: 'm1', states: [{ id: 2, kgId: K('st1'), lookupLabel: 'm1 state' }] }] } }
  const { data } = mergeKgIntoForm({ subjectMetadata: { subjects: [] } }, fromKg)
  const s = data.subjectMetadata.subjects[0]
  assert.equal(s.kgId, K('s1'))
  assert.equal(s.states[0].kgId, K('st1'))
  assert.equal(s.states[0].lookupLabel, 'm1 state')
  assert.deepEqual(s.loadedStates, [{ kgId: K('st1'), lookupLabel: 'm1 state' }])
})

test('a subject renamed in the draft is matched to its KG copy by kgId, not added a second time', () => {
  const draft = { subjectMetadata: { subjects: [{ id: 5, kgId: K('s1'), subjectID: 'm1-renamed', states: [{ id: 6, kgId: K('st1') }] }] } }
  const fromKg = { subjectMetadata: { subjects: [{ id: 1, kgId: K('s1'), subjectID: 'm1', states: [{ id: 2, kgId: K('st1') }] }] } }
  const { data, added } = mergeKgIntoForm(draft, fromKg)
  assert.deepEqual(data.subjectMetadata.subjects.map(s => s.subjectID), ['m1-renamed'])
  assert.equal(added.subjects, 0)
  const { data: kgWins } = mergeKgIntoForm(draft, fromKg, { prefer: 'kg' })
  assert.deepEqual(kgWins.subjectMetadata.subjects.map(s => [s.subjectID, s.kgId]), [['m1', K('s1')]])
})

test('two KG instances with the same label are not taken for the same entry', () => {
  const draft = { subjectMetadata: { subjects: [{ id: 5, kgId: K('a'), subjectID: 'm1', states: [{}] }] } }
  const fromKg = { subjectMetadata: { subjects: [{ id: 1, kgId: K('b'), subjectID: 'm1', states: [{}] }] } }
  const { data } = mergeKgIntoForm(draft, fromKg, { prefer: 'kg' })
  assert.deepEqual(data.subjectMetadata.subjects.map(s => s.kgId), [K('a')])
})

test('a draft subject without kgId still matches its KG copy by subject ID', () => {
  const draft = { subjectMetadata: { subjects: [{ id: 5, subjectID: 'm1', states: [{ id: 6 }] }] } }
  const fromKg = { subjectMetadata: { subjects: [{ id: 1, kgId: K('s1'), subjectID: 'm1', states: [{ id: 2, kgId: K('st1') }] }] } }
  const { data, added } = mergeKgIntoForm(draft, fromKg)
  assert.equal(added.subjects, 0)
  assert.equal(data.subjectMetadata.subjects[0].kgId, undefined)        // the draft's entry wins, as it is
})

test('members of a matched group that only the KG has are added with their kgId; a renamed member is not', () => {
  const draft = { subjectMetadata: { subjectGroups: [{ id: 7, kgId: K('g'), name: 'G', subjects: [{ id: 8, kgId: K('s1'), subjectID: 'renamed', states: [{}] }] }] } }
  const fromKg = { subjectMetadata: { subjectGroups: [{ id: 1, kgId: K('g'), name: 'G', subjects: [
    { id: 2, kgId: K('s1'), subjectID: 'm1', states: [{}] },
    { id: 3, kgId: K('s2'), subjectID: 'm2', states: [{}] },
  ] }] } }
  const { data } = mergeKgIntoForm(draft, fromKg)
  assert.deepEqual(data.subjectMetadata.subjectGroups[0].subjects.map(s => [s.subjectID, s.kgId]), [['renamed', K('s1')], ['m2', K('s2')]])
})

test('a KG sample is linked to the draft subject and time point with the same kgId', () => {
  const draft = { subjectMetadata: { subjects: [{ id: 5, kgId: K('s1'), subjectID: 'renamed', states: [{ id: 50, kgId: K('new?') }, { id: 51, kgId: K('st2') }] }] } }
  const fromKg = { subjectMetadata: {
    subjects: [{ id: 1, kgId: K('s1'), subjectID: 'm1', states: [{ id: 10, kgId: K('st2') }] }],
    tissueSamples: [{ id: 3, kgId: K('t1'), sampleID: 't1', linkedSubjectId: 1, linkedSubjectStateId: 10, states: [{}] }],
  } }
  const { data } = mergeKgIntoForm(draft, fromKg)
  const t = data.subjectMetadata.tissueSamples[0]
  assert.equal(t.linkedSubjectId, 5)
  assert.equal(t.linkedSubjectStateId, 51)
})
