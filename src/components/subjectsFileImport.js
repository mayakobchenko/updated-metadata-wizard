// Prefill of the Subjects step from an Excel (.xlsx) or CSV file.
//
// One row per subject and time point (like the demographics tables of the longitudinal datasets):
//   subject_id | group | timepoint | sex | species | strain | handedness | age | age_unit | age_category | weight |
//   weight_unit | pathology | disease_model | attribute | remarks | time_since_previous | time_since_previous_unit
// Only the subject ID is required. Everything is matched against the controlled terms the form offers; a value that is
// not recognised is left empty and reported, never guessed.
//
// Pure functions (no React, no browser), so that they can be tested. The file is read in the browser: nothing is sent to a server.

export const COLUMNS = [
  { key: 'subject',   title: 'subject_id',   aliases: ['subjectid', 'subject', 'subjectlabel', 'subjectnumber', 'subjectname', 'id'], required: true,
    help: 'Unique name of the subject. Several rows with the same subject ID are the time points of one subject.' },
  { key: 'group',     title: 'group',        aliases: ['group', 'subjectgroup', 'groupname'],
    help: 'Optional. Subjects with the same group name are put in one subject group.' },
  { key: 'timepoint', title: 'timepoint',    aliases: ['timepoint', 'tp', 'timepointnumber', 'state', 'session'],
    help: '1, 2, 3 … (or TP1, TP2 …). Without this column the rows of a subject are time points in the order of the file.' },
  { key: 'sex',       title: 'sex',          aliases: ['sex', 'biologicalsex', 'biosex'], help: 'A term from the sheet "Allowed values".' },
  { key: 'species',   title: 'species',      aliases: ['species'], help: 'A term from the sheet "Allowed values".' },
  { key: 'strain',    title: 'strain',       aliases: ['strain'], help: 'Only for strains of the species given.' },
  { key: 'handedness', title: 'handedness',  aliases: ['handedness', 'hand'], help: 'One value per subject.' },
  { key: 'age',       title: 'age',          aliases: ['age'], help: 'One number (not a range) for this time point.' },
  { key: 'ageunit',   title: 'age_unit',     aliases: ['ageunit', 'unitofage'], help: 'For example year, month, week, day.' },
  { key: 'agecategory', title: 'age_category', aliases: ['agecategory', 'agecat'], help: 'A term from the sheet "Allowed values". Needed for every time point.' },
  { key: 'weight',    title: 'weight',       aliases: ['weight', 'bodyweight'], help: 'One number.' },
  { key: 'weightunit', title: 'weight_unit', aliases: ['weightunit', 'unitofweight'], help: 'For example gram, kilogram.' },
  { key: 'pathology', title: 'pathology',    aliases: ['pathology', 'disease', 'diseases'], help: 'Several values separated by ;' },
  { key: 'diseasemodel', title: 'disease_model', aliases: ['diseasemodel'], help: 'Several values separated by ;' },
  { key: 'attribute', title: 'attribute',    aliases: ['attribute', 'attributes', 'subjectattribute', 'subjectattributes'],
    help: 'For example alive. Several values separated by ;' },
  { key: 'remarks',   title: 'remarks',      aliases: ['remarks', 'additionalremarks', 'comment', 'comments', 'notes'], help: 'Free text for this time point.' },
  { key: 'since',     title: 'time_since_previous', aliases: ['timesinceprevious', 'timesincepreviousstate', 'timesincepreviousvalue'],
    help: 'Time since the previous time point (a number).' },
  { key: 'sinceunit', title: 'time_since_previous_unit', aliases: ['timesincepreviousunit', 'timesincepreviousstateunit'], help: 'Unit of the time since the previous time point.' },
]

export const headerKey = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
export const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
const loose = (s) => norm(s).replace(/[^a-z0-9]/g, '')
export const text = (v) => (v === null || v === undefined ? '' : String(v).trim())
export const parseNumber = (s) => {
  const t = text(s).replace(',', '.')
  return /^-?\d+(\.\d+)?$/.test(t) ? t : null
}
export const splitList = (s) => text(s).split(/[;|\n]/).map(x => x.trim()).filter(Boolean)
export const newId = () => Date.now() + Math.random()

