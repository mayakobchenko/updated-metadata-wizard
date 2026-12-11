// Adds what the Knowledge Graph holds for a dataset version (see server/KG_utils/kgContentToForm.js) to the data of the
// form WITHOUT taking anything away from it:
//   - a field that the form already has stays as it is (the draft / the person's entries win), an empty one is filled;
//   - lists of plain values (techniques, data types, ...) get the missing values added;
//   - lists of people, subjects, channels and publications get the entries added that are not in the form yet
//     (matched by ORCID or name, subject ID, channel text, DOI). Subjects, groups, tissue samples and collections that
//     carry the @id of a Knowledge Graph instance (`kgId`, see server/KG_utils/kgContentToForm.js) are matched by that
//     @id first, so a subject renamed in the draft is still the same entry as its Knowledge Graph copy.
// With { prefer: 'kg' } the Knowledge Graph comes first (the default of the wizard): it wins where it has a value, because a
// curator may have changed it since the first submission. What only the form has (a draft, the curation request answer, what the
// person typed) is added: empty fields are filled, entries the Knowledge Graph does not have stay and are created on the next
// submission. Entries are matched by the @id of their Knowledge Graph instance (`kgId`), else by name / ID, and a match
// gets the `kgId`, so from then on the draft tracks the instance and nothing is created twice. Local ids (`id`, the links
// between a sample and its subject) always stay those of the form.

import { removedKgEntries, trackKgIds, withoutKgIds } from './kgIdentity.js'

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
export const isEmpty = (v) => v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0) || (isPlain(v) && Object.keys(v).length === 0)
const lc = (s) => String(s ?? '').trim().toLowerCase()
const orcid = (s) => lc(s).replace(/^https?:\/\/orcid\.org\//, '')
const doi = (s) => lc(s).replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/^doi:/, '')
const person = (p) => orcid(p?.orcid) || lc(`${p?.firstName || ''} ${p?.lastName || p?.familyName || ''}`)

// path -> how to recognise "the same entry"
const KEYED = {
  'contribution.authors': person,
  'contribution.contributor.othercontr': person,
  'dataset2.supportChannels': (e) => lc(e?.newChannel),
  'dataset2.relatedPublications': (e) => doi(e?.newPublication),
  'subjectMetadata.subjects': (e) => lc(e?.subjectID),
  'subjectMetadata.subjectGroups': (e) => lc(e?.name),
  'subjectMetadata.tissueSamples': (e) => lc(e?.sampleID),
  'subjectMetadata.tissueCollections': (e) => lc(e?.collectionID),
  'subjectMetadata.subjectGroups[].subjects': (e) => lc(e?.subjectID),
  'subjectMetadata.tissueCollections[].samples': (e) => lc(e?.sampleID),
}
const KEEP_LOCAL = new Set(['id', 'linkedSubjectId', 'linkedSubjectStateId', 'linkedSampleIds'])   // ids of the form: never taken from the KG form
const isObj = (v) => v !== null && typeof v === 'object'
// entries that are in both: the form's entry stays, but the members that only the Knowledge Graph has are added
const MATCHED = {
  'subjectMetadata.subjectGroups': { list: 'subjects', key: (e) => lc(e?.subjectID), counts: 'subjects' },
  'subjectMetadata.tissueCollections': { list: 'samples', key: (e) => lc(e?.sampleID), counts: 'other' },
}
const NEVER_CHANGE = new Set(['datasetVersionId'])

// The counterpart of entry `x` in the list `k`: the entry with the same kgId, else the entry with the same key unless
// both have a kgId and the two differ (two Knowledge Graph instances are never the same entry).
const counterpartFinder = (k, keyOf) => {
  const byKey = new Map(k.map(e => [keyOf(e), e]))
  const byKgId = new Map(k.filter(e => e?.kgId).map(e => [e.kgId, e]))
  return (x) => {
    if (x?.kgId && byKgId.has(x.kgId)) return byKgId.get(x.kgId)
    const c = byKey.get(keyOf(x))
    return c && (!c.kgId || !x?.kgId || c.kgId === x.kgId) ? c : undefined
  }
}
// What already identifies the entries of a list: their keys and their kgIds
const identities = (list, keyOf) => new Set(list.flatMap(e => [keyOf(e), e?.kgId].filter(Boolean)))
const isKnown = (known, e, keyOf) => (e?.kgId && known.has(e.kgId)) || known.has(keyOf(e))

