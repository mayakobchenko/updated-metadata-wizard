// The Knowledge Graph identity of the entries of the Subjects step (see server/KG_utils/kgContentToForm.js):
//   kgId          the @id of the KG instance a subject, group, tissue sample, collection or state was loaded from;
//                 the upload patches that instance (server/routes/python_scripts/python_upload_json.py)
//   lookupLabel   on a state: the label it was loaded with, which the upload keeps
//   loadedStates  on a subject, group, sample or collection: the states loaded with it; one the form no longer has
//                 is unlinked on upload
// Pure functions, so they can be tested.

const IDENTITY_KEYS = new Set(['kgId', 'lookupLabel', 'loadedStates'])
const NESTED_KEYS = new Set(['states', 'subjects', 'samples', 'groupState', 'collectionState'])

// A copy of an entry as a new entry: without the KG identity of the entry, its states and its members. A copy that
// kept them would be written over the same KG instances as the original.
export function withoutKgIdentity(entry) {
  if (Array.isArray(entry)) return entry.map(withoutKgIdentity)
  if (!entry || typeof entry !== 'object') return entry
  const out = {}
  for (const [key, value] of Object.entries(entry)) {
    if (IDENTITY_KEYS.has(key)) continue
    out[key] = NESTED_KEYS.has(key) ? withoutKgIdentity(value) : value
  }
  return out
}

// Whether an entry, one of its states or one of its members was loaded from the Knowledge Graph
export function hasKgEntries(entry) {
  if (Array.isArray(entry)) return entry.some(hasKgEntries)
  if (!entry || typeof entry !== 'object') return false
  if (entry.kgId) return true
  return [...NESTED_KEYS].some(key => hasKgEntries(entry[key]))
}

// The warning shown before an entry loaded from the Knowledge Graph is removed from the form.
// kind: 'subject' | 'group' | 'tissue sample' | 'collection' | 'time point'; owner: for a time point, what it
// belongs to ('subject' or 'tissue sample')
export function removalWarning(kind, owner = '') {
  const what = kind === 'time point' ? `this time point of the ${owner}` : `this ${kind}`
  const members = kind === 'group' ? ' (or subjects in it)' : kind === 'collection' ? ' (or samples in it)' : ''
  const effect = kind === 'time point'
    ? `When you submit, it is unlinked from the ${owner}.`
    : 'When you submit, it is no longer linked to this dataset.'
  return {
    title: `Remove ${what}?`,
    content: `${what[0].toUpperCase()}${what.slice(1)}${members} was loaded from the Knowledge Graph. ${effect} `
      + 'It stays in the Knowledge Graph: removing it here does not delete it. '
      + 'If it should be deleted, ask your curator to delete it in the Knowledge Graph.',
  }
}

// One line per entry the submission unlinked (the "unlinked" list of python_upload_json.py's output)
export function describeUnlinked(unlinked = []) {
  return (unlinked || []).map(u => `${u.label || u.id} (${u.type || 'instance'}): unlinked from the ${u.unlinkedFrom}`)
}

// After a submission: the form takes over the KG instance each entry was written to (the "writtenEntries" list of
// python_upload_json.py's output) as its kgId, and the states written with it as its loadedStates. A second
// submission from the same form then writes to the same instances, and a time point removed in between is unlinked.
// Entries are matched by kind and local id; an entry that is not in the list is left as it is.
export function applyWrittenIdentities(subjectMetadata, writtenEntries = []) {
  if (!subjectMetadata || !(writtenEntries || []).length) return subjectMetadata
  const byEntry = new Map(writtenEntries.map(w => [`${w.kind}:${String(w.entry)}`, w]))
  const loadedStates = (w) => (w.states || []).map(({ kgId, lookupLabel }) => ({ kgId, lookupLabel }))
  const withStates = (entry, w) => {
    const byState = new Map((w.states || []).filter(st => st.entry != null).map(st => [String(st.entry), st]))
    return {
      ...entry,
      kgId: w.kgId,
      loadedStates: loadedStates(w),
      states: (entry.states || []).map(st => {
        const written = byState.get(String(st.id))
        return written ? { ...st, kgId: written.kgId, lookupLabel: written.lookupLabel } : st
      }),
    }
  }
  const withSingleState = (entry, w, stateKey) => {
    const written = (w.states || [])[0]
    return {
      ...entry,
      kgId: w.kgId,
      loadedStates: loadedStates(w),
      ...(written ? { [stateKey]: { ...(entry[stateKey] || {}), kgId: written.kgId, lookupLabel: written.lookupLabel } } : {}),
    }
  }
  const apply = (kind, entry, update) => {
    const w = byEntry.get(`${kind}:${String(entry?.id)}`)
    return w ? update(entry, w) : entry
  }
  const subject = (s) => apply('subject', s, withStates)
  const sample = (s) => apply('tissueSample', s, withStates)
  const out = { ...subjectMetadata }
  if (out.subjects) out.subjects = out.subjects.map(subject)
  if (out.subjectGroups) {
    out.subjectGroups = out.subjectGroups.map(g => ({
      ...apply('group', g, (e, w) => withSingleState(e, w, 'groupState')),
      subjects: (g.subjects || []).map(subject),
    }))
  }
  if (out.tissueSamples) out.tissueSamples = out.tissueSamples.map(sample)
  if (out.tissueCollections) {
    out.tissueCollections = out.tissueCollections.map(c => ({
      ...apply('collection', c, (e, w) => withSingleState(e, w, 'collectionState')),
      samples: (c.samples || []).map(sample),
    }))
  }
  return out
}