// Same shapes as newSubject / newSubjectState / newGroup / newGroupState in Subjects.jsx
const makeState = () => ({
  id: newId(), ageCategory: '', age: '', ageUnit: '', weight: '', weightUnit: '',
  disease: [], diseaseModel: [], subjectAttribute: [], additionalRemarks: '',
  relativeTimeValue: '', relativeTimeUnit: '',
})
const makeSubject = (subjectID) => ({
  id: newId(), subjectID, bioSex: '', species: '', strain: '', handedness: '', file_path: '', linkedSampleIds: [], states: [],
})
const makeGroup = (name) => ({
  id: newId(), name, additionalRemarks: '',
  groupState: { ageCategory: [], attribute: [], handedness: [], pathology: [], ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '' },
  subjects: [],
})

// finds a controlled term of a list ([{ identifier, name }]) by its name (or identifier)
export function findTerm(list = [], value) {
  const v = text(value)
  if (!v) return null
  const n = norm(v)
  let hit = list.find(t => norm(t.name) === n) || list.find(t => String(t.identifier) === v)
  if (!hit) hit = list.find(t => loose(t.name) === loose(v))
  if (!hit && /s$/i.test(v)) hit = list.find(t => loose(t.name) === loose(v.replace(/s$/i, '')))   // "years" -> "year"
  // "right" -> "right handedness": the value is the beginning of one term only
  if (!hit) {
    const starts = list.filter(t => norm(t.name).startsWith(n + ' '))
    if (starts.length === 1) hit = starts[0]
  }
  return hit || null
}

export const preview = (list, n = 8) => {
  const names = list.map(t => t.name).filter(Boolean)
  return names.slice(0, n).join(', ') + (names.length > n ? ', …' : '')
}

// ─── reading a file ──────────────────────────────────────────────────────────

// CSV text -> rows of cells. Handles quotes, a BOM, and the delimiters , ; tab (Excel in Norway writes ;).
export function tableFromCsvText(raw) {
  let src = String(raw ?? '').replace(/^\uFEFF/, '')
  // Excel's own hint "sep=," on the first line: it names the delimiter and is not a row
  const sepHint = src.match(/^sep=(.)[ \t]*(\r\n|\n|\r|$)/i)
  if (sepHint) src = src.slice(sepHint[0].length)
  const firstLine = src.split(/\r\n|\n|\r/, 1)[0] || ''
  const count = (ch) => (firstLine.match(new RegExp(ch === '\t' ? '\\t' : `\\${ch}`, 'g')) || []).length
  const delim = [';', '\t', ','].map(ch => [ch, count(ch)]).sort((a, b) => b[1] - a[1])[0]
  const d = sepHint ? sepHint[1] : (delim[1] > 0 ? delim[0] : ',')
  const rows = []
  let row = [], cell = '', inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++ } else inQuotes = false } else cell += c
    } else if (c === '"') inQuotes = true
    else if (c === d) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      rows.push(row); row = []
    } else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

// bytes of a .csv file -> text (UTF-8; files saved by Excel as "CSV" are often Windows-1252)
export function decodeCsvBytes(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) }
}

// A File (browser) -> rows of cells. .xlsx: the sheet with the preferred name ("Subjects"), else the first sheet.
export async function readTableFile(file, preferredSheet = 'subjects') {
  const name = String(file?.name || '').toLowerCase()
  const bytes = await file.arrayBuffer()
  if (name.endsWith('.csv') || name.endsWith('.txt') || name.endsWith('.tsv')) return tableFromCsvText(decodeCsvBytes(bytes))
  if (name.endsWith('.xlsx')) {
    const { default: readExcelFile } = await import('read-excel-file/universal-single-thread')
    const sheets = await readExcelFile(bytes)
    const sheet = sheets.find(s => norm(s.sheet) === preferredSheet) || sheets[0]
    if (!sheet) throw new Error('The file has no sheets.')
    return sheet.data
  }
  if (name.endsWith('.xls')) throw new Error('Old Excel files (.xls) cannot be read. Please save the file as .xlsx or as CSV and try again.')
  throw new Error('Please choose an Excel file (.xlsx) or a CSV file.')
}

// ─── table -> subjects ───────────────────────────────────────────────────────

