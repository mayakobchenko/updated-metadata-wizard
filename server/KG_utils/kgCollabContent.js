// Reads what the Knowledge Graph holds for one dataset version (the dataset version, its parent Dataset and the instances
// in its collab space "collab-d-<id>") with the logged-in person's own token, and turns it into wizard form data.
import { buildFormFromKg, uuidOf, V, T } from './kgContentToForm.js'
import logger from '../logger.js'

const KG = process.env.KG_CORE_API || 'https://core.kg.ebrains.eu/v3/instances'

export class KgReadError extends Error {
  constructor(message, status = 502, code = 'KG_ERROR') { super(message); this.status = status; this.code = code }
}

async function kgGet(token, url, tries = 3) {
  let last = null
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(30000) })
      if (r.status < 500) return r
      last = `HTTP ${r.status}`
    } catch (e) { last = e.message }
    if (i < tries) await new Promise(res => setTimeout(res, 1000 * i))
  }
  throw new KgReadError(`The Knowledge Graph could not be reached (${last}).`, 502, 'KG_UNREACHABLE')
}

async function getInstance(token, id) {
  const r = await kgGet(token, `${KG}/${id}?stage=IN_PROGRESS`)
  if (r.status === 404) return null
  if (r.status === 401) throw new KgReadError('Your EBRAINS login has ended. Please log in again.', 401, 'SESSION_EXPIRED')
  if (r.status === 403) throw new KgReadError(`Your account is not allowed to read ${id} in the Knowledge Graph.`, 403, 'NO_READ_ACCESS')
  if (!r.ok) throw new KgReadError(`The Knowledge Graph answered ${r.status} for ${id}.`)
  return (await r.json()).data || null
}

async function listSpace(token, space, type) {
  const out = []
  for (let from = 0; ; from += 100) {
    const r = await kgGet(token, `${KG}?stage=IN_PROGRESS&space=${encodeURIComponent(space)}&type=${encodeURIComponent(T + type)}&size=100&from=${from}`)
    if (r.status === 401) throw new KgReadError('Your EBRAINS login has ended. Please log in again.', 401, 'SESSION_EXPIRED')
    if (r.status === 403) throw new KgReadError(`Your account is not allowed to read the collab space ${space}.`, 403, 'NO_READ_ACCESS')
    if (!r.ok) throw new KgReadError(`The Knowledge Graph answered ${r.status} when listing ${type} in ${space}.`)
    const page = (await r.json()).data || []
    out.push(...page)
    if (page.length < 100) return out
  }
}

// Bulk read: POST <core>/instancesByIds?stage=IN_PROGRESS with a list of UUIDs answers { data: { <uuid>: { data, error } } }
// (the call of get_by_ids in the EBRAINS KG Python client). One request replaces up to BULK_CHUNK single reads. If the
// KG answers anything else than that, the bulk read is switched off for a while and every instance is read one by
// one as before, so a change in the KG can slow the loading down but never break it.
const KG_ROOT = KG.replace(/\/instances\/?$/, '')
const BULK_CHUNK = 50
const BULK_OFF_MS = 10 * 60 * 1000
let bulkOffUntil = 0
export const _bulkReset = () => { bulkOffUntil = 0 }

// { <uuid>: instance | null } for these ids, or null when the bulk read cannot be used
async function getBulk(token, ids) {
  if (Date.now() < bulkOffUntil) return null
  try {
    const r = await fetch(`${KG_ROOT}/instancesByIds?stage=IN_PROGRESS`, {
      method: 'POST', body: JSON.stringify(ids), signal: AbortSignal.timeout(60000),
      headers: { Authorization: `Bearer ${token}`, accept: 'application/json', 'Content-Type': 'application/json' },
    })
    if (r.status === 401) throw new KgReadError('Your EBRAINS login has ended. Please log in again.', 401, 'SESSION_EXPIRED')
    const data = r.ok ? (await r.json())?.data : null
    if (!data || typeof data !== 'object' || !ids.some(id => id in data)) throw new Error(`unexpected answer (HTTP ${r.status})`)
    return Object.fromEntries(ids.map(id => [id, data[id]?.data || null]))      // an entry with an error (not found, not allowed) is null, as with a single read
  } catch (e) {
    if (e.code === 'SESSION_EXPIRED') throw e
    bulkOffUntil = Date.now() + BULK_OFF_MS
    logger.warn(`[kgcollab] the bulk read of the Knowledge Graph is not used for ${BULK_OFF_MS / 60000} min: ${e.message}`)
    return null
  }
}

