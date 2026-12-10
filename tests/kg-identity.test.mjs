import test from 'node:test'
import assert from 'node:assert/strict'
import { withoutKgIdentity, hasKgEntries, removalWarning, describeUnlinked, applyWrittenIdentities, collectKgEntries, trackKgIds, removedKgEntries, withoutKgIds, applyDeleted, describeDeleted } from '../src/components/kgIdentity.js'

const K = (n) => `https://kg.ebrains.eu/api/instances/${n}`
const loadedGroup = {
  id: 1, kgId: K('g'), loadedStates: [{ kgId: K('gs'), lookupLabel: 'G state' }], name: 'G',
  groupState: { kgId: K('gs'), lookupLabel: 'G state', ageMin: '3' },
  subjects: [{ id: 2, kgId: K('s'), loadedStates: [{ kgId: K('st'), lookupLabel: 's_state1' }], subjectID: 's',
    states: [{ id: 3, kgId: K('st'), lookupLabel: 's_state1', age: '5' }] }],
}

test('a copy loses the KG identity of the entry, its state, its members and their states, and keeps the rest', () => {
  const copy = withoutKgIdentity(loadedGroup)
  assert.equal(hasKgEntries(copy), false)
  assert.equal(JSON.stringify(copy).includes('kgId'), false)
  assert.equal(JSON.stringify(copy).includes('loadedStates'), false)
  assert.equal(copy.groupState.ageMin, '3')
  assert.equal(copy.subjects[0].subjectID, 's')
  assert.equal(copy.subjects[0].states[0].age, '5')
  assert.equal(loadedGroup.subjects[0].kgId, K('s'))          // the original is not changed
})

test('an entry counts as loaded when it, a state or a member has a kgId', () => {
  assert.equal(hasKgEntries(loadedGroup), true)
  assert.equal(hasKgEntries({ id: 1, subjects: [{ states: [{ kgId: K('x') }] }] }), true)
  assert.equal(hasKgEntries({ id: 1, collectionState: { kgId: K('x') }, samples: [] }), true)
  assert.equal(hasKgEntries({ id: 1, subjectID: 'new', states: [{ id: 2 }] }), false)
  assert.equal(hasKgEntries(undefined), false)
})

test('the removal warning says the entry is deleted in the KG when the form is submitted', () => {
  const state = removalWarning('time point', 'subject')
  assert.equal(state.title, 'Remove this time point of the subject?')
  assert.match(state.content, /unlinked from the subject and deleted in the Knowledge Graph/)
  assert.match(state.content, /cannot be undone/)
  assert.match(removalWarning('subject').content, /deleted in the Knowledge Graph \(together with its time points\)/)
  assert.match(removalWarning('group').content, /^This group \(or subjects in it\) was loaded/)
})

test('the unlinked entries of the upload become one line each', () => {
  assert.deepEqual(describeUnlinked([
    { type: 'SubjectState', id: K('a'), label: 's_state1', unlinkedFrom: "subject 's'" },
    { type: 'Subject', id: K('b'), label: '', unlinkedFrom: 'dataset version' },
  ]), [
    "s_state1 (SubjectState): unlinked from the subject 's'",
    `${K('b')} (Subject): unlinked from the dataset version`,
  ])
  assert.deepEqual(describeUnlinked(undefined), [])
})

test('applyWrittenIdentities: each entry takes the instance it was written to, nested entries included', () => {
  const KG = 'https://kg.ebrains.eu/api/instances/'
  const form = {
    subjects: [{ id: 1, subjectID: 'a', states: [{ id: 11 }, { id: 12 }] }, { id: 2, subjectID: 'not written', states: [{ id: 21 }] }],
    subjectGroups: [{ id: 3, name: 'G', groupState: { ageMin: '3' }, subjects: [{ id: 4, subjectID: 'member', states: [{ id: 41 }] }] }],
    tissueSamples: [],
    tissueCollections: [{ id: 5, collectionID: 'C', collectionState: {}, samples: [{ id: 6, sampleID: 'C-1', states: [{ id: 61 }] }] }],
  }
  const written = [
    { entry: 1, kind: 'subject', kgId: KG + 's1', states: [{ entry: 11, kgId: KG + 'st11', lookupLabel: 'a_state1' }, { entry: 12, kgId: KG + 'st12', lookupLabel: 'a_state2' }] },
    { entry: 4, kind: 'subject', kgId: KG + 's4', states: [{ entry: 41, kgId: KG + 'st41', lookupLabel: 'member_state1' }] },
    { entry: 3, kind: 'group', kgId: KG + 'g3', states: [{ entry: null, kgId: KG + 'gs3', lookupLabel: 'G_state' }] },
    { entry: '6', kind: 'tissueSample', kgId: KG + 't6', states: [{ entry: '61', kgId: KG + 'ts61', lookupLabel: 'C-1_state1' }] },
    { entry: 5, kind: 'collection', kgId: KG + 'c5', states: [] },
    { entry: 2, kind: 'tissueSample', kgId: KG + 'wrong kind', states: [] },
  ]
  const out = applyWrittenIdentities(form, written)
  const [a, notWritten] = out.subjects
  assert.equal(a.kgId, KG + 's1')
  assert.deepEqual(a.loadedStates, [{ kgId: KG + 'st11', lookupLabel: 'a_state1' }, { kgId: KG + 'st12', lookupLabel: 'a_state2' }])
  assert.deepEqual(a.states.map(st => [st.id, st.kgId, st.lookupLabel]), [[11, KG + 'st11', 'a_state1'], [12, KG + 'st12', 'a_state2']])
  assert.equal(notWritten, form.subjects[1], 'an entry that was not written is left as it is')
  const [group] = out.subjectGroups
  assert.equal(group.kgId, KG + 'g3')
  assert.deepEqual(group.groupState, { ageMin: '3', kgId: KG + 'gs3', lookupLabel: 'G_state' })
  assert.equal(group.subjects[0].kgId, KG + 's4')
  const [collection] = out.tissueCollections
  assert.equal(collection.kgId, KG + 'c5')
  assert.deepEqual(collection.collectionState, {})
  assert.equal(collection.samples[0].kgId, KG + 't6')
  assert.equal(collection.samples[0].states[0].lookupLabel, 'C-1_state1')
  assert.equal(form.subjects[0].kgId, undefined, 'the form passed in is not changed')
})

