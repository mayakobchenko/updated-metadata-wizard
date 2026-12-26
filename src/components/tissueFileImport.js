// Prefill of the tissue samples from an Excel (.xlsx) or CSV file; the same way as the subjects (subjectsFileImport.js).
//
// One row per tissue sample and time point (a time point of a sample is a step such as fresh -> fixed -> sectioned):
//   sample_id | collection | subject_id | subject_timepoint | timepoint | type | origin | laterality | species | strain | sex |
//   pathology | disease_model | attribute | age | age_unit | weight | weight_unit | remarks | time_since_previous | ..._unit
// Only the sample ID is required. A sample is linked to a subject of the form by subject_id (and subject_timepoint: the
// 1st, 2nd … time point of that subject); a linked sample takes species, strain, sex and pathology from the subject, as
// in the form. Samples with the same collection name are put in one collection; a collection has one subject.
// Nothing that is not recognised is guessed: it is left empty and reported.
//
// Pure functions (no React, no browser).
import { findTerm, strainRows, headerKey, norm, text, parseNumber, splitList, newId, preview } from './subjectsFileImport.js'
import { ageRangeOf } from './ageRange.js'


export const TISSUE_COLUMNS = [
  { key: 'sample',    title: 'sample_id',    aliases: ['sampleid', 'sample', 'tissuesampleid', 'samplelabel', 'samplename', 'id'], required: true,
    help: 'Unique name of the tissue sample. Several rows with the same sample ID are the time points of one sample.' },
  { key: 'collection', title: 'collection',  aliases: ['collection', 'collectionid', 'samplecollection'],
    help: 'Optional. Samples with the same collection name are put in one collection (all from the same subject).' },
  { key: 'subject',   title: 'subject_id',   aliases: ['subjectid', 'subject', 'extractedfromsubject', 'subjectlabel'],
    help: 'Optional. The ID of a subject that is already in the form. Species, strain, sex and pathology are then taken from the subject.' },
  { key: 'subjecttp', title: 'subject_timepoint', aliases: ['subjecttimepoint', 'subjecttp', 'subjectstate', 'extractedatsubjecttimepoint'],
    help: 'Optional. Which time point of the subject the sample was taken at: 1, 2, 3 … (the order in the form). Default: the first.' },
  { key: 'timepoint', title: 'timepoint',    aliases: ['timepoint', 'tp', 'timepointnumber', 'state', 'step'],
    help: 'Time point of the sample itself: 1, 2, 3 … Without this column the rows of a sample are in the order of the file.' },
  { key: 'type',      title: 'type',         aliases: ['type', 'tissuesampletype', 'sampletype'], help: 'Required in the form. A term from the sheet "Allowed values".' },
  { key: 'origin',    title: 'origin',       aliases: ['origin', 'organ'], help: 'Required in the form. A term from the sheet "Allowed values" (or "Type: name", for example "Organ: brain").' },
  { key: 'laterality', title: 'laterality',  aliases: ['laterality', 'side'], help: 'A term from the sheet "Allowed values".' },
  { key: 'species',   title: 'species',      aliases: ['species'], help: 'Only for samples without a subject.' },
  { key: 'strain',    title: 'strain',       aliases: ['strain'], help: 'Only for samples without a subject.' },
  { key: 'sex',       title: 'sex',          aliases: ['sex', 'biologicalsex', 'biosex'], help: 'Only for samples without a subject.' },
  { key: 'pathology', title: 'pathology',    aliases: ['pathology', 'disease', 'diseases'], help: 'Several values separated by ;  Only for samples without a subject.' },
  { key: 'diseasemodel', title: 'disease_model', aliases: ['diseasemodel'], help: 'Several values separated by ;  Only for samples without a subject.' },
  { key: 'attribute', title: 'attribute',    aliases: ['attribute', 'attributes', 'tissuesampleattribute'], help: 'Required for every time point. Several values separated by ;' },
  { key: 'age',       title: 'age',          aliases: ['age'], help: 'Time since the sample was collected, one number.' },
  { key: 'ageunit',   title: 'age_unit',     aliases: ['ageunit'], help: 'For example year, month, week, day, hour.' },
  { key: 'weight',    title: 'weight',       aliases: ['weight'], help: 'One number.' },
  { key: 'weightunit', title: 'weight_unit', aliases: ['weightunit'], help: 'For example gram, kilogram.' },
  { key: 'remarks',   title: 'remarks',      aliases: ['remarks', 'additionalremarks', 'comment', 'comments', 'notes'], help: 'Free text for this time point.' },
  { key: 'since',     title: 'time_since_previous', aliases: ['timesinceprevious', 'timesincepreviousstate'], help: 'Time since the previous time point of the sample (a number).' },
  { key: 'sinceunit', title: 'time_since_previous_unit', aliases: ['timesincepreviousunit', 'timesincepreviousstateunit'], help: 'Unit of the time since the previous time point.' },
]