export function mergeKgIntoForm(base, kg, { prefer = 'base' } = {}) {
  const added = { fields: 0, authors: 0, subjects: 0, contributors: 0, other: 0, updated: 0 }
  const kgFirst = prefer === 'kg'
  const count = (path, n) => {
    if (path === 'contribution.authors') added.authors += n
    else if (/\.states$/.test(path)) added.other += n
    else if (/^subjectMetadata\.(subjects|subjectGroups|tissueSamples|tissueCollections)(\[\]\.(subjects|samples))?$/.test(path)) added.subjects += n
    else if (path === 'contribution.contributor.othercontr') added.contributors += n
    else added.other += n
  }
  const walk = (b, k, path) => {
    if (isEmpty(k)) return b
    if (isEmpty(b)) {
      if (isPlain(k)) {      // nothing there yet: take it, but count what comes in
        const out = {}
        for (const key of Object.keys(k)) { if (NEVER_CHANGE.has(key) && !path) continue; out[key] = walk(undefined, k[key], path ? `${path}.${key}` : key) }
        return out
      }
      if (Array.isArray(k)) count(path, k.length); else added.fields += 1
      return k
    }
    if (isPlain(b) && isPlain(k)) {
      const out = { ...b }
      for (const key of Object.keys(k)) {
        if (NEVER_CHANGE.has(key) && !path) continue
        if (kgFirst && KEEP_LOCAL.has(key) && !isEmpty(b[key])) continue
        out[key] = walk(b[key], k[key], path ? `${path}.${key}` : key)
      }
      return out
    }
    if (kgFirst && Array.isArray(b) && Array.isArray(k)) return mergeLists(b, k, path)
    if (Array.isArray(b) && Array.isArray(k)) {
      const keyOf = KEYED[path]
      if (!keyOf) {
        const seen = new Set(b.map(x => JSON.stringify(x)))
        const extra = k.filter(x => { const id = JSON.stringify(x); if (seen.has(id)) return false; seen.add(id); return true })
        if (extra.length) count(path, extra.length)
        return [...b, ...extra]
      }
      const known = identities(b, keyOf)
      const extra = k.filter(x => { const id = keyOf(x); if (!id || isKnown(known, x, keyOf)) return false; known.add(id); if (x?.kgId) known.add(x.kgId); return true })
      if (extra.length) count(path, extra.length)
      const hook = MATCHED[path]
      const counterpart = counterpartFinder(k, keyOf)
      if (prefer === 'kg') {
        // the Knowledge Graph's entry replaces the form's entry for the same person / subject / ...
        return [...b.map(x => counterpart(x) || x), ...extra]
      }
      if (hook) {
        return [...b.map(x => {
          const other = counterpart(x)
          if (!other) return x
          const have = identities(x[hook.list] || [], hook.key)
          const more = (other[hook.list] || []).filter(m => { const id = hook.key(m); return id && !isKnown(have, m, hook.key) })
          if (!more.length) return x
          if (hook.counts === 'subjects') added.subjects += more.length; else added.other += more.length
          return { ...x, [hook.list]: [...(x[hook.list] || []), ...more] }
        }), ...extra]
      }
      return [...b, ...extra]
    }
    if (kgFirst) { if (b !== k) added.updated += 1; return k }
    return b            // the form has a value: it stays
  }
  // Knowledge Graph first: the lists of the form and of the Knowledge Graph
  const mergeLists = (b, k, path) => {
    const name = path.split('.').pop()
    if (name === 'loadedStates') return k
    if (!b.some(isObj) && !k.some(isObj)) { if (JSON.stringify(b) !== JSON.stringify(k)) added.updated += 1; return k }    // plain values: the Knowledge Graph's list
    if (/\.states$/.test(path)) {          // the time points of a subject: the same kgId, else the same position
      const used = new Set()
      const merged = b.map((x, i) => {
        let j = x?.kgId ? k.findIndex(st => st.kgId === x.kgId) : -1
        if (j < 0 && k[i] && (!x?.kgId || !k[i].kgId)) j = i
        if (j < 0 || used.has(j)) return x
        used.add(j)
        return walk(x, k[j], `${path}[]`)
      })
      const extra = k.filter((_, j) => !used.has(j))
      if (extra.length) count(path, extra.length)
      return [...merged, ...extra]
    }
    const keyOf = KEYED[path]
    if (!keyOf) {
      const seen = new Set(b.map(x => JSON.stringify(x)))
      const extra = k.filter(x => { const id = JSON.stringify(x); if (seen.has(id)) return false; seen.add(id); return true })
      if (extra.length) count(path, extra.length)
      return [...b, ...extra]
    }
    const known = identities(b, keyOf)
    const extra = k.filter(x => { const id = keyOf(x); if (!id || isKnown(known, x, keyOf)) return false; known.add(id); if (x?.kgId) known.add(x.kgId); return true })
    if (extra.length) count(path, extra.length)
    const counterpart = counterpartFinder(k, keyOf)
    return [...b.map(x => { const other = counterpart(x); return other ? walk(x, other, `${path}[]`) : x }), ...extra]
  }
  if (kgFirst && kg?.subjectMetadata) {
    // what the person removed from the form and the KG still has is deleted at the next submission: it does not come back
    const removed = new Set(removedKgEntries(base?.subjectMetadata).map(e => e.kgId))
    kg = { ...kg, subjectMetadata: withoutKgIds(kg.subjectMetadata, removed) }
  }
  const data = walk(base || {}, kg || {}, '')
  if (data.subjectMetadata) data.subjectMetadata = relinkSamples(data.subjectMetadata, kg?.subjectMetadata)
  if (kgFirst && data.subjectMetadata) data.subjectMetadata = trackKgIds(data.subjectMetadata)
  const total = added.fields + added.authors + added.subjects + added.contributors + added.other + added.updated
  return { data, added, changed: total > 0 }
}

