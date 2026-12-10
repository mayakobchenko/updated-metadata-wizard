// Runs server/routes/python_scripts/python_upload_json.py against the in-memory Knowledge Graph of
// tests/fake-kg/requests (see its docstring) and checks which instances the script creates and patches.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
function runUpload({ form, instances = [], goneOnPatch = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'upload-script-'))
  try {
    const statePath = path.join(dir, 'state.json')
    const logPath = path.join(dir, 'log.jsonl')
    const formPath = path.join(dir, 'form.json')
    writeFileSync(statePath, JSON.stringify({
      instances: [
        { '@id': KG + DSV, '@type': [T + 'DatasetVersion'], space: SPACE },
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