// Same shapes as newTissueSample / newTissueSampleState / newTissueSampleCollection in Subjects.jsx
const makeState = () => ({
  id: newId(), age: '', ageUnit: '', weight: '', weightUnit: '', tissueSampleAttribute: [], additionalRemarks: '',
  relativeTimeValue: '', relativeTimeUnit: '',
})
const makeSample = (sampleID) => ({
  id: newId(), sampleID, type: '', species: '', strain: '', biologicalSex: '', laterality: '', origin: '', pathology: [],
  linkedSubjectId: null, linkedSubjectStateId: null, states: [],
})
const makeCollection = (collectionID) => ({
  id: newId(), collectionID, additionalRemarks: '', linkedSubjectId: null, linkedSubjectStateId: null,
  collectionState: { attribute: [], ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '' }, samples: [],
})

// origin: by name; "Type: name" picks one of several terms with the same name (a name in two types is ambiguous)
function findOrigin(list, value) {
  const v = text(value)
  const m = v.match(/^([^:]+):\s*(.+)$/)
  if (m) {
    const t = list.find(o => norm(o.originType) === norm(m[1]) && norm(o.name) === norm(m[2]))
    if (t) return { term: t }
  }
  const hits = list.filter(o => norm(o.name) === norm(v))
  if (hits.length === 1) return { term: hits[0] }
  if (hits.length > 1) return { ambiguous: hits.map(o => `${o.originType}: ${o.name}`) }
  const t = findTerm(list, v)
  return t ? { term: t } : {}
}

