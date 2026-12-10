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

test('prefer kg: the KG wins where it has a value, nothing of the form is removed, what the KG lacks stays', () => {
  const base = { dataset1: { dataTitle: 'My title', shortTitle: 'mine' }, subjectMetadata: { subjects: [{ id: 5, subjectID: 'sub-1', states: [{ age: '3' }] }, { id: 6, subjectID: 'only-mine', states: [] }] } }
  const { data } = mergeKgIntoForm(base, kg, { prefer: 'kg' })
  assert.equal(data.dataset1.dataTitle, 'KG title')
  assert.equal(data.dataset1.shortTitle, 'mine')
  assert.deepEqual(data.subjectMetadata.subjects.map(s => s.subjectID), ['sub-1', 'only-mine', 'sub-2'])
  assert.deepEqual(data.subjectMetadata.subjects[0].states, [{ age: '3' }])      // the KG has no age: the form's stays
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


// ── Knowledge Graph first (the default of the wizard) ────────────────────────────────────────────────────────────
const U1 = 'https://kg.ebrains.eu/api/instances/aaaa', U2 = 'https://kg.ebrains.eu/api/instances/bbbb'
const kgFirst = (base, kgData) => mergeKgIntoForm(base, kgData, { prefer: 'kg' })

test('kg first: values and lists the KG has win, what only the draft or the Nettskjema has stays', () => {
  const base = { dataset1: { dataTitle: 'Draft title', briefSummary: 'Draft summary', optionsData: ['x'] }, experiments: { techniques: ['t9'] } }
  const { data, added } = kgFirst(base, { dataset1: { dataTitle: 'KG title', optionsData: ['a', 'b'] } })
  assert.equal(data.dataset1.dataTitle, 'KG title')            // a curator changed it: the draft does not overwrite it
  assert.equal(data.dataset1.briefSummary, 'Draft summary')    // the KG has none: the draft's stays
  assert.deepEqual(data.dataset1.optionsData, ['a', 'b'])
  assert.deepEqual(data.experiments.techniques, ['t9'])
  assert.equal(added.updated, 2)
  assert.match(describeAdded(added), /2 values updated/)
})

test('kg first: an author of the draft is the same person as the KG author and now carries its kgId', () => {
  const base = { contribution: { authors: [{ id: 9, firstName: 'ann', lastName: 'LEE', email: 'ann@x.no', affiliationIds: [3] }, { id: 10, firstName: 'New', lastName: 'Person' }] } }
  const { data } = kgFirst(base, { contribution: { authors: [{ id: 1, kgId: U1, firstName: 'Ann', lastName: 'Lee', email: '', affiliationIds: [] }, { id: 2, kgId: U2, firstName: 'Bo', lastName: 'Ek' }] } })
  const a = data.contribution.authors
  assert.deepEqual(a.map(x => x.lastName), ['Lee', 'Person', 'Ek'])
  assert.equal(a[0].id, 9)                                      // the form's own id stays
  assert.equal(a[0].kgId, U1)                                   // from now on tracked by the instance
  assert.equal(a[0].email, 'ann@x.no')                          // not in the KG: kept
  assert.deepEqual(a[0].affiliationIds, [3])
  assert.equal(a[1].kgId, undefined)                            // new in the draft: created at the next submission
})

test('kg first: a subject of the draft gets the kgId of its KG instance and its states are merged, local ids stay', () => {
  const base = { subjectMetadata: {
    subjects: [{ id: 5, subjectID: 'sub-1', species: '', states: [{ id: 50, age: '3', ageUnit: 'months', ageCategory: '' }], linkedSampleIds: [7] }],
    tissueSamples: [{ id: 7, sampleID: 's1', linkedSubjectId: 5, linkedSubjectStateId: 50 }] } }
  const kgData = { subjectMetadata: {
    subjects: [{ id: 1, kgId: U1, loadedStates: [{ kgId: 'st1', lookupLabel: 'sub-1_state1' }], subjectID: 'sub-1', species: 'rat',
      states: [{ id: 2, kgId: 'st1', lookupLabel: 'sub-1_state1', age: '4', ageCategory: 'adult' }, { id: 3, kgId: 'st2', age: '8' }], linkedSampleIds: [] }] } }
  const { data } = kgFirst(base, kgData)
  const [subj] = data.subjectMetadata.subjects
  assert.equal(subj.id, 5); assert.equal(subj.kgId, U1); assert.equal(subj.species, 'rat')
  assert.deepEqual(subj.states.map(s => [s.id, s.kgId, s.age, s.ageCategory]), [[50, 'st1', '4', 'adult'], [3, 'st2', '8', undefined]])
  assert.deepEqual(subj.loadedStates, [{ kgId: 'st1', lookupLabel: 'sub-1_state1' }])
  assert.deepEqual(subj.linkedSampleIds, [7])
  assert.equal(data.subjectMetadata.tissueSamples[0].linkedSubjectId, 5)     // the link of the sample still points to the form's subject
})

test('kg first: two KG instances with the same label are not merged; the KG entry is found by kgId even when the draft renamed it', () => {
  const base = { subjectMetadata: { subjects: [{ id: 5, kgId: U1, subjectID: 'renamed', states: [{ id: 50 }] }, { id: 6, kgId: U2, subjectID: 'sub-1', states: [{ id: 60 }] }] } }
  const kgData = { subjectMetadata: { subjects: [{ id: 1, kgId: U1, subjectID: 'sub-1', bioSex: 'F', states: [{}] }] } }
  const { data } = kgFirst(base, kgData)
  const subjects = data.subjectMetadata.subjects
  assert.equal(subjects.length, 2)
  assert.equal(subjects.find(s => s.id === 5).bioSex, 'F')
  assert.equal(subjects.find(s => s.id === 6).bioSex, undefined)
})

test('kg first: entries only the draft has stay, entries only the KG has are added, a second merge changes nothing', () => {
  const base = { subjectMetadata: { subjects: [{ id: 5, subjectID: 'draft-only', states: [{ id: 50 }] }] } }
  const kgData = { subjectMetadata: { subjects: [{ id: 1, kgId: U1, subjectID: 'kg-only', states: [{ id: 2 }] }] } }
  const once = kgFirst(base, kgData)
  assert.deepEqual(once.data.subjectMetadata.subjects.map(s => s.subjectID), ['draft-only', 'kg-only'])
  const twice = kgFirst(once.data, kgData)
  assert.equal(twice.changed, false)
  assert.equal(twice.data.subjectMetadata.subjects.length, 2)
})


test('kg first: an entry the person removed (and the KG still has) does not come back, with its states', () => {
  const kgData = { subjectMetadata: { subjects: [
    { id: 1, kgId: U1, subjectID: 'sub-1', states: [{ id: 2, kgId: 'st1' }, { id: 3, kgId: 'st2' }] },
    { id: 4, kgId: U2, subjectID: 'sub-2', states: [{ id: 5, kgId: 'st3' }] }] } }
  const loaded = kgFirst({}, kgData).data.subjectMetadata
  assert.equal(loaded.kgLoaded.length, 5)                        // the form remembers what it holds from the KG
  const edited = { ...loaded, subjects: [{ ...loaded.subjects[0], states: [loaded.subjects[0].states[0]] }] }     // sub-2 and the 2nd time point removed
  const again = kgFirst({ subjectMetadata: edited }, kgData).data.subjectMetadata
  assert.deepEqual(again.subjects.map(s => s.subjectID), ['sub-1'])
  assert.deepEqual(again.subjects[0].states.map(s => s.kgId), ['st1'])
})