test('applyWrittenIdentities: without written entries the form is returned as it is', () => {
  const form = { subjects: [{ id: 1 }] }
  assert.equal(applyWrittenIdentities(form, []), form)
  assert.equal(applyWrittenIdentities(form, undefined), form)
})


// ── what the person removed is remembered, and only that is deleted ──────────────────────────────────────────────
const sm = () => ({
  subjects: [{ id: 1, kgId: K('s1'), subjectID: 'sub-1', states: [{ id: 11, kgId: K('t1'), lookupLabel: 'sub-1_state1' }, { id: 12, kgId: K('t2'), lookupLabel: 'sub-1_state2' }] },
             { id: 2, kgId: K('s2'), subjectID: 'sub-2', states: [{ id: 21, kgId: K('t3') }] }],
  tissueSamples: [{ id: 3, kgId: K('x1'), sampleID: 'ts-1', states: [] }],
})

test('every KG instance the form holds is collected: entries, members and states', () => {
  assert.deepEqual(collectKgEntries(sm()).map(e => e.kgId), [K('s1'), K('t1'), K('t2'), K('s2'), K('t3'), K('x1')])
})

test('a removed subject, state or sample is what kgLoaded has and the form no longer holds; what the form never held is not', () => {
  const tracked = trackKgIds(sm())
  assert.equal(tracked.kgLoaded.length, 6)
  assert.deepEqual(removedKgEntries(tracked), [])
  const after = { ...tracked, subjects: [{ ...tracked.subjects[0], states: [tracked.subjects[0].states[0]] }], tissueSamples: [] }   // state 2, subject 2 and sample 1 removed
  assert.deepEqual(removedKgEntries(after).map(e => e.kgId).sort(), [K('s2'), K('t2'), K('t3'), K('x1')].sort())
  assert.deepEqual(removedKgEntries({ subjects: [{ id: 9, kgId: K('only-in-the-draft'), states: [] }] }), [])         // never tracked: never deleted
})

test('what was removed does not come back from the KG, and what the KG deleted is forgotten', () => {
  const kgSide = sm()
  const out = withoutKgIds(kgSide, new Set([K('s2'), K('t2'), K('x1')]))
  assert.deepEqual(out.subjects.map(s => s.subjectID), ['sub-1'])
  assert.deepEqual(out.subjects[0].states.map(s => s.kgId), [K('t1')])
  assert.deepEqual(out.tissueSamples, [])
  const tracked = trackKgIds(sm())
  const left = applyDeleted(tracked, [{ id: K('s2') }, { id: K('x1') }])
  assert.equal(left.kgLoaded.some(e => e.kgId === K('s2')), false)
  assert.equal(left.kgLoaded.length, 4)
})

test('the deleted and the kept instances of an upload become one line each', () => {
  assert.deepEqual(describeDeleted([{ type: 'SubjectState', id: K('t2'), label: 's_state2' }], [{ type: 'Subject', id: K('s2'), label: 'sub-2', reason: 'Still linked from: x.' }]), [
    's_state2 (SubjectState): deleted in the Knowledge Graph',
    'sub-2 (Subject): not deleted. Still linked from: x.',
  ])
})

test('groups, collections, samples and their states are tracked and found as removed', () => {
  const full = {
    subjectGroups: [{ kgId: 'K/g1', name: 'G', groupState: { kgId: 'K/gs1', lookupLabel: 'gs' }, subjects: [{ kgId: 'K/s1', subjectID: 's', states: [{ kgId: 'K/ss1' }] }] }],
    tissueSamples: [{ kgId: 'K/t1', sampleID: 't', states: [{ kgId: 'K/ts1' }] }],
    tissueCollections: [{ kgId: 'K/c1', collectionID: 'c', collectionState: { kgId: 'K/cs1' }, samples: [{ kgId: 'K/t2', sampleID: 't2', states: [] }] }],
  }
  const tracked = trackKgIds(full)
  assert.deepEqual(tracked.kgLoaded.map(e => e.kgId).sort(), ['K/c1', 'K/cs1', 'K/g1', 'K/gs1', 'K/s1', 'K/ss1', 'K/t1', 'K/t2', 'K/ts1'])
  const after = { ...tracked, subjectGroups: [], tissueSamples: [{ kgId: 'K/t1', sampleID: 't', states: [] }], tissueCollections: [{ kgId: 'K/c1', collectionID: 'c', samples: [] }] }
  assert.deepEqual(removedKgEntries(after).map(e => e.kgId).sort(), ['K/cs1', 'K/g1', 'K/gs1', 'K/s1', 'K/ss1', 'K/t2', 'K/ts1'])
})