// table: rows of cells (the first non-empty row is the header).
// lookups: { biosex, species, strain, laterality, tissueSampleType, origin, tissueSampleAttribute, disease, diseaseModel, ageUnits, weightUnits, timeUnits }
export function buildTissueFromTable(table, lookups = {}, opts = {}) {
  const L = (k) => lookups[k] || []
  const out = { samples: [], collections: [], hasCollectionColumn: false, problems: [], warnings: [], fatal: null, rowsRead: 0, statesRead: 0 }
  const problem = (line, subject, column, message) => out.problems.push({ line, subject, column, message })

  const rows = (table || []).map(r => (r || []).map(text))
  const headerAt = rows.findIndex(r => r.some(Boolean))
  if (headerAt < 0) { out.fatal = 'The file is empty.'; return out }
  const col = {}, unused = []
  rows[headerAt].forEach((h, idx) => {
    if (!h) return
    const c = TISSUE_COLUMNS.find(x => x.aliases.includes(headerKey(h)))
    if (!c) unused.push(h)
    else if (col[c.key] === undefined) col[c.key] = idx
    else out.warnings.push(`Column "${h}" appears twice; the first one is used.`)
  })
  if (col.sample === undefined) {
    out.fatal = 'No column with the tissue sample ID was found. The first row must contain the column names, one of them "sample_id".'
    return out
  }
  if (unused.length) out.warnings.push(`Columns that are not used: ${unused.join(', ')}.`)
  const cell = (r, key) => (col[key] === undefined ? '' : text(r[col[key]]))

  const bySample = new Map()
  rows.slice(headerAt + 1).forEach((r, i) => {
    if (!r.some(Boolean)) return
    const line = headerAt + i + 2
    const id = cell(r, 'sample')
    if (!id) { problem(line, '', 'sample_id', 'The row has no sample ID and is skipped.'); return }
    out.rowsRead++
    const k = id.toLowerCase()
    if (!bySample.has(k)) bySample.set(k, { id, rows: [] })
    bySample.get(k).rows.push({ line, r, order: bySample.get(k).rows.length })
  })

  const unitFor = (list, v, line, id, column) => {
    const t = findTerm(list, v)
    if (!t) problem(line, id, column, `"${v}" is not a known unit (${preview(list)}). The field is left empty.`)
    return t
  }

  for (const entry of bySample.values()) {
    const sample = makeSample(entry.id)
    const tpOf = (row) => { const m = cell(row.r, 'timepoint').match(/\d+/); return m ? parseInt(m[0], 10) : null }
    const useTp = col.timepoint !== undefined && entry.rows.every(row => tpOf(row) !== null)
    if (col.timepoint !== undefined && !useTp) problem(entry.rows[0].line, entry.id, 'timepoint', 'Not every row has a timepoint number; the rows are used in the order of the file.')
    let ordered = useTp ? [...entry.rows].sort((a, b) => tpOf(a) - tpOf(b) || a.order - b.order) : entry.rows
    if (useTp) {
      const seen = new Set()
      ordered = ordered.filter(row => {
        const tp = tpOf(row)
        if (seen.has(tp)) { problem(row.line, entry.id, 'timepoint', `Timepoint ${tp} appears twice for this sample; this row is skipped.`); return false }
        seen.add(tp); return true
      })
    }
    const sampleLevel = (key, column, resolve) => {
      let chosen = '', chosenText = ''
      for (const row of ordered) {
        const v = cell(row.r, key)
        if (!v) continue
        if (!chosenText) { chosenText = v; const t = resolve(v, row.line); if (t) chosen = t }
        else if (norm(v) !== norm(chosenText)) problem(row.line, entry.id, column, `"${v}" differs from "${chosenText}" at an earlier time point. "${chosenText}" is kept for the sample.`)
      }
      return { value: chosen, text: chosenText }
    }
    const known = (list, column) => (v, line) => {
      const t = findTerm(list, v)
      if (!t) { problem(line, entry.id, column, `"${v}" is not a known value (${preview(list)}). The field is left empty.`); return null }
      return t.identifier
    }
    sample.type = sampleLevel('type', 'type', known(L('tissueSampleType'), 'type')).value
    sample.laterality = sampleLevel('laterality', 'laterality', known(L('laterality'), 'laterality')).value
    sample.origin = sampleLevel('origin', 'origin', (v, line) => {
      const r = findOrigin(L('origin'), v)
      if (r.term) return r.term.identifier
      if (r.ambiguous) problem(line, entry.id, 'origin', `"${v}" exists in several types (${r.ambiguous.slice(0, 4).join('; ')}). Write it as "Type: name". The field is left empty.`)
      else problem(line, entry.id, 'origin', `"${v}" is not a known origin. The field is left empty.`)
      return null
    }).value
    sample.biologicalSex = sampleLevel('sex', 'sex', known(L('biosex'), 'sex')).value
    sample.species = sampleLevel('species', 'species', known(L('species'), 'species')).value
    sample.strain = sampleLevel('strain', 'strain', (v, line) => {
      const t = findTerm(L('strain'), v)
      if (!t) { problem(line, entry.id, 'strain', `"${v}" is not a known strain. The field is left empty.`); return null }
      if (sample.species && t.species && t.species !== sample.species) { problem(line, entry.id, 'strain', `The strain "${v}" does not belong to the species of this sample. The field is left empty.`); return null }
      if (!sample.species && t.species) sample.species = t.species
      return t.identifier
    }).value
    // pathology is one list for the sample: all values of all rows
    for (const row of ordered) {
      for (const [key, column, list] of [['pathology', 'pathology', L('disease')], ['diseasemodel', 'disease_model', L('diseaseModel')]]) {
        for (const v of splitList(cell(row.r, key))) {
          const t = findTerm(list, v)
          if (t) { if (!sample.pathology.includes(t.identifier)) sample.pathology.push(t.identifier) }
          else problem(row.line, entry.id, column, `"${v}" is not a known value (${preview(list)}). It is left out.`)
        }
      }
    }
    const link = sampleLevel('subject', 'subject_id', (v) => v)
    const linkTp = sampleLevel('subjecttp', 'subject_timepoint', (v, line) => {
      const m = v.match(/\d+/)
      if (!m) { problem(line, entry.id, 'subject_timepoint', `"${v}" is not a time point number. The first time point is used.`); return null }
      return parseInt(m[0], 10)
    })
    sample._subjectRef = link.value ? { subjectID: link.value, timepoint: linkTp.value || null } : null
    sample._collection = sampleLevel('collection', 'collection', (v) => v).value

    for (const row of ordered) {
      const st = makeState(), { line } = row
      const age = cell(row.r, 'age')
      if (age) {
        const n = parseNumber(age)
        if (n === null) problem(line, entry.id, 'age', `"${age}" is not a single number. The age is left empty.`)
        else {
          st.age = n
          const u = cell(row.r, 'ageunit')
          if (u) st.ageUnit = unitFor(L('ageUnits'), u, line, entry.id, 'age_unit')?.identifier || ''
          else if (opts.defaultAgeUnit) st.ageUnit = opts.defaultAgeUnit
          else problem(line, entry.id, 'age_unit', 'The age has no unit.')
        }
      }
      const weight = cell(row.r, 'weight')
      if (weight) {
        const n = parseNumber(weight)
        if (n === null) problem(line, entry.id, 'weight', `"${weight}" is not a number. The weight is left empty.`)
        else {
          st.weight = n
          const u = cell(row.r, 'weightunit')
          if (u) st.weightUnit = unitFor(L('weightUnits'), u, line, entry.id, 'weight_unit')?.identifier || ''
          else problem(line, entry.id, 'weight_unit', 'The weight has no unit.')
        }
      }
      const attrs = splitList(cell(row.r, 'attribute'))
      if (!attrs.length) problem(line, entry.id, 'attribute', 'The time point has no attribute (the wizard needs one for every time point).')
      for (const v of attrs) {
        const t = findTerm(L('tissueSampleAttribute'), v)
        if (t) { if (!st.tissueSampleAttribute.includes(t.identifier)) st.tissueSampleAttribute.push(t.identifier) }
        else problem(line, entry.id, 'attribute', `"${v}" is not a known value (${preview(L('tissueSampleAttribute'))}). It is left out.`)
      }
      st.additionalRemarks = cell(row.r, 'remarks')
      const since = cell(row.r, 'since')
      if (since) {
        const n = parseNumber(since)
        if (n === null) problem(line, entry.id, 'time_since_previous', `"${since}" is not a number. It is left empty.`)
        else {
          st.relativeTimeValue = n
          const u = cell(row.r, 'sinceunit')
          if (u) st.relativeTimeUnit = unitFor(L('timeUnits'), u, line, entry.id, 'time_since_previous_unit')?.identifier || ''
          else problem(line, entry.id, 'time_since_previous_unit', 'The time since the previous time point has no unit.')
        }
      }
      sample.states.push(st); out.statesRead++
    }
    if (!sample.states.length) sample.states.push(makeState())
    if (!sample.type) problem(entry.rows[0].line, entry.id, 'type', 'The sample has no type (the wizard needs one).')
    if (!sample.origin) problem(entry.rows[0].line, entry.id, 'origin', 'The sample has no origin (the wizard needs one).')
    out.samples.push(sample)
  }

  out.hasCollectionColumn = col.collection !== undefined && out.samples.some(s => s._collection)
  if (out.hasCollectionColumn) {
    const byName = new Map()
    for (const s of out.samples) {
      let name = s._collection
      if (!name) { name = 'Uncollected'; problem(0, s.sampleID, 'collection', 'The sample has no collection; it is put in the collection "Uncollected".') }
      const k = norm(name)
      if (!byName.has(k)) byName.set(k, makeCollection(name))
      byName.get(k).samples.push(s)
    }
    for (const c of byName.values()) {
      // a collection comes from one subject (and one time point of it): the first sample that names one decides
      const refs = c.samples.map(s => s._subjectRef).filter(Boolean)
      c._subjectRef = refs[0] || null
      for (const s of c.samples) {
        const r = s._subjectRef
        if (r && (norm(r.subjectID) !== norm(c._subjectRef.subjectID) || (r.timepoint || 1) !== (c._subjectRef.timepoint || 1))) {
          problem(0, s.sampleID, 'subject_id', `All samples of the collection "${c.collectionID}" must come from the same subject and time point; "${c._subjectRef.subjectID}" is used for the collection.`)
        }
      }
    }
    out.collections = [...byName.values()]
  }
  return out
}