// A tissue sample or collection that comes from the Knowledge Graph points to the subject (and time point) by the ids of
// the Knowledge Graph's copy of the form. When the form already has that subject under another id (a draft), the link is
// moved to the form's subject, matched by subject ID and by the position of the time point.
function relinkSamples(sm, kgSm) {
  if (!kgSm) return sm
  const lcid = (x) => lc(x?.subjectID)
  const all = (m) => [...(m?.subjects || []), ...(m?.subjectGroups || []).flatMap(g => g.subjects || [])]
  const findMine = counterpartFinder(all(sm), lcid)
  const validIds = new Set(all(sm).map(x => x.id))
  const idMap = new Map()      // KG form's subject id -> { subject, states: Map(kg state id -> state id here) }
  for (const k of all(kgSm)) {
    const m = findMine(k)
    if (!m) continue
    // the same time point: the state with the same kgId, else the one at the same position
    const stateHere = (st, i) => (st.kgId && (m.states || []).find(x => x.kgId === st.kgId)) || (m.states || [])[i] || (m.states || [])[0]
    const states = new Map((k.states || []).map((st, i) => [st.id, stateHere(st, i)?.id ?? null]))
    idMap.set(k.id, { subject: m, states })
  }
  const fix = (e) => {
    if (!e.linkedSubjectId || validIds.has(e.linkedSubjectId)) return e
    const t = idMap.get(e.linkedSubjectId)
    if (!t) return e
    return { ...e, linkedSubjectId: t.subject.id, linkedSubjectStateId: t.states.get(e.linkedSubjectStateId) ?? null }
  }
  const out = { ...sm }
  if (sm.tissueSamples) out.tissueSamples = sm.tissueSamples.map(fix)
  if (sm.tissueCollections) out.tissueCollections = sm.tissueCollections.map(c => ({ ...fix(c), samples: (c.samples || []).map(fix) }))
  // the subject lists the flat samples taken from it
  if (out.tissueSamples) {
    const link = (subj) => {
      const ids = out.tissueSamples.filter(t => t.linkedSubjectId === subj.id).map(t => t.id)
      const missing = ids.filter(id => !(subj.linkedSampleIds || []).includes(id))
      return missing.length ? { ...subj, linkedSampleIds: [...(subj.linkedSampleIds || []), ...missing] } : subj
    }
    if (out.subjects) out.subjects = out.subjects.map(link)
    if (out.subjectGroups) out.subjectGroups = out.subjectGroups.map(g => ({ ...g, subjects: (g.subjects || []).map(link) }))
  }
  return out
}

// one line for the person: what was added
export function describeAdded(added) {
  const parts = []
  if (added.subjects) parts.push(`${added.subjects} subject${added.subjects === 1 ? '' : 's'}`)
  if (added.authors) parts.push(`${added.authors} author${added.authors === 1 ? '' : 's'}`)
  if (added.contributors) parts.push(`${added.contributors} other contributor${added.contributors === 1 ? '' : 's'}`)
  if (added.fields) parts.push(`${added.fields} empty field${added.fields === 1 ? '' : 's'} filled`)
  if (added.updated) parts.push(`${added.updated} value${added.updated === 1 ? '' : 's'} updated to what the Knowledge Graph has`)
  if (added.other) parts.push(`${added.other} more list entr${added.other === 1 ? 'y' : 'ies'}`)
  return parts.join(', ')
}