// table: rows of cells, the first non-empty row is the header.
// lookups: { biosex, species, strain, handedness, agecategory, disease, diseaseModel, subjectAttribute, ageUnits, weightUnits, timeUnits }
// opts: { defaultAgeUnit } identifier of the unit used for ages that have no unit in the file
export function buildFromTable(table, lookups = {}, opts = {}) {
  const L = (k) => lookups[k] || []
  const out = { subjects: [], groups: [], hasGroupColumn: false, problems: [], warnings: [], fatal: null, rowsRead: 0, statesRead: 0 }
  const problem = (line, subject, column, message) => out.problems.push({ line, subject, column, message })

  const rows = (table || []).map(r => (r || []).map(text))
  const headerAt = rows.findIndex(r => r.some(Boolean))
  if (headerAt < 0) { out.fatal = 'The file is empty.'; return out }
  const col = {}
  const unused = []
  rows[headerAt].forEach((h, idx) => {
    if (!h) return
    const c = COLUMNS.find(x => x.aliases.includes(headerKey(h)))
    if (!c) unused.push(h)
    else if (col[c.key] === undefined) col[c.key] = idx
    else out.warnings.push(`Column "${h}" appears twice; the first one is used.`)
  })
  if (col.subject === undefined) {
    out.fatal = 'No column with the subject ID was found. The first row must contain the column names, one of them "subject_id".'
    return out
  }
  if (unused.length) out.warnings.push(`Columns that are not used: ${unused.join(', ')}.`)
  out.hasGroupColumn = col.group !== undefined
  const cell = (r, key) => (col[key] === undefined ? '' : text(r[col[key]]))

  const bySubject = new Map()   // lowercase id -> { subject, groupName, rows: [{ line, tp, order, r }] }
  rows.slice(headerAt + 1).forEach((r, i) => {
    if (!r.some(Boolean)) return
    const line = headerAt + i + 2
    const id = cell(r, 'subject')
    if (!id) { problem(line, '', 'subject_id', 'The row has no subject ID and is skipped.'); return }
    out.rowsRead++
    const k = id.toLowerCase()
    if (!bySubject.has(k)) bySubject.set(k, { id, rows: [] })
    bySubject.get(k).rows.push({ line, r, order: bySubject.get(k).rows.length })
  })

  const unitFor = (list, v, line, id, column) => {
    const t = findTerm(list, v)
    if (!t) problem(line, id, column, `"${v}" is not a known unit (${preview(list)}). The field is left empty.`)
    return t
  }

  for (const entry of bySubject.values()) {
    const subject = makeSubject(entry.id)
    // time points: by the timepoint column when every row has one, else in the order of the file
    const tpOf = (row) => { const m = cell(row.r, 'timepoint').match(/\d+/); return m ? parseInt(m[0], 10) : null }
    const useTp = col.timepoint !== undefined && entry.rows.every(row => tpOf(row) !== null)
    if (col.timepoint !== undefined && !useTp) {
      problem(entry.rows[0].line, entry.id, 'timepoint', 'Not every row has a timepoint number; the rows are used in the order of the file.')
    }
    let ordered = useTp ? [...entry.rows].sort((a, b) => tpOf(a) - tpOf(b) || a.order - b.order) : entry.rows
    if (useTp) {
      const seen = new Set()
      ordered = ordered.filter(row => {
        const tp = tpOf(row)
        if (seen.has(tp)) { problem(row.line, entry.id, 'timepoint', `Timepoint ${tp} appears twice for this subject; this row is skipped.`); return false }
        seen.add(tp); return true
      })
    }

    // subject-level fields: the first value found; a different later value is reported
    const subjectLevel = (key, column, resolve) => {
      let chosen = '', chosenText = ''
      for (const row of ordered) {
        const v = cell(row.r, key)
        if (!v) continue
        if (!chosenText) {
          chosenText = v
          const t = resolve(v, row.line)
          if (t) chosen = t
        } else if (norm(v) !== norm(chosenText)) {
          problem(row.line, entry.id, column, `"${v}" differs from "${chosenText}" at an earlier time point. "${chosenText}" is kept for the subject.`)
        }
      }
      return chosen
    }
    const known = (list, column) => (v, line) => {
      const t = findTerm(list, v)
      if (!t) { problem(line, entry.id, column, `"${v}" is not a known value (${preview(list)}). The field is left empty.`); return null }
      return t.identifier
    }
    subject.bioSex = subjectLevel('sex', 'sex', known(L('biosex'), 'sex'))
    subject.species = subjectLevel('species', 'species', known(L('species'), 'species'))
    subject.handedness = subjectLevel('handedness', 'handedness', known(L('handedness'), 'handedness'))
    subject.strain = subjectLevel('strain', 'strain', (v, line) => {
      const t = findTerm(L('strain'), v)
      if (!t) { problem(line, entry.id, 'strain', `"${v}" is not a known strain. The field is left empty.`); return null }
      if (subject.species && t.species && t.species !== subject.species) {
        problem(line, entry.id, 'strain', `The strain "${v}" does not belong to the species of this subject. The field is left empty.`); return null
      }
      if (!subject.species && t.species) subject.species = t.species
      return t.identifier
    })
    const groupName = subjectLevel('group', 'group', (v) => v)

    for (const row of ordered) {
      const st = makeState()
      const { line } = row
      const age = cell(row.r, 'age')
      if (age) {
        const n = parseNumber(age)
        if (n === null) problem(line, entry.id, 'age', `"${age}" is not a single number (the wizard takes one age per time point). The age is left empty; the age category can still be given.`)
        else {
          st.age = n
          const unitText = cell(row.r, 'ageunit')
          if (unitText) st.ageUnit = unitFor(L('ageUnits'), unitText, line, entry.id, 'age_unit')?.identifier || ''
          else if (opts.defaultAgeUnit) st.ageUnit = opts.defaultAgeUnit
          else problem(line, entry.id, 'age_unit', 'The age has no unit.')
        }
      }
      const cat = cell(row.r, 'agecategory')
      if (cat) {
        const t = findTerm(L('agecategory'), cat)
        if (t) st.ageCategory = t.identifier
        else problem(line, entry.id, 'age_category', `"${cat}" is not a known age category (${preview(L('agecategory'))}). The field is left empty.`)
      } else {
        problem(line, entry.id, 'age_category', 'The time point has no age category (the wizard needs one for every time point).')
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
      const multi = (key, column, list, target) => {
        for (const v of splitList(cell(row.r, key))) {
          const t = findTerm(list, v)
          if (t) { if (!st[target].includes(t.identifier)) st[target].push(t.identifier) }
          else problem(line, entry.id, column, `"${v}" is not a known value (${preview(list)}). It is left out.`)
        }
      }
      multi('pathology', 'pathology', L('disease'), 'disease')
      multi('diseasemodel', 'disease_model', L('diseaseModel'), 'diseaseModel')
      multi('attribute', 'attribute', L('subjectAttribute'), 'subjectAttribute')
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
      subject.states.push(st)
      out.statesRead++
    }
    if (!subject.states.length) subject.states.push(makeState())
    subject._group = groupName
    out.subjects.push(subject)
  }

  // a group column in which no subject has a group is as good as none
  out.hasGroupColumn = out.hasGroupColumn && out.subjects.some(s => s._group)
  if (out.hasGroupColumn) {
    const groups = new Map()
    for (const s of out.subjects) {
      let name = s._group
      if (!name) { name = 'Ungrouped'; problem(0, s.subjectID, 'group', 'The subject has no group; it is put in the group "Ungrouped".') }
      const k = norm(name)
      if (!groups.has(k)) groups.set(k, makeGroup(name))
      groups.get(k).subjects.push(s)
    }
    out.groups = [...groups.values()]
  }
  out.subjects.forEach(s => { delete s._group })
  return out
}

// ─── file -> form ────────────────────────────────────────────────────────────

const allSubjectsOf = (existing) => [
  ...(existing.subjects || []),
  ...(existing.subjectGroups || []).flatMap(g => g.subjects || []),
]

// How the imported subjects go into the form. existing: { subjects, subjectGroups }; built: the result of buildFromTable;
// how: 'add' (keep what the form has; a subject ID that exists is skipped) or 'replace' (all subjects and groups of the form
// are replaced). Returns { subjects, subjectGroups, mode, skipped: [ids], removedIds: [ids of subjects that left the form], added }.
export function planImport(existing = {}, built, how) {
  const grouped = built.hasGroupColumn
  const mode = grouped ? 'grouped' : 'flat'
  if (how === 'replace') {
    return {
      subjects: grouped ? [] : built.subjects, subjectGroups: grouped ? built.groups : [], mode, skipped: [],
      removedIds: allSubjectsOf(existing).map(s => s.id), added: built.subjects.length,
    }
  }
  const have = new Set(allSubjectsOf(existing).map(s => norm(s.subjectID)).filter(Boolean))
  const skipped = []
  const fresh = (s) => { if (have.has(norm(s.subjectID))) { skipped.push(s.subjectID); return false } have.add(norm(s.subjectID)); return true }
  let added = 0
  if (!grouped) {
    const keep = built.subjects.filter(fresh)
    added = keep.length
    return { subjects: [...(existing.subjects || []), ...keep], subjectGroups: existing.subjectGroups || [], mode, skipped, removedIds: [], added }
  }
  const groups = (existing.subjectGroups || []).map(g => ({ ...g, subjects: [...(g.subjects || [])] }))
  for (const g of built.groups) {
    const keep = g.subjects.filter(fresh)
    if (!keep.length) continue
    added += keep.length
    const same = groups.find(x => norm(x.name) === norm(g.name))
    if (same) same.subjects.push(...keep)
    else groups.push({ ...g, subjects: keep })
  }
  return { subjects: existing.subjects || [], subjectGroups: groups, mode, skipped, removedIds: [], added }
}

// ─── the template (sheets as rows of cells) ──────────────────────────────────

// rows of cells -> CSV text. The first line "sep=," makes Excel open the file with columns whatever the language of the
// computer (Excel in Norway otherwise expects ;). The reader of this module skips that line.
export function csvFromRows(rows) {
  const q = (v) => { const t = String(v ?? ''); return /[",;\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
  return '\uFEFFsep=,\r\n' + rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n'
}

// the strains for the sheet "Allowed values": each with the species it belongs to (a strain only fits its species)
export function strainRows(lookups = {}) {
  const speciesName = (id) => ((lookups.species || []).find(x => x.identifier === id) || {}).name || ''
  return (lookups.strain || [])
    .map(t => [t.name || '', speciesName(t.species)])
    .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
}

export function buildTemplateSheets(lookups = {}) {
  const L = (k) => lookups[k] || []
  const pick = (list, wanted) => (findTerm(list, wanted) || list[0] || {}).name || ''
  const hs = pick(L('species'), 'Homo sapiens')
  const male = pick(L('biosex'), 'male'), female = pick(L('biosex'), 'female')
  const adult = pick(L('agecategory'), 'adult'), late = pick(L('agecategory'), 'late adult')
  const year = pick(L('ageUnits'), 'year')
  const alive = pick(L('subjectAttribute'), 'alive')
  const header = COLUMNS.map(c => c.title)
  const example = (o) => COLUMNS.map(c => o[c.key] ?? '')
  const subjects = [
    header,
    example({ subject: 'sub-001', group: 'controls', timepoint: 1, sex: male, species: hs, age: 34, ageunit: year, agecategory: adult, attribute: alive, remarks: 'Example row: delete it' }),
    example({ subject: 'sub-001', group: 'controls', timepoint: 2, sex: male, species: hs, age: 35, ageunit: year, agecategory: adult, attribute: alive, since: 1, sinceunit: year }),
    example({ subject: 'sub-002', group: 'patients', timepoint: 1, sex: female, species: hs, age: 67, ageunit: year, agecategory: late, attribute: alive }),
  ]
  const lists = [['sex', 'biosex'], ['species', 'species'], ['handedness', 'handedness'], ['age_category', 'agecategory'], ['age_unit', 'ageUnits'],
    ['weight_unit', 'weightUnits'], ['pathology', 'disease'], ['disease_model', 'diseaseModel'], ['attribute', 'subjectAttribute']]
  const height = Math.max(...lists.map(([, k]) => L(k).length), 0)
  const strains = strainRows(lookups)
  const rows = Math.max(height, strains.length)
  const allowed = [[...lists.map(([t]) => t), 'strain', 'strain: species']]
  for (let i = 0; i < rows; i++) allowed.push([...lists.map(([, k]) => L(k)[i]?.name || ''), strains[i]?.[0] || '', strains[i]?.[1] || ''])
  const instructions = [
    ['How to fill the sheet "Subjects"'],
    [''],
    ['One row per subject and time point. Rows with the same subject_id are the time points of one subject.'],
    ['Only subject_id is required. Use the terms of the sheet "Allowed values" (capital letters do not matter). A value that is not recognised is left empty and reported.'],
    ['The age is one number per time point; give its unit in age_unit. An age category is needed for every time point.'],
    ['Several values in one cell (pathology, disease_model, attribute): separate them with ;'],
    ['With a group column the subjects are put in subject groups; without it they are individual subjects.'],
    ['The file is read in your browser; nothing is sent to a server.'],
    [''],
    ['Columns:'],
    ...COLUMNS.map(c => [`${c.title}${c.required ? ' (required)' : ''}: ${c.help}`]),
  ]
  return { Subjects: subjects, 'Allowed values': allowed, Instructions: instructions }
}