// ─── into the form ───────────────────────────────────────────────────────────

const flatSubjectsOf = (existing) => [...(existing.subjects || []), ...(existing.subjectGroups || []).flatMap(g => g.subjects || [])]

// Same as applySubjectPrefillToSample in Subjects.jsx
function prefillFromSubject(sample, subject, stateIndex) {
  const states = subject.states && subject.states.length ? subject.states : [{}]
  const state = states[Math.min(Math.max((stateIndex || 1) - 1, 0), states.length - 1)] || {}
  return {
    ...sample,
    linkedSubjectId: subject.id, linkedSubjectStateId: state.id ?? null,
    species: subject.species || '', strain: subject.strain || '', biologicalSex: subject.bioSex || '',
    pathology: [...(state.disease || []), ...(state.diseaseModel || [])],
  }
}

// existing: { subjects, subjectGroups, tissueSamples, tissueCollections } of the form; built: buildTissueFromTable;
// how: 'add' (a sample ID that exists is skipped) | 'replace' (all tissue samples and collections are replaced).
// Links to subjects are resolved by the subject ID among the subjects of the form; a subject that is not found is reported
// in `problems` and the sample stays unlinked. Returns { tissueSamples, tissueCollections, subjects, subjectGroups, skipped,
// removedSampleIds, added, mode, problems }.
export function planTissueImport(existing = {}, built, how, ageUnits = []) {
  const problems = []
  const bySubjectID = new Map(flatSubjectsOf(existing).filter(s => s.subjectID).map(s => [norm(s.subjectID), s]))
  const grouped = built.hasCollectionColumn
  const oldSamples = [...(existing.tissueSamples || []), ...(existing.tissueCollections || []).flatMap(c => c.samples || [])]
  const removedSampleIds = how === 'replace' ? oldSamples.map(s => s.id) : []
  const have = new Set(how === 'replace' ? [] : oldSamples.map(s => norm(s.sampleID)).filter(Boolean))
  const skipped = []
  const fresh = (s) => { if (have.has(norm(s.sampleID))) { skipped.push(s.sampleID); return false } have.add(norm(s.sampleID)); return true }

  const linkOf = (ref, sampleID) => {
    if (!ref) return null
    const subject = bySubjectID.get(norm(ref.subjectID))
    if (!subject) { problems.push({ line: 0, subject: sampleID, column: 'subject_id', message: `The subject "${ref.subjectID}" is not in the form (import the subjects first). The sample is not linked.` }); return null }
    const n = (subject.states || []).length
    if (ref.timepoint && ref.timepoint > n) problems.push({ line: 0, subject: sampleID, column: 'subject_timepoint', message: `The subject "${ref.subjectID}" has ${n} time point${n === 1 ? '' : 's'}, not ${ref.timepoint}. The last one is used.` })
    return subject
  }
  const links = []   // [subject, sampleIds]
  const finishSample = (s, subject, tp) => {
    const { _subjectRef, _collection, ...clean } = s       // eslint-disable-line no-unused-vars
    if (!subject) return clean
    return prefillFromSubject(clean, subject, tp)
  }

  let tissueSamples = how === 'replace' ? [] : [...(existing.tissueSamples || [])]
  let tissueCollections = how === 'replace' ? [] : (existing.tissueCollections || []).map(c => ({ ...c, samples: [...(c.samples || [])] }))
  let added = 0
  const touched = []   // collections whose state is to be recomputed

  if (!grouped) {
    for (const s of built.samples.filter(fresh)) {
      const subject = linkOf(s._subjectRef, s.sampleID)
      const done = finishSample(s, subject, s._subjectRef?.timepoint)
      tissueSamples.push(done); added++
      if (subject) links.push([subject, [done.id]])
    }
  } else {
    for (const c of built.collections) {
      const keep = c.samples.filter(fresh)
      if (!keep.length) continue
      const subject = linkOf(c._subjectRef, c.collectionID)
      const tp = c._subjectRef?.timepoint
      const samples = keep.map(s => finishSample(s, subject, tp))
      added += samples.length
      const same = tissueCollections.find(x => norm(x.collectionID) === norm(c.collectionID))
      let target = same
      if (!target) {
        const { _subjectRef, ...rest } = c      // eslint-disable-line no-unused-vars
        target = { ...rest, samples: [] }
        tissueCollections.push(target)
      }
      target.samples.push(...samples)
      if (subject && !target.linkedSubjectId) {
        target.linkedSubjectId = subject.id
        target.linkedSubjectStateId = samples[0]?.linkedSubjectStateId ?? null
      }
      if (subject) links.push([subject, samples.map(s => s.id)])
      touched.push(target)
    }
    for (const c of touched) {
      const states = c.samples.flatMap(s => (s.states && s.states.length) ? s.states : [{}])
      c.collectionState = {
        ...(c.collectionState || {}), attribute: [...new Set(states.flatMap(st => st.tissueSampleAttribute || []))],
        ...ageRangeOf(states, ageUnits),
      }
    }
  }

  // subjects: forget the removed samples, remember the new ones (linkedSampleIds, as the form keeps them)
  const removed = new Set(removedSampleIds.map(String))
  const addTo = new Map()
  for (const [subject, ids] of links) addTo.set(subject.id, [...(addTo.get(subject.id) || []), ...ids])
  const patch = (s) => {
    const base = (s.linkedSampleIds || []).filter(id => !removed.has(String(id)))
    const more = addTo.get(s.id) || []
    return (base.length === (s.linkedSampleIds || []).length && !more.length) ? s : { ...s, linkedSampleIds: [...new Set([...base, ...more])] }
  }
  const subjects = (existing.subjects || []).map(patch)
  const subjectGroups = (existing.subjectGroups || []).map(g => ({ ...g, subjects: (g.subjects || []).map(patch) }))
  return { tissueSamples, tissueCollections, subjects, subjectGroups, skipped, removedSampleIds, added, mode: grouped ? 'collections' : 'flat', problems }
}