// runs fn on the items, this many at the same time
async function inParallel(items, limit, fn) {
  let next = 0
  const worker = async () => { while (next < items.length) await fn(items[next++]) }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

// reads the instances that are not in byId yet: in bulk, a few chunks at the same time; one by one when bulk is not possible
async function getMany(token, ids, byId, limit = 8) {
  const todo = [...new Set(ids)].filter(id => id && !(id in byId))
  const chunks = []
  for (let i = 0; i < todo.length; i += BULK_CHUNK) chunks.push(todo.slice(i, i + BULK_CHUNK))
  await inParallel(chunks, 4, async (chunk) => {
    const got = await getBulk(token, chunk)
    if (got) { Object.assign(byId, got); return }
    await inParallel(chunk, limit, async (id) => {
      try { byId[id] = await getInstance(token, id) || null } catch (e) { if (e.code === 'SESSION_EXPIRED') throw e; byId[id] = null }
    })
  })
}

const refs = (inst, name) => (Array.isArray(inst?.[V + name]) ? inst[V + name] : inst?.[V + name] ? [inst[V + name]] : []).map(uuidOf).filter(Boolean)

export async function fetchCollabContent(token, dsvId) {
  const started = Date.now()
  const id = String(dsvId).toLowerCase()
  const space = `collab-d-${id}`
  const TYPES = ['Subject', 'SubjectGroup', 'TissueSample', 'TissueSampleCollection',
    'SubjectState', 'SubjectGroupState', 'TissueSampleState', 'TissueSampleCollectionState']

  // these three do not depend on each other: they run at the same time
  const dsvP = getInstance(token, id)
  // the parent Dataset (it points to the dataset version with hasVersion)
  const datasetP = (async () => {
    try {
      const r = await kgGet(token, `${KG}/${id}/neighbors?stage=IN_PROGRESS`)
      if (r.ok) {
        const found = ((await r.json()).data?.inbound || []).find(x => (x.types || []).includes(T + 'Dataset'))
        if (found) return await getInstance(token, found.id)
      }
    } catch (e) { if (e.code === 'SESSION_EXPIRED') throw e }
    return null
  })()
  // the specimen of the collab space, and all their states, in a few list requests (not one request per state)
  const listP = Promise.all(TYPES.map(type => listSpace(token, space, type)))
  for (const p of [datasetP, listP]) p.catch(() => {})       // when the dataset version is not readable, their errors are not reported

  const dsv = await dsvP
  if (!dsv) throw new KgReadError(`The dataset version ${id} was not found in the Knowledge Graph.`, 404, 'NOT_FOUND')
  const dataset = await datasetP
  const listedAll = await listP

  const byId = {}
  const listed = Object.fromEntries(TYPES.map((type, i) => [type, listedAll[i]]))
  for (const type of TYPES) {
    if (type.endsWith('State')) for (const st of listed[type]) { const u = uuidOf(st['@id']); if (u) byId[u] = st }
  }
  const subjects = listed.Subject

  // everything else the form needs to name: persons, organisations, DOIs, strains, diseases
  const copyright = [].concat(dsv[V + 'copyright'] || [])[0]
  const personIds = [...refs(dataset, 'author'), ...refs(dataset, 'custodian'),
    ...[].concat(dsv[V + 'otherContribution'] || []).flatMap(c => refs(c, 'contributor')),
    ...(copyright ? refs(copyright, 'holder') : [])]
  const specimen = [...subjects, ...listed.TissueSample, ...listed.TissueSampleCollection]
  await getMany(token, [...personIds, ...refs(dsv, 'relatedPublication'), ...specimen.flatMap(x => refs(x, 'species')),
    // states that are not in the listing (a state that lives in another space is still read)
    ...specimen.flatMap(x => refs(x, 'studiedState')), ...listed.SubjectGroup.flatMap(x => refs(x, 'studiedState'))], byId)
  await getMany(token, [
    ...personIds.flatMap(p => refs(byId[p], 'digitalIdentifier')),
    ...Object.values(byId).filter(x => x && !(x['@type'] || []).some(t => /Person|ORCID|DOI|Organization/.test(t))).flatMap(x => refs(x, 'pathology')),
    ...specimen.flatMap(x => refs(x, 'species')).flatMap(sp => refs(byId[sp], 'species')),
  ], byId)

  logger.info(`[kgcollab] read ${Object.keys(byId).length + subjects.length + listed.TissueSample.length} instances for ${id} in ${Date.now() - started} ms`)
  return buildFormFromKg({ dsvId: id, dsv, dataset, byId, subjects, groups: listed.SubjectGroup, samples: listed.TissueSample, collections: listed.TissueSampleCollection })
}
