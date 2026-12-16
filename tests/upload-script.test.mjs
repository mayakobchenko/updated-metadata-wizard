// Runs server/routes/python_scripts/python_upload_json.py against the in-memory Knowledge Graph of
// tests/fake-kg/requests (see its docstring) and checks which instances the script creates and patches.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyWrittenIdentities } from '../src/components/kgIdentity.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(here, '../server/routes/python_scripts/python_upload_json.py')
const FAKE_REQUESTS = path.join(here, 'fake-kg')
const PYTHON = process.env.PYTHON || 'python3'
const noPython = spawnSync(PYTHON, ['--version']).status !== 0 ? `${PYTHON} is not available` : false

const V = 'https://openminds.om-i.org/props/'
const T = 'https://openminds.om-i.org/types/'
const KG = 'https://kg.ebrains.eu/api/instances/'
const DSV = '0f0f0f0f-0000-4000-8000-000000000001'
const DATASET = '0f0f0f0f-0000-4000-8000-000000000002'
const SPACE = `collab-d-${DSV}`
const uuid = (n) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-00000000000a`
const TOKEN = 'header.e30.signature'      // a JWT-shaped string whose claims are {}

// an instance as the KG stores it: full property IRIs, in the dataset's collab space
const kgInstance = (n, type, props = {}) => ({
  '@id': KG + uuid(n),
  '@type': [T + type],
  space: SPACE,
  ...Object.fromEntries(Object.entries(props).map(([k, v]) => [V + k, v])),
})

// Runs the script on `form` (the wizard's form data) with `instances` already in the KG.
// Returns the script's JSON output, the write requests it sent, and the instances the KG holds afterwards.
function runUpload({ form, instances = [], dsvProps = {}, goneOnPatch = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'upload-script-'))
  try {
    const statePath = path.join(dir, 'state.json')
    const logPath = path.join(dir, 'log.jsonl')
    const formPath = path.join(dir, 'form.json')
    writeFileSync(statePath, JSON.stringify({
      instances: [
        { ...kgInstance(0, 'DatasetVersion', dsvProps), '@id': KG + DSV },
        { '@id': KG + DATASET, '@type': [T + 'Dataset'], space: SPACE },
        ...instances,
      ],
      neighbors: { [DSV]: { inbound: [{ id: DATASET, types: [T + 'Dataset'] }] } },
      goneOnPatch,
    }))
    writeFileSync(formPath, JSON.stringify({ datasetVersionId: DSV, ...form }))
    const run = spawnSync(PYTHON, [SCRIPT, TOKEN, formPath], {
      env: { ...process.env, PYTHONPATH: FAKE_REQUESTS, PYTHONDONTWRITEBYTECODE: '1', FAKE_KG_STATE: statePath, FAKE_KG_LOG: logPath },
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, `the upload script failed:\n${run.stderr.slice(-2000)}`)
    const log = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const state = log.pop()
    const byId = Object.fromEntries(state.instances.map(i => [i['@id'].split('/').pop(), i]))
    return {
      output: JSON.parse(run.stdout),
      writes: log.filter(e => e.method === 'POST' || e.method === 'PATCH'),
      instances: state.instances,
      byId,
      ofType: (type) => state.instances.filter(i => i['@type'].includes(T + type)),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const subjectForm = (subjectID, states = [{ id: 1 }]) => ({ id: 100, subjectID, states })

test('a subject and state that exist keep their internalIdentifier; the lookup label is still written', { skip: noPython }, () => {
  const { writes, byId } = runUpload({
    form: { subjectMetadata: { subjects: [subjectForm('sub-01')] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'sub-01', internalIdentifier: 'mouse01', studiedState: [{ '@id': KG + uuid(2) }] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'sub-01_state1', internalIdentifier: 'mouse01 baseline' }),
    ],
  })
  const patchOf = (n) => writes.find(w => w.method === 'PATCH' && w.uuid === uuid(n))
  assert.ok(patchOf(1), 'the existing subject is patched')
  assert.ok(patchOf(2), 'the existing state is patched')
  assert.ok(!(V + 'internalIdentifier' in patchOf(1).body))
  assert.ok(!(V + 'internalIdentifier' in patchOf(2).body))
  assert.equal(patchOf(1).body[V + 'lookupLabel'], 'sub-01')
  assert.equal(byId[uuid(1)][V + 'internalIdentifier'], 'mouse01')
  assert.equal(byId[uuid(2)][V + 'internalIdentifier'], 'mouse01 baseline')
})

test('a new subject and state get the lookup label as internalIdentifier', { skip: noPython }, () => {
  const { writes, ofType } = runUpload({ form: { subjectMetadata: { subjects: [subjectForm('sub-02')] } } })
  assert.ok(!writes.some(w => w.method === 'PATCH' && w.body['@type']?.includes(T + 'Subject')))
  const [subject] = ofType('Subject')
  const [state] = ofType('SubjectState')
  assert.equal(subject[V + 'internalIdentifier'], 'sub-02')
  assert.equal(state[V + 'internalIdentifier'], 'sub-02_state1')
})

test('an existing subject group, tissue sample collection and their states keep their internalIdentifier', { skip: noPython }, () => {
  const { byId, writes } = runUpload({
    form: {
      subjectMetadata: {
        subjectGroups: [{ id: 200, name: 'G1', groupState: { ageMin: '3', ageMinUnit: KG + uuid(90) }, subjects: [subjectForm('g1-a')] }],
        tissueCollections: [{ id: 300, collectionID: 'C1', collectionState: { ageMin: '5' }, samples: [{ id: 301, sampleID: 'C1-s1', states: [{ id: 3 }] }] }],
      },
    },
    instances: [
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'G1', internalIdentifier: 'group one' }),
      kgInstance(11, 'SubjectGroupState', { lookupLabel: 'G1_state', internalIdentifier: 'group one state' }),
      kgInstance(20, 'TissueSampleCollection', { lookupLabel: 'C1', internalIdentifier: 'slices' }),
      kgInstance(21, 'TissueSampleCollectionState', { lookupLabel: 'C1_state', internalIdentifier: 'slices state' }),
      kgInstance(22, 'TissueSample', { lookupLabel: 'C1-s1', internalIdentifier: 'slice 1' }),
    ],
  })
  for (const [n, kept] of [[10, 'group one'], [11, 'group one state'], [20, 'slices'], [21, 'slices state'], [22, 'slice 1']]) {
    const patch = writes.find(w => w.method === 'PATCH' && w.uuid === uuid(n))
    assert.ok(patch, `instance ${n} is patched`)
    assert.ok(!(V + 'internalIdentifier' in patch.body), `instance ${n} is patched without internalIdentifier`)
    assert.equal(byId[uuid(n)][V + 'internalIdentifier'], kept)
  }
})

test('a new subject group, collection and their states get the lookup label as internalIdentifier', { skip: noPython }, () => {
  const { ofType } = runUpload({
    form: {
      subjectMetadata: {
        subjectGroups: [{ id: 200, name: 'G2', groupState: { ageMin: '3' }, subjects: [subjectForm('g2-a')] }],
        tissueCollections: [{ id: 300, collectionID: 'C2', collectionState: { ageMin: '5' }, samples: [{ id: 301, sampleID: 'C2-s1', states: [{ id: 3 }] }] }],
      },
    },
  })
  for (const [type, label] of [['SubjectGroup', 'G2'], ['SubjectGroupState', 'G2_state'], ['TissueSampleCollection', 'C2'], ['TissueSampleCollectionState', 'C2_state']]) {
    const [inst] = ofType(type)
    assert.ok(inst, `a ${type} is created`)
    assert.equal(inst[V + 'internalIdentifier'], label, `the new ${type} has internalIdentifier`)
  }
})

test('an instance that is gone when it is patched is created again with internalIdentifier', { skip: noPython }, () => {
  const { writes, byId } = runUpload({
    form: {
      subjectMetadata: {
        subjects: [subjectForm('sub-01')],
        subjectGroups: [{ id: 200, name: 'G1', subjects: [] }],
        tissueCollections: [{ id: 300, collectionID: 'C1', samples: [] }],
      },
    },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'sub-01' }),
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'G1' }),
      kgInstance(20, 'TissueSampleCollection', { lookupLabel: 'C1' }),
    ],
    goneOnPatch: [uuid(1), uuid(10), uuid(20)],
  })
  for (const [n, label] of [[1, 'sub-01'], [10, 'G1'], [20, 'C1']]) {
    const post = writes.find(w => w.method === 'POST' && w.uuid === uuid(n))
    assert.ok(post, `instance ${n} is created after the PATCH answered 404`)
    assert.equal(post.body[V + 'internalIdentifier'], label)
    assert.equal(byId[uuid(n)][V + 'internalIdentifier'], label)
  }
})

// ── entries identified by the @id they were loaded with (kgId) ──────────────────────────
const ref = (n) => ({ '@id': KG + uuid(n) })
const loaded = (...pairs) => pairs.map(([n, lookupLabel]) => ({ kgId: KG + uuid(n), lookupLabel }))
const loadedState = (n, lookupLabel, fields = {}) => ({ id: 1000 + n, kgId: KG + uuid(n), lookupLabel, ...fields })
const linksOf = (inst) => [].concat(inst[V + 'studiedState'] || []).map(x => x['@id'])
const created = (writes, type) => writes.filter(w => w.method === 'POST' && w.body['@type']?.includes(T + type))

test('a loaded state is patched by its @id and keeps its label, whatever the label looks like', { skip: noPython }, () => {
  // the case seen on production: a curator's state labelled "m110 state" was not found under "m110_state1"
  const { writes, byId, ofType } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'm110 state']), subjectID: 'm110',
      states: [loadedState(2, 'm110 state', { age: '3', ageUnit: KG + uuid(90) })] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'm110', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'm110 state', ageCategory: ref(91) }),
    ],
  })
  assert.equal(created(writes, 'SubjectState').length, 0)
  assert.equal(ofType('SubjectState').length, 1)
  assert.equal(byId[uuid(2)][V + 'lookupLabel'], 'm110 state')
  assert.deepEqual(byId[uuid(2)][V + 'ageCategory'], ref(91))          // not sent, so kept
  assert.equal(byId[uuid(2)][V + 'age'].value, 3)
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(2)])
})

test('without @id an entry is still matched by its lookup label before anything is created', { skip: noPython }, () => {
  const { writes, ofType } = runUpload({
    form: { subjectMetadata: { subjects: [subjectForm('sub-01'), { ...subjectForm('sub-02'), id: 101 }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'sub-01', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'sub-01_state1' }),
    ],
  })
  assert.ok(writes.some(w => w.method === 'PATCH' && w.uuid === uuid(1)))
  assert.ok(writes.some(w => w.method === 'PATCH' && w.uuid === uuid(2)))
  assert.deepEqual(ofType('Subject').map(s => s[V + 'lookupLabel']).sort(), ['sub-01', 'sub-02'])
  assert.equal(created(writes, 'Subject').length, 1)
})

test('states that the form did not load stay linked to the subject', { skip: noPython }, () => {
  const { byId } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1']), subjectID: 's',
      states: [loadedState(2, 's_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2), ref(3)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      kgInstance(3, 'SubjectState', { lookupLabel: 'added by the curator later' }),
    ],
  })
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(2), KG + uuid(3)])
})

test('a subject matched by label keeps the states it links to', { skip: noPython }, () => {
  const { byId, ofType } = runUpload({
    form: { subjectMetadata: { subjects: [subjectForm('s')] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(3)] }),
      kgInstance(3, 'SubjectState', { lookupLabel: 's state', ageCategory: ref(91) }),
    ],
  })
  const fresh = ofType('SubjectState').find(st => st[V + 'lookupLabel'] === 's_state1')
  assert.ok(fresh, 'the form state is written under a new label')
  assert.deepEqual(linksOf(byId[uuid(1)]), [fresh['@id'], KG + uuid(3)])
})

test('a removed time point is unlinked, not deleted, and listed in the result', { skip: noPython }, () => {
  const { byId, output, writes } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1'], [3, 's_state2']), subjectID: 's',
      states: [loadedState(3, 's_state2')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2), ref(3)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      kgInstance(3, 'SubjectState', { lookupLabel: 's_state2', descendedFrom: ref(2) }),
    ],
  })
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(3)])
  assert.ok(byId[uuid(2)], 'the removed state is still in the KG')
  assert.ok(!writes.some(w => w.uuid === uuid(2)))
  assert.deepEqual(output.unlinked, [{ type: 'SubjectState', id: KG + uuid(2), label: 's_state1', unlinkedFrom: "subject 's'" }])
  assert.equal(output.partial, false)
})

test('reordered time points keep their labels; the chain follows the form order', { skip: noPython }, () => {
  const { byId } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1'], [3, 's_state2']), subjectID: 's',
      states: [loadedState(3, 's_state2'), loadedState(2, 's_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2), ref(3)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      kgInstance(3, 'SubjectState', { lookupLabel: 's_state2', descendedFrom: ref(2) }),
    ],
  })
  assert.equal(byId[uuid(2)][V + 'lookupLabel'], 's_state1')
  assert.equal(byId[uuid(3)][V + 'lookupLabel'], 's_state2')
  assert.deepEqual(byId[uuid(2)][V + 'descendedFrom'], ref(3))
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(3), KG + uuid(2)])
})

test('a new time point gets a label that no loaded state of the subject has, removed ones included', { skip: noPython }, () => {
  const { byId, ofType, writes } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1'], [3, 's_state2']), subjectID: 's',
      states: [loadedState(2, 's_state1'), { id: 7, age: '9' }] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2), ref(3)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      kgInstance(3, 'SubjectState', { lookupLabel: 's_state2' }),
    ],
  })
  assert.ok(!writes.some(w => w.uuid === uuid(3)), 'the removed state is not reused for the new time point')
  const fresh = ofType('SubjectState').find(st => st[V + 'lookupLabel'] === 's_state3')
  assert.ok(fresh)
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(2), fresh['@id']])
})

test('an @id that is no longer in the KG is reported and nothing is created for it', { skip: noPython }, () => {
  const { writes, output } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: [], subjectID: 'gone', states: [{ id: 2 }] }] } },
  })
  assert.equal(created(writes, 'Subject').length, 0)
  assert.equal(created(writes, 'SubjectState').length, 0)
  assert.equal(output.partial, true)
  assert.match(output.failures[0].error, /no longer in the Knowledge Graph/)
})

test('a subject from another space is not written; a state the subject links to in another space is patched there', { skip: noPython }, () => {
  const other = 'collab-d-other'
  const { writes, output } = runUpload({
    form: { subjectMetadata: { subjects: [
      { id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'shared state']), subjectID: 's', states: [loadedState(2, 'shared state')] },
      { id: 5, kgId: KG + uuid(5), loadedStates: [], subjectID: 'foreign', states: [{ id: 6 }] },
    ] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2)] }),
      { ...kgInstance(2, 'SubjectState', { lookupLabel: 'shared state' }), space: other },
      { ...kgInstance(5, 'Subject', { lookupLabel: 'foreign' }), space: other },
    ],
  })
  const statePatch = writes.find(w => w.method === 'PATCH' && w.uuid === uuid(2))
  assert.equal(statePatch.space, other)
  assert.ok(!writes.some(w => w.uuid === uuid(5)))
  assert.equal(output.failures.length, 1)
  assert.match(output.failures[0].error, /foreign.*is in the space collab-d-other/)
})

test('two form entries with the same @id: the second is not written', { skip: noPython }, () => {
  const entry = (id) => ({ id, kgId: KG + uuid(1), loadedStates: [], subjectID: 's', states: [{ id: id + 1 }] })
  const { writes, output } = runUpload({
    form: { subjectMetadata: { subjects: [entry(10), entry(20)] } },
    instances: [kgInstance(1, 'Subject', { lookupLabel: 's' })],
  })
  assert.equal(writes.filter(w => w.method === 'PATCH' && w.uuid === uuid(1)).length, 1)
  assert.match(output.failures[0].error, /written by another entry of the form/)
})

test('groups and collections: patched by @id, their state keeps its label, other states stay linked', { skip: noPython }, () => {
  const { byId, writes } = runUpload({
    form: { subjectMetadata: {
      subjectGroups: [{ id: 1, kgId: KG + uuid(10), loadedStates: loaded([11, 'Patients state']), name: 'Patients',
        groupState: { kgId: KG + uuid(11), lookupLabel: 'Patients state', ageMin: '3', ageMinUnit: KG + uuid(90) }, subjects: [] }],
      tissueCollections: [{ id: 2, kgId: KG + uuid(20), loadedStates: loaded([21, 'slices state']), collectionID: 'slices',
        collectionState: { kgId: KG + uuid(21), lookupLabel: 'slices state', attribute: [KG + uuid(92)] }, samples: [] }],
    } },
    instances: [
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'Patients', studiedState: [ref(11), ref(12)] }),
      kgInstance(11, 'SubjectGroupState', { lookupLabel: 'Patients state' }),
      kgInstance(12, 'SubjectGroupState', { lookupLabel: 'not loaded' }),
      kgInstance(20, 'TissueSampleCollection', { lookupLabel: 'slices', studiedState: [ref(21)] }),
      kgInstance(21, 'TissueSampleCollectionState', { lookupLabel: 'slices state' }),
    ],
  })
  assert.equal(created(writes, 'SubjectGroupState').length, 0)
  assert.equal(created(writes, 'TissueSampleCollectionState').length, 0)
  assert.equal(byId[uuid(11)][V + 'lookupLabel'], 'Patients state')
  assert.equal(byId[uuid(11)][V + 'age'].minValue, 3)
  assert.equal(byId[uuid(21)][V + 'lookupLabel'], 'slices state')
  assert.deepEqual(linksOf(byId[uuid(10)]), [KG + uuid(11), KG + uuid(12)])
  assert.deepEqual(linksOf(byId[uuid(20)]), [KG + uuid(21)])
})

test('age and weight without a unit are not uploaded (no default unit)', { skip: noPython }, () => {
  const { byId } = runUpload({
    form: { subjectMetadata: {
      subjectGroups: [{ id: 1, kgId: KG + uuid(10), loadedStates: loaded([11, 'G state']), name: 'G',
        groupState: { kgId: KG + uuid(11), lookupLabel: 'G state', ageMin: '3', ageMax: '9', ageMaxUnit: KG + uuid(90) }, subjects: [] }],
      tissueCollections: [],
    } },
    instances: [
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'G', studiedState: [ref(11)] }),
      kgInstance(11, 'SubjectGroupState', { lookupLabel: 'G state' }),
    ],
  })
  const age = byId[uuid(11)][V + 'age']
  assert.equal(age.maxValue, 9)
  assert.equal(age.minValue, undefined)
  assert.equal(age.minValueUnit, undefined)
})

test('what the person emptied in the form is removed in the KG, only after a clean prefill (PATCH null)', { skip: noPython }, () => {
  const make = (kgLoadedOk) => runUpload({
    form: { kgLoadedOk, dataset2: { homePage: '' }, subjectMetadata: {
      subjectGroups: [{ id: 1, kgId: KG + uuid(10), loadedStates: loaded([11, 'G state']), name: 'G',
        groupState: { kgId: KG + uuid(11), lookupLabel: 'G state' }, subjects: [] }],
      tissueCollections: [],
    } },
    dsvProps: { homepage: { '@id': 'https://example.org' } },
    instances: [
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'G', studiedState: [ref(11)], additionalRemarks: 'old remark' }),
      kgInstance(11, 'SubjectGroupState', { lookupLabel: 'G state', age: { minValue: 3 } }),
    ],
  })
  const on = make(true).byId
  assert.equal(on[uuid(11)][V + 'age'], undefined)
  assert.equal(on[uuid(10)][V + 'additionalRemarks'], undefined)
  assert.equal(on[DSV][V + 'homepage'], undefined)
  const off = make(false).byId
  assert.deepEqual(off[uuid(11)][V + 'age'], { minValue: 3 })
  assert.equal(off[uuid(10)][V + 'additionalRemarks'], 'old remark')
  assert.ok(off[DSV][V + 'homepage'])
})

test('a tissue sample: patched by @id, a removed state unlinked and listed', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { tissueSamples: [{ id: 1, kgId: KG + uuid(30), loadedStates: loaded([31, 'ts fresh'], [32, 'ts fixed']), sampleID: 'ts',
      states: [loadedState(31, 'ts fresh')] }] } },
    instances: [
      kgInstance(30, 'TissueSample', { lookupLabel: 'ts', studiedState: [ref(31), ref(32)] }),
      kgInstance(31, 'TissueSampleState', { lookupLabel: 'ts fresh' }),
      kgInstance(32, 'TissueSampleState', { lookupLabel: 'ts fixed' }),
    ],
  })
  assert.deepEqual(linksOf(byId[uuid(30)]), [KG + uuid(31)])
  assert.deepEqual(output.unlinked.map(u => [u.type, u.label, u.unlinkedFrom]), [['TissueSampleState', 'ts fixed', "tissue sample 'ts'"]])
})

test('a specimen no longer in the form is unlinked from the dataset version and listed', { skip: noPython }, () => {
  const { output, byId } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'a_state1']), subjectID: 'a', states: [loadedState(2, 'a_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'a', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'a_state1' }),
      kgInstance(3, 'Subject', { lookupLabel: 'b' }),
    ],
    dsvProps: { studiedSpecimen: [ref(1), ref(3)] },
  })
  assert.deepEqual([].concat(byId[DSV][V + 'studiedSpecimen']).map(x => x['@id']), [KG + uuid(1)])
  assert.ok(byId[uuid(3)], 'the subject is still in the KG')
  assert.deepEqual(output.unlinked, [{ type: 'Subject', id: KG + uuid(3), label: 'b', unlinkedFrom: 'dataset version' }])
})

// ── the form after a submission, stale @ids and copied entries ───────────────────────────
const specimensOf = (byId) => [].concat(byId[DSV][V + 'studiedSpecimen'] || []).map(x => x['@id'])
const resultOf = (output, key) => output.results.find(r => r[key])?.[key]
// the KG after one run, as the instances to start the next run with (runUpload adds the dataset version itself)
const carriedOver = (run) => ({
  instances: run.instances.filter(i => ![KG + DSV, KG + DATASET].includes(i['@id'])),
  dsvProps: { studiedSpecimen: run.byId[DSV][V + 'studiedSpecimen'] },
})

test('a second submission from the same form writes to the instances of the first and unlinks a removed time point', { skip: noPython }, () => {
  const unit = KG + uuid(90)
  const subject = { id: 1, subjectID: 'm1', states: [
    { id: 11, age: '5', ageUnit: unit }, { id: 12, age: '10', ageUnit: unit }, { id: 13, age: '20', ageUnit: unit },
  ] }
  const first = runUpload({ form: { subjectMetadata: { subjects: [subject] } } })
  const form = applyWrittenIdentities({ subjects: [subject] }, first.output.writtenEntries)
  const [entry] = form.subjects
  assert.equal(entry.kgId, first.ofType('Subject')[0]['@id'])
  assert.deepEqual(entry.loadedStates.map(st => st.lookupLabel), ['m1_state1', 'm1_state2', 'm1_state3'])
  const [state1, state2, state3] = entry.states

  const second = runUpload({
    form: { subjectMetadata: { subjects: [{ ...entry, states: [state1, state3] }] } },
    ...carriedOver(first),
  })
  assert.equal(created(second.writes, 'Subject').length, 0)
  assert.equal(created(second.writes, 'SubjectState').length, 0)
  const subjectUuid = entry.kgId.split('/').pop()
  assert.deepEqual(linksOf(second.byId[subjectUuid]), [state1.kgId, state3.kgId])
  const third = second.byId[state3.kgId.split('/').pop()]
  assert.equal(third[V + 'lookupLabel'], 'm1_state3')
  assert.equal(third[V + 'age'].value, 20)
  assert.deepEqual(second.output.unlinked, [{ type: 'SubjectState', id: state2.kgId, label: 'm1_state2', unlinkedFrom: "subject 'm1'" }])
  assert.deepEqual(specimensOf(second.byId), [entry.kgId])
})

test('a subject whose @id is no longer in the KG keeps its link from the dataset version, and the result says so', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { subjects: [
      { id: 1, kgId: KG + uuid(1), loadedStates: [], subjectID: 'gone', states: [{ id: 2 }] },
      subjectForm('new'),
    ] } },
    instances: [kgInstance(5, 'Subject', { lookupLabel: 'not in the form' })],
    dsvProps: { studiedSpecimen: [ref(1), ref(5)] },
  })
  const fresh = Object.values(byId).find(i => i[V + 'lookupLabel'] === 'new')
  assert.deepEqual(specimensOf(byId), [fresh['@id'], KG + uuid(1)])
  assert.deepEqual(resultOf(output, 'keptSpecimenLinks').kept, [KG + uuid(1)])
  assert.deepEqual(output.unlinked.map(u => u.id), [KG + uuid(5)])
  assert.equal(output.partial, true)
})

test('a subject group whose @id is no longer in the KG keeps its link and the links of its subjects', { skip: noPython }, () => {
  const { byId, output, writes } = runUpload({
    form: { subjectMetadata: {
      subjectGroups: [{ id: 1, kgId: KG + uuid(10), loadedStates: [], name: 'G', groupState: {},
        subjects: [{ id: 2, kgId: KG + uuid(1), loadedStates: [], subjectID: 'member', states: [{ id: 3 }] }] }],
      subjects: [subjectForm('new')],
    } },
    instances: [kgInstance(1, 'Subject', { lookupLabel: 'member' }), kgInstance(5, 'Subject', { lookupLabel: 'not in the form' })],
    dsvProps: { studiedSpecimen: [ref(10), ref(1), ref(5)] },
  })
  assert.ok(!writes.some(w => w.uuid === uuid(1)), 'the member of a group that is not written is not written')
  const fresh = Object.values(byId).find(i => i[V + 'lookupLabel'] === 'new')
  assert.deepEqual(specimensOf(byId), [fresh['@id'], KG + uuid(10), KG + uuid(1)])
  assert.deepEqual(output.unlinked.map(u => u.id), [KG + uuid(5)])
})

for (const copyFirst of [true, false]) {
  test(`a copy of a loaded subject with the same ID is refused, ${copyFirst ? 'before' : 'after'} the original`, { skip: noPython }, () => {
    const original = { id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1']), subjectID: 's', states: [loadedState(2, 's_state1')] }
    const copy = { id: 7, subjectID: 's', states: [{ id: 8, age: '99' }] }
    const { writes, byId, output } = runUpload({
      form: { subjectMetadata: { subjects: copyFirst ? [copy, original] : [original, copy] } },
      instances: [
        kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2)] }),
        kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      ],
    })
    assert.equal(writes.filter(w => w.method === 'PATCH' && w.uuid === uuid(1)).length, 1)
    assert.equal(created(writes, 'Subject').length, 0)
    assert.equal(created(writes, 'SubjectState').length, 0)
    assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(2)])
    assert.deepEqual(specimensOf(byId), [KG + uuid(1)])
    assert.equal(output.failures.length, 1)
    assert.match(output.failures[0].error, /same label as .*another entry of the form/)
  })
}

test('an author that carries the kgId of its Person is that Person, whatever the name in the form; a stale kgId falls back to the name', { skip: noPython }, () => {
  const person = kgInstance(5, 'Person', { givenName: 'Ann', familyName: 'Lee' })
  const form = (kgId) => ({ contribution: { authors: [{ id: 1, kgId, isCustom: true, firstName: 'Anne', lastName: 'Leigh', orcid: '' }] } })
  const tracked = runUpload({ form: form(KG + uuid(5)), instances: [person] })
  assert.deepEqual(tracked.ofType('Person').map(i => i['@id']), [KG + uuid(5)])            // no second Person was created
  const dataset = tracked.byId[DATASET]
  assert.deepEqual(dataset[V + 'author'], [{ '@id': KG + uuid(5) }])
  const stale = runUpload({ form: form(KG + uuid(99)), instances: [person] })
  assert.equal(stale.ofType('Person').length, 2)                                            // the kgId is gone: looked up by name, created
})

// ── what the person removed in the form is deleted in the KG ─────────────────────────────────────────────────────
const removedKg = (...items) => items.map(([n, label, kind]) => ({ kgId: KG + uuid(n), label, kind }))

test('a time point the person removed is unlinked and deleted; the subject and its other time point stay', { skip: noPython }, () => {
  const { byId, output, writes } = runUpload({
    form: { subjectMetadata: { removedKg: removedKg([3, 's_state2', 'subject state']), subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 's_state1'], [3, 's_state2']), subjectID: 's',
      states: [loadedState(2, 's_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 's', studiedState: [ref(2), ref(3)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 's_state1' }),
      kgInstance(3, 'SubjectState', { lookupLabel: 's_state2', descendedFrom: ref(2) }),
    ],
  })
  assert.ok(!byId[uuid(3)], 'the removed state is gone from the KG')
  assert.ok(byId[uuid(1)] && byId[uuid(2)])
  assert.deepEqual(linksOf(byId[uuid(1)]), [KG + uuid(2)])
  assert.deepEqual(output.deleted, [{ id: KG + uuid(3), label: 's_state2', type: 'SubjectState' }])
  assert.deepEqual(output.notDeleted, [])
})

test('a subject the person removed is deleted with its time points', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { removedKg: removedKg([3, 'b', 'subject'], [4, 'b_state1', 'subject state']), subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'a_state1']), subjectID: 'a', states: [loadedState(2, 'a_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'a', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'a_state1' }),
      kgInstance(3, 'Subject', { lookupLabel: 'b', studiedState: [ref(4)] }),
      kgInstance(4, 'SubjectState', { lookupLabel: 'b_state1' }),
    ],
    dsvProps: { studiedSpecimen: [ref(1), ref(3)] },
  })
  assert.ok(!byId[uuid(3)] && !byId[uuid(4)], 'both are gone')
  assert.deepEqual(specimensOf(byId), [KG + uuid(1)])
  assert.deepEqual(output.deleted.map(d => d.label).sort(), ['b', 'b_state1'])
  assert.equal(output.partial, false)
})

test('a specimen that was not removed by the person is never deleted, even when the form does not have it', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'a_state1']), subjectID: 'a', states: [loadedState(2, 'a_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'a', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'a_state1' }),
      kgInstance(3, 'Subject', { lookupLabel: 'curator-added' }),
    ],
    dsvProps: { studiedSpecimen: [ref(1), ref(3)] },
  })
  assert.ok(byId[uuid(3)])
  assert.deepEqual(output.deleted, [])
})

test('what something else still links to is kept, with the reason; what was written again is kept too', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { removedKg: removedKg([3, 'b', 'subject'], [1, 'a', 'subject']), subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'a_state1']), subjectID: 'a', states: [loadedState(2, 'a_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'a', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'a_state1' }),
      kgInstance(3, 'Subject', { lookupLabel: 'b' }),
      kgInstance(4, 'TissueSample', { lookupLabel: 'ts-of-b', origin: ref(3) }),
    ],
    dsvProps: { studiedSpecimen: [ref(1), ref(3)] },
  })
  assert.ok(byId[uuid(3)] && byId[uuid(1)], 'both are still in the KG')
  assert.deepEqual(output.deleted, [])
  assert.deepEqual(output.notDeleted.map(d => [d.label, d.reason]).sort(), [
    ['a', 'It was written again in this submission.'],
    ['b', 'Still linked from: ts-of-b.'],
  ])
})

test('an instance in another space or of another type is not deleted', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: { removedKg: removedKg([3, 'elsewhere', 'subject'], [4, 'a person', 'subject']), subjects: [{ id: 1, kgId: KG + uuid(1), loadedStates: loaded([2, 'a_state1']), subjectID: 'a', states: [loadedState(2, 'a_state1')] }] } },
    instances: [
      kgInstance(1, 'Subject', { lookupLabel: 'a', studiedState: [ref(2)] }),
      kgInstance(2, 'SubjectState', { lookupLabel: 'a_state1' }),
      { ...kgInstance(3, 'Subject', { lookupLabel: 'elsewhere' }), space: 'collab-d-other' },
      kgInstance(4, 'Person', { givenName: 'Ann', familyName: 'Lee' }),
    ],
  })
  assert.ok(byId[uuid(3)] && byId[uuid(4)])
  assert.deepEqual(output.notDeleted.map(d => d.reason).sort(), ["It is in another space than this dataset's collab space.", 'It is not a subject, tissue sample or one of their states.'])
})

test('groups, collections, tissue samples and their states the person removed are deleted', { skip: noPython }, () => {
  const { byId, output } = runUpload({
    form: { subjectMetadata: {
      removedKg: removedKg(
        [12, 'not loaded', 'group state'], [30, 'ts', 'tissue sample'], [31, 'ts fresh', 'tissue sample state'],
        [22, 'old', 'tissue sample collection'], [23, 'old state', 'collection state'],
        [13, 'Old group', 'subject group'], [14, 'Old group state', 'group state']),
      subjectGroups: [{ id: 1, kgId: KG + uuid(10), loadedStates: loaded([11, 'Patients state'], [12, 'not loaded']), name: 'Patients',
        groupState: { kgId: KG + uuid(11), lookupLabel: 'Patients state' }, subjects: [] }],
      tissueCollections: [{ id: 2, kgId: KG + uuid(20), loadedStates: loaded([21, 'slices state']), collectionID: 'slices',
        collectionState: { kgId: KG + uuid(21), lookupLabel: 'slices state' }, samples: [] }],
    } },
    instances: [
      kgInstance(10, 'SubjectGroup', { lookupLabel: 'Patients', studiedState: [ref(11), ref(12)] }),
      kgInstance(11, 'SubjectGroupState', { lookupLabel: 'Patients state' }),
      kgInstance(12, 'SubjectGroupState', { lookupLabel: 'not loaded' }),
      kgInstance(13, 'SubjectGroup', { lookupLabel: 'Old group', studiedState: [ref(14)] }),
      kgInstance(14, 'SubjectGroupState', { lookupLabel: 'Old group state' }),
      kgInstance(20, 'TissueSampleCollection', { lookupLabel: 'slices', studiedState: [ref(21)] }),
      kgInstance(21, 'TissueSampleCollectionState', { lookupLabel: 'slices state' }),
      kgInstance(22, 'TissueSampleCollection', { lookupLabel: 'old', studiedState: [ref(23)] }),
      kgInstance(23, 'TissueSampleCollectionState', { lookupLabel: 'old state' }),
      kgInstance(30, 'TissueSample', { lookupLabel: 'ts', studiedState: [ref(31)] }),
      kgInstance(31, 'TissueSampleState', { lookupLabel: 'ts fresh' }),
    ],
    dsvProps: { studiedSpecimen: [ref(10), ref(13), ref(20), ref(22), ref(30)] },
  })
  for (const n of [12, 13, 14, 22, 23, 30, 31]) assert.ok(!byId[uuid(n)], `${n} is deleted`)
  for (const n of [10, 11, 20, 21]) assert.ok(byId[uuid(n)], `${n} stays`)
  assert.deepEqual(specimensOf(byId), [KG + uuid(10), KG + uuid(20)])
  assert.deepEqual(output.deleted.map(d => d.type).sort(), [
    'SubjectGroup', 'SubjectGroupState', 'SubjectGroupState', 'TissueSample', 'TissueSampleCollection', 'TissueSampleCollectionState', 'TissueSampleState'])
  assert.deepEqual(output.notDeleted, [])
})

test('age, weight, time since the previous time point and age ranges are written as numbers', { skip: noPython }, () => {
  const unit = KG + uuid(90)
  const { ofType } = runUpload({
    form: { subjectMetadata: {
      subjects: [{ id: 1, subjectID: 'm1', states: [
        { id: 11, age: '21', ageUnit: unit, weight: ' 2,5 ', weightUnit: unit },
        { id: 12, age: '0.5', ageUnit: unit, relativeTimeValue: '3', relativeTimeUnit: unit },
      ] }],
      subjectGroups: [{ id: 2, name: 'G', groupState: { ageMin: '7', ageMinUnit: unit, ageMax: '1,5', ageMaxUnit: unit }, subjects: [] }],
      tissueCollections: [{ id: 3, collectionID: 'C', collectionState: { ageMin: '10', ageMinUnit: unit }, samples: [] }],
      tissueSamples: [{ id: 4, sampleID: 'ts', states: [{ id: 41, age: '4', ageUnit: unit, weight: '0,25', weightUnit: unit }] }],
    } },
  })
  const stateOf = (type, label) => ofType(type).find(i => i[V + 'lookupLabel'] === label)
  const first = stateOf('SubjectState', 'm1_state1')
  const second = stateOf('SubjectState', 'm1_state2')
  assert.equal(first[V + 'age'].value, 21)
  assert.equal(first[V + 'weight'].value, 2.5)
  assert.equal(second[V + 'age'].value, 0.5)
  assert.equal(second[V + 'relativeTimeIndication'].value, 3)
  assert.deepEqual([stateOf('SubjectGroupState', 'G_state')[V + 'age'].minValue, stateOf('SubjectGroupState', 'G_state')[V + 'age'].maxValue], [7, 1.5])
  assert.equal(stateOf('TissueSampleCollectionState', 'C_state')[V + 'age'].minValue, 10)
  const sampleState = stateOf('TissueSampleState', 'ts_state1')
  assert.equal(sampleState[V + 'age'].value, 4)
  assert.equal(sampleState[V + 'weight'].value, 0.25)
})