// ─── the template ────────────────────────────────────────────────────────────

export function buildTissueTemplateSheets(lookups = {}) {
  const L = (k) => lookups[k] || []
  const pick = (list, wanted) => (findTerm(list, wanted) || list[0] || {}).name || ''
  const year = pick(L('ageUnits'), 'hour')
  const header = TISSUE_COLUMNS.map(c => c.title)
  const example = (o) => TISSUE_COLUMNS.map(c => o[c.key] ?? '')
  const type = pick(L('tissueSampleType'), 'tissue sample'), org = L('origin')[0]?.name || ''
  const attr = pick(L('tissueSampleAttribute'), 'fresh')
  const lat = pick(L('laterality'), 'left')
  const samples = [
    header,
    example({ sample: 'sample-001', collection: 'brain A', subject: 'sub-001', subjecttp: 1, timepoint: 1, type, origin: org, laterality: lat, attribute: attr, age: 1, ageunit: year, remarks: 'Example row: delete it' }),
    example({ sample: 'sample-002', collection: 'brain A', subject: 'sub-001', subjecttp: 1, timepoint: 1, type, origin: org, laterality: lat, attribute: attr, age: 1, ageunit: year }),
    example({ sample: 'sample-003', collection: 'brain B', subject: 'sub-002', subjecttp: 1, timepoint: 1, type, origin: org, attribute: attr }),
  ]
  const lists = [['type', 'tissueSampleType'], ['origin', 'origin'], ['laterality', 'laterality'], ['sex', 'biosex'], ['species', 'species'],
    ['pathology', 'disease'], ['disease_model', 'diseaseModel'], ['attribute', 'tissueSampleAttribute'], ['age_unit', 'ageUnits'], ['weight_unit', 'weightUnits']]
  const height = Math.max(...lists.map(([, k]) => L(k).length), 0)
  const strains = strainRows(lookups)
  const rows = Math.max(height, strains.length)
  const allowed = [[...lists.map(([t]) => t), 'origin: type of the term', 'strain', 'strain: species']]
  for (let i = 0; i < rows; i++) allowed.push([...lists.map(([, k]) => L(k)[i]?.name || ''), L('origin')[i]?.originType || '', strains[i]?.[0] || '', strains[i]?.[1] || ''])
  const instructions = [
    ['How to fill the sheet "Tissue samples"'],
    [''],
    ['One row per tissue sample and time point. Rows with the same sample_id are the time points of one sample.'],
    ['Only sample_id is required here, but the form needs a type, an origin and an attribute for every time point.'],
    ['Use the terms of the sheet "Allowed values" (capital letters do not matter). A value that is not recognised is left empty and reported.'],
    ['subject_id: the ID of a subject that is already in the form (import the subjects first). Species, strain, sex and pathology then come from the subject.'],
    ['With a collection column, samples with the same collection name are put in one collection; a collection comes from one subject.'],
    ['Several values in one cell (pathology, disease_model, attribute): separate them with ;'],
    ['The file is read in your browser; nothing is sent to a server.'],
    [''],
    ['Columns:'],
    ...TISSUE_COLUMNS.map(c => [`${c.title}${c.required ? ' (required)' : ''}: ${c.help}`]),
  ]
  return { 'Tissue samples': samples, 'Allowed values': allowed, Instructions: instructions }
}
