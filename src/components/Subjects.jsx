import { useState, useEffect, useRef, useMemo } from 'react'
import { Form, Input, Select, Button, Radio, Tabs, Alert, Modal, message } from 'antd'
import { withoutKgIdentity, hasKgEntries, removalWarning } from './kgIdentity.js'
import { blankCollection, isNumberText } from './requiredFields.js'
import { DAYS_PER_UNIT, unitNameById, ageRangeOf } from './ageRange.js'
import { buildFromTable, planImport, readTableFile, buildTemplateSheets, csvFromRows } from './subjectsFileImport.js'
import { buildTissueFromTable, planTissueImport, buildTissueTemplateSheets } from './tissueFileImport.js'

const { Option } = Select
const { TabPane } = Tabs

// ─── unit filter lists ───────────────────────────────────────────────────────

const AGE_UNIT_NAMES = new Set([
  'year', 'month', 'week', 'day',
  'postnatal day', 'embryonic day',
  'hour', 'minute', 'second', 'millisecond'
])

const WEIGHT_UNIT_NAMES = new Set([
  'gram', 'kilogram',
  //'milligram per kilogram body weight'
])

// Approximate day-equivalents for standard time units — used ONLY for the
// "auto-calculate this time point's age from the previous one + time
// since previous state" convenience feature. Deliberately excludes
// "postnatal day" and "embryonic day": those are tied to a specific
// biological reference point (birth vs. conception), and cross-converting
// between them (or with calendar units) isn't a simple day-count — it
// would need a species/litter-specific gestation length we don't have.
// Ages in those units are left for manual entry rather than guessed.
// DAYS_PER_UNIT and unitNameById live in ageRange.js

// Computes { age, ageUnit } for a time point from the PREVIOUS time
// point's age plus "time since previous state" — only when both units are
// standard, convertible time units (see DAYS_PER_UNIT above). Returns null
// whenever it can't be done reliably (missing values, unresolvable units,
// or postnatal/embryonic day involved), leaving the age field for manual
// entry instead. The result is expressed in the PREVIOUS state's own unit,
// so a chain of time points stays in one consistent unit rather than
// drifting to whatever unit "time since previous state" happened to use.
const computeAutoAge = (prevState, relativeTimeValue, relativeTimeUnit, unitsList) => {
  const prevAge = parseFloat((prevState?.age ?? '').toString().replace(',', '.'))
  const relTime = parseFloat((relativeTimeValue ?? '').toString().replace(',', '.'))
  if (isNaN(prevAge) || isNaN(relTime)) return null

  const prevUnitName = unitNameById(prevState?.ageUnit, unitsList)
  const relUnitName  = unitNameById(relativeTimeUnit, unitsList)
  if (!prevUnitName || !relUnitName) return null
  if (!(prevUnitName in DAYS_PER_UNIT) || !(relUnitName in DAYS_PER_UNIT)) return null

  const totalDays        = prevAge * DAYS_PER_UNIT[prevUnitName] + relTime * DAYS_PER_UNIT[relUnitName]
  const resultInPrevUnit = totalDays / DAYS_PER_UNIT[prevUnitName]
  const rounded          = Math.round(resultInPrevUnit * 1000) / 1000 // avoid float noise

  return { age: String(rounded), ageUnit: prevState.ageUnit }
}

// After a structural change (removing or duplicating a time point),
// "previous time point" shifts for everything that comes after the
// change — so their ages, calculated against whatever their predecessor
// USED to be, go stale. This walks the array forward from fromIndex,
// recalculating each state's age against its (possibly new) immediate
// predecessor — cascading the fix through the whole rest of the chain,
// not just the one state directly touched by the edit.
const recalculateAgeChainFrom = (states, fromIndex, unitsList) => {
  const result = [...states]
  for (let i = Math.max(fromIndex, 1); i < result.length; i++) {
    const autoAge = computeAutoAge(result[i - 1], result[i].relativeTimeValue, result[i].relativeTimeUnit, unitsList)
    if (autoAge) result[i] = { ...result[i], ...autoAge }
  }
  return result
}

// ─── label style ─────────────────────────────────────────────────────────────

const LABEL_STYLE = { fontSize: 11, color: '#888', marginBottom: 2 }

// ─── value+unit field (replaces deprecated Input.Group) ──────────────────────

const ValueUnitField = ({ value, unit, onValueChange, onUnitChange, units, valuePlaceholder = 'value', disabled = false, requireUnit = false }) => {
  const filled = !disabled && String(value ?? '').trim() !== ''
  const notNumber = filled && !isNumberText(value)   // the KG takes a number
  return (
    <div style={{ display: 'flex', gap: 2 }}>
      <Input
        size="small"
        value={value}
        onChange={onValueChange}
        placeholder={valuePlaceholder}
        status={notNumber ? 'error' : ''}
        title={notNumber ? 'Please enter a number, for example 21 or 2.5' : undefined}
        style={{ width: '40%', minWidth: 0 }}
        disabled={disabled}
      />
      <Select
        showSearch
        allowClear
        optionFilterProp="children"
        size="small"
        value={unit || undefined}
        onChange={onUnitChange}
        placeholder="unit"
        status={requireUnit && filled && !unit ? 'error' : ''}   // a value needs its unit
        style={{ width: '60%', minWidth: 0 }}
        disabled={disabled}
      >
        {units.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
      </Select>
    </div>
  )
}

// ─── helpers ─────────────────────────────────────────────────────────────────

const newSubjectState = () => ({
  id: Date.now() + Math.random(),
  ageCategory: '', age: '', ageUnit: '', weight: '', weightUnit: '',
  disease: [], diseaseModel: [], subjectAttribute: [],
  additionalRemarks: '',
  // only meaningful for states after the first — time elapsed since the
  // previous state, used to build relativeTimeIndication
  relativeTimeValue: '', relativeTimeUnit: '',
})

const newGroupState = () => ({
  ageCategory: [], attribute: [], handedness: [], pathology: [],
  ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '',
})

const newSubject = () => ({
  id: Date.now() + Math.random(),
  subjectID: '', bioSex: '', species: '', strain: '', handedness: '',
  file_path: '',
  linkedSampleIds: [],
  // a subject can have several states (time points) — always at least one
  states: [newSubjectState()],
})

// Upgrades a subject saved BEFORE the multi-state feature existed (flat
// age/ageCategory/weight/handedness/disease/diseaseModel/subjectAttribute/
// additionalRemarks fields directly on the subject, no states array) into
// the current shape. Without this, importing an in-progress user's older
// saved JSON would silently make that data invisible in the UI and drop it
// entirely on the next submission — states.length check would fail, every
// state-dependent field would render blank, and the old flat fields would
// sit there unused and eventually get lost. Already-current subjects
// (states present) pass through completely untouched.
const migrateSubjectToStates = (subject) => {
  if (subject.states && subject.states.length) return subject
  const {
    age, ageUnit, weight, weightUnit, ageCategory, handedness,
    disease, diseaseModel, subjectAttribute, additionalRemarks,
    ...rest
  } = subject
  return {
    ...rest,
    handedness: handedness || '', // subject-level now, not per-state
    states: [{
      id: Date.now() + Math.random(),
      ageCategory: ageCategory || '', age: age || '', ageUnit: ageUnit || '',
      weight: weight || '', weightUnit: weightUnit || '',
      disease: disease || [], diseaseModel: diseaseModel || [],
      subjectAttribute: subjectAttribute || [], additionalRemarks: additionalRemarks || '',
      relativeTimeValue: '', relativeTimeUnit: '',
    }],
  }
}

// Upgrades a subject that already has states[] (built before handedness
// moved to the subject level) by hoisting it up from wherever it was set
// on a state, and stripping it out of every state — handedness doesn't
// vary between time points, so it doesn't belong repeated on each one.
// subject.handedness !== undefined distinguishes "already at the new
// subject level" (even if empty) from "not migrated yet" (never set
// there at all) — a brand new subject always has it defined, so this
// only touches genuinely old data.
const migrateHandednessToSubject = (subject) => {
  if (subject.handedness !== undefined) return subject
  const inherited = (subject.states || []).find(st => st.handedness)?.handedness || ''
  return {
    ...subject,
    handedness: inherited,
    states: (subject.states || []).map(({ handedness, ...rest }) => rest),
  }
}

const newTissueSampleState = () => ({
  id: Date.now() + Math.random(),
  age: '', ageUnit: '', weight: '', weightUnit: '',
  tissueSampleAttribute: [], additionalRemarks: '',
  // only meaningful for states after the first — time elapsed since the
  // previous state, used to build relativeTimeIndication
  relativeTimeValue: '', relativeTimeUnit: '',
})

const newTissueSample = () => ({
  id: Date.now() + Math.random(),
  sampleID: '', type: '', species: '', strain: '',
  biologicalSex: '', laterality: '', origin: '', pathology: [],
  linkedSubjectId: null,
  // which of the linked subject's states (time points) this was extracted
  // at — only relevant/shown when that subject has more than one state.
  // Not used at all for samples that belong to a collection — those
  // inherit the collection's own link + state instead (see below).
  linkedSubjectStateId: null,
  // a tissue sample can have several states (time points) of its own too —
  // e.g. fresh -> fixed -> sectioned -> stained — always at least one
  states: [newTissueSampleState()],
})

const newCollectionState = () => ({
  attribute: [],
  ageMin: '', ageMinUnit: '', ageMax: '', ageMaxUnit: '',
})

const newTissueSampleCollection = () => ({
  id: Date.now() + Math.random(),
  collectionID: '',
  additionalRemarks: '',
  linkedSubjectId: null,
  linkedSubjectStateId: null,
  collectionState: newCollectionState(),
  samples: [newTissueSample()]
})

// Upgrades a tissue sample saved BEFORE the multi-state feature existed
// (flat age/weight/pathology/tissueSampleAttribute/additionalRemarks
// directly on the sample, no states array) into the current shape — same
// protection as migrateSubjectToStates, same reasoning: without it,
// importing older in-progress work would silently blank out and then drop
// that data. Already-current samples pass through untouched.
const migrateTissueSampleToStates = (sample) => {
  if (sample.states && sample.states.length) return sample
  const {
    age, ageUnit, weight, weightUnit,
    pathology, tissueSampleAttribute, additionalRemarks,
    ...rest
  } = sample
  return {
    ...rest,
    pathology: pathology || [], // sample-level now, not per-state
    states: [{
      id: Date.now() + Math.random(),
      age: age || '', ageUnit: ageUnit || '', weight: weight || '', weightUnit: weightUnit || '',
      tissueSampleAttribute: tissueSampleAttribute || [],
      additionalRemarks: additionalRemarks || '',
      relativeTimeValue: '', relativeTimeUnit: '',
    }],
  }
}

// Upgrades a sample that already has states[] (built before pathology
// moved to the sample level) by hoisting it up from wherever it was set
// across the states, and stripping it out of every state. Different
// states might have had different pathology selections before this
// change — rather than picking just the first and silently losing the
// rest, this unions everything found across all states (deduplicated).
// sample.pathology !== undefined distinguishes "already at the new
// sample level" (even if empty) from "not migrated yet".
const migratePathologyToSample = (sample) => {
  if (sample.pathology !== undefined) return sample
  const merged = [...new Set((sample.states || []).flatMap(st => st.pathology || []))]
  return {
    ...sample,
    pathology: merged,
    states: (sample.states || []).map(({ pathology, ...rest }) => rest),
  }
}

// Collections used to have their own independent states[] array (like a
// subject's time points). That's now replaced with a single aggregate
// collectionState, computed FROM the member samples' own states — the
// same relationship groupState has to its subjects. Old per-time-point
// data doesn't map onto an aggregate cleanly, so rather than guess at a
// conversion, this just drops the old states array; the caller
// recomputes collectionState fresh from the actual samples right after
// this runs, so nothing is lost — it was never independently meaningful
// data in the first place, just a snapshot of what the samples already
// state on their own.
const migrateCollectionToStates = (collection) => {
  if (collection.collectionState) return collection
  const { states, ...rest } = collection
  return { ...rest, collectionState: newCollectionState() }
}

const newGroup = (index) => ({
  id: Date.now() + Math.random(),
  name: `Group ${index + 1}`,
  additionalRemarks: '',
  // group-level state (SubjectGroupState) — describes the group as a
  // whole; the individual subjects' own per-time-point states are
  // separate. See updateGroupState / recomputeGroupStateFromSubjects for
  // how the two stay in sync.
  groupState: newGroupState(),
  subjects: [newSubject()]
})

// Removes an entry from the form; asks first when the entry (or a state or member of it) was loaded from the
// Knowledge Graph, since the submission unlinks it there but does not delete it.
const confirmRemoval = (entry, warning, remove) => {
  if (!hasKgEntries(entry)) { remove(); return }
  Modal.confirm({ ...warning, okText: 'Remove', okButtonProps: { danger: true }, cancelText: 'Keep', onOk: remove })
}

// The dialog of a file import (subjects or tissue samples): what the file holds, add or replace, and what needs checking
const ImportPreviewModal = ({
  open, title, fileName, onCancel, onOk, fatal, count, okLabel, summary,
  existingCount, existingLabel, how, setHow, addText, replaceText, kgWarning,
  needsUnit, ageUnits, ageUnit, setAgeUnit, problems = [], warnings = [],
}) => (
  <Modal
    open={open} title={`${title} ${fileName || ''}`} onCancel={onCancel} width={760} cancelText="Cancel"
    okText={!fatal ? okLabel : 'Import'} okButtonProps={{ disabled: !!fatal || !count }} onOk={onOk}
  >
    {fatal && <Alert type="error" showIcon message={fatal} />}
    {!fatal && (
      <div>
        <p style={{ marginBottom: 8 }}>{summary}</p>
        {existingCount > 0 && (
          <Form.Item style={{ marginBottom: 10 }} label={<span style={LABEL_STYLE}>The form already has {existingCount} {existingLabel}{existingCount === 1 ? '' : 's'}</span>}>
            <Radio.Group value={how} onChange={(e) => setHow(e.target.value)}>
              <Radio value="add">{addText}</Radio>
              <Radio value="replace">{replaceText}</Radio>
            </Radio.Group>
          </Form.Item>
        )}
        {existingCount > 0 && how === 'replace' && kgWarning && (
          <Alert type="warning" showIcon style={{ marginBottom: 10 }}
            message={`Some of the ${existingLabel}s were loaded from the Knowledge Graph. Replacing them unlinks them from the dataset on submission; they are not deleted there.`} />
        )}
        {needsUnit && (
          <Form.Item style={{ marginBottom: 10 }} label={<span style={LABEL_STYLE}>Unit for the ages that have no unit in the file</span>}>
            <Select allowClear size="small" style={{ width: 200 }} placeholder="choose a unit" value={ageUnit || undefined} onChange={(v) => setAgeUnit(v || '')}>
              {ageUnits.map(o => <Option key={o.identifier} value={o.identifier}>{o.name}</Option>)}
            </Select>
          </Form.Item>
        )}
        {problems.length > 0 && (
          <Alert type="warning" showIcon style={{ marginBottom: 8 }}
            message={`${problems.length} thing${problems.length === 1 ? '' : 's'} to check. Values that are not recognised are left empty; you can fill them in the form afterwards.`}
            description={
              <div style={{ maxHeight: 220, overflowY: 'auto', fontSize: 12 }}>
                {problems.slice(0, 100).map((p, i) => (
                  <div key={i}>{p.line ? `Row ${p.line}` : 'Entry'} · {p.subject || '–'} · {p.column}: {p.message}</div>
                ))}
                {problems.length > 100 && <div>… and {problems.length - 100} more.</div>}
              </div>
            } />
        )}
        {warnings.map((w, i) => <div key={i} style={{ fontSize: 12, color: '#888' }}>{w}</div>)}
      </div>
    )}
  </Modal>
)

// ─── shared select props ─────────────────────────────────────────────────────

const sel = (extraStyle = {}) => ({
  showSearch: true,
  optionFilterProp: 'children',
  allowClear: true,
  style: { width: '100%', ...extraStyle },
})

// ─── SubjectRow ──────────────────────────────────────────────────────────────

const SubjectRow = ({
  field, index, onRemove, onDuplicate, onChange: onRowChange, label,
  onStateChange, onAddState, onRemoveState, onDuplicateState,
  biosex, agecategory, species, strainData,
  diseaseData, diseaseModelData, subjectAttributeData,
  handedness, ageUnits, weightUnits, timeUnits,
  allTissueSamples, allTissueCollections,
}) => {
  const filteredStrain = field.species
    ? strainData.filter(s => s.species === field.species)
    : []

  const itemStyle = (w) => ({ flex: `0 0 ${w}`, marginBottom: 0, minWidth: 0 })
  // used only in the state box below — fields grow to fill the row exactly
  // (no leftover gap), while basis sets each one's natural starting width
  const growItemStyle = (basis, grow = 1) => ({ flex: `${grow} 1 ${basis}`, marginBottom: 0, minWidth: 0 })
  const states = field.states && field.states.length ? field.states : [newSubjectState()]

  const allSamplesForLinking = [
    ...allTissueSamples.map((s, idx) => ({
      id: s.id,
      label: s.sampleID || `Sample ${idx + 1}`,
    })),
    // Collection samples are governed exclusively by their collection's
    // OWN "Extracted from subject" field, not linkable individually here —
    // that field is deliberately hidden on a per-sample basis for samples
    // inside a collection, so linking one from here has nowhere to
    // visibly show up. Only kept as an option if it's ALREADY linked this
    // way, so an existing selection doesn't disappear or turn into an
    // unresolved raw id.
    ...allTissueCollections.flatMap(c =>
      c.samples
        .filter(s => (field.linkedSampleIds || []).includes(s.id))
        .map((s, idx) => ({
          id: s.id,
          label: `[${c.collectionID || 'Collection'}] ${s.sampleID || `Sample ${idx + 1}`} (linked via its collection)`,
        }))
    )
  ]

  return (
    <div style={{
      border: '1px solid #d9d9d9', borderRadius: 8, padding: '14px 18px',
      marginBottom: 16, background: '#fff',
    }}>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ whiteSpace: 'nowrap', flexShrink: 0, fontSize: 13, fontWeight: 500 }}>
          {label ?? `Subject ${index + 1}`}, id:
        </span>
        <Input
          value={field.subjectID}
          onChange={(e) => onRowChange(index, 'subjectID', e.target.value)}
          placeholder="Generic id"
          style={{ flex: '1 1 180px', maxWidth: 260 }}
          size="small"
        />
        <Button size="small" type="default" style={{ color: 'var(--button-color-primary)', borderColor: 'var(--button-color-primary)' }} onClick={() => onDuplicate(index)}>Duplicate subject</Button>
        <Button size="small" type="text" danger onClick={() => onRemove(index)}>Remove subject</Button>
      </div>

      {/* ── subject-level fields (state-independent) ──────────────────────── */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>

        <Form.Item label={<span style={LABEL_STYLE}>Sex</span>} style={itemStyle('130px')}>
          <Select {...sel()} size="small"
            value={field.bioSex || undefined}
            onChange={(v) => onRowChange(index, 'bioSex', v ?? '')}
            placeholder="sex"
          >
            {biosex.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        <Form.Item
          label={<span style={LABEL_STYLE}>Species <span style={{ color: '#ff4d4f' }}>*</span></span>}
          style={itemStyle('260px')}
          validateStatus={field.species ? '' : 'error'}
          help={field.species ? '' : 'Required'}
        >
          <Select {...sel()} size="small"
            status={field.species ? '' : 'error'}
            value={field.species || undefined}
            onChange={(v) => onRowChange(index, { species: v ?? '', strain: '' })}
            placeholder="species"
          >
            {species.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        <Form.Item label={<span style={LABEL_STYLE}>Strain</span>} style={itemStyle('280px')}>
          <Select {...sel()} size="small"
            value={field.strain || undefined}
            onChange={(v) => onRowChange(index, 'strain', v ?? '')}
            placeholder={
              !field.species ? 'select species first'
              : filteredStrain.length === 0 ? 'none'
              : 'strain'
            }
            disabled={!field.species || filteredStrain.length === 0}
          >
            {filteredStrain.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        <Form.Item label={<span style={LABEL_STYLE}>Handedness</span>} style={itemStyle('170px')}>
          <Select {...sel()} size="small"
            value={field.handedness || undefined}
            onChange={(v) => onRowChange(index, 'handedness', v ?? '')}
            placeholder="handedness"
          >
            {handedness.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        {allSamplesForLinking.length > 0 && (
          <Form.Item
            label={<span style={LABEL_STYLE}>Extracted tissue samples</span>}
            style={itemStyle('220px')}
            //extra={<span style={{ fontSize: 10, color: '#999' }}>Only standalone samples — a sample inside a collection is linked via that collection's own field.</span>}
          >
            <Select {...sel()} size="small" mode="multiple"
              value={field.linkedSampleIds || []}
              onChange={(v) => onRowChange(index, 'linkedSampleIds', v)}
              placeholder="link tissue samples..."
            >
              {allSamplesForLinking.map(s => (
                <Option key={s.id} value={s.id}>{s.label}</Option>
              ))}
            </Select>
          </Form.Item>
        )}
      </div>

      {/* ── states (time points) — visually separated in their own boxes ──── */}
      <div style={{ marginTop: 12 }}>
        {states.map((st, si) => (
          <div key={st.id ?? si} style={{
            border: '1px solid #d9d9d9', borderRadius: 6, padding: '10px 12px',
            marginBottom: 8, background: '#fff',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#555' }}>
                Time point {si + 1}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button size="small" type="text"
                  onClick={() => onDuplicateState(index, si)}
                  style={{ fontSize: 11, color: 'var(--button-color-primary)' }}
                >
                  Duplicate time point
                </Button>
                {si > 0 && (
                  <Button size="small" type="text" danger
                    onClick={() => onRemoveState(index, si)}
                    style={{ fontSize: 11 }}
                  >
                    Remove time point
                  </Button>
                )}
              </div>
            </div>

            {/* ── Row 1: time since previous state (narrower) + age/weight ── */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 6 }}>
              {si > 0 && (
                <Form.Item label={<span style={LABEL_STYLE}>Time since previous time point</span>} style={growItemStyle('140px', 0.8)}>
                  <ValueUnitField
                    value={st.relativeTimeValue}
                    unit={st.relativeTimeUnit}
                    onValueChange={(e) => onStateChange(index, si, 'relativeTimeValue', e.target.value)}
                    onUnitChange={(v) => onStateChange(index, si, 'relativeTimeUnit', v ?? '')}
                    units={timeUnits}
                    requireUnit
                  />
                </Form.Item>
              )}

              <Form.Item
                label={<span style={LABEL_STYLE}>Age category <span style={{ color: '#ff4d4f' }}>*</span></span>}
                style={growItemStyle('150px')}
                validateStatus={st.ageCategory ? '' : 'error'}
                help={st.ageCategory ? '' : 'Required'}
              >
                <Select {...sel()} size="small"
                  status={st.ageCategory ? '' : 'error'}
                  value={st.ageCategory || undefined}
                  onChange={(v) => onStateChange(index, si, 'ageCategory', v ?? '')}
                  placeholder="age category"
                >
                  {agecategory.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Age</span>} style={growItemStyle('180px')}>
                <ValueUnitField
                  value={st.age}
                  unit={st.ageUnit}
                  onValueChange={(e) => onStateChange(index, si, 'age', e.target.value)}
                  onUnitChange={(v) => onStateChange(index, si, 'ageUnit', v ?? '')}
                  units={ageUnits}
                  requireUnit
                />
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Weight</span>} style={growItemStyle('180px')}>
                <ValueUnitField
                  value={st.weight}
                  unit={st.weightUnit}
                  onValueChange={(e) => onStateChange(index, si, 'weight', e.target.value)}
                  onUnitChange={(v) => onStateChange(index, si, 'weightUnit', v ?? '')}
                  units={weightUnits}
                  requireUnit
                />
              </Form.Item>
            </div>

            {/* ── Row 2: disease/model, handedness, attribute, remarks ────── */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>

              <Form.Item label={<span style={LABEL_STYLE}>Disease/Disease model</span>} style={growItemStyle('220px', 1.3)}>
                <Select {...sel()} size="small" mode="multiple"
                  value={[...(st.disease || []), ...(st.diseaseModel || [])]}
                  onChange={(v) => {
                    const diseaseIds    = v.filter(id => diseaseData.find(d => d.identifier === id))
                    const diseaseModIds = v.filter(id => diseaseModelData.find(d => d.identifier === id))
                    onStateChange(index, si, { disease: diseaseIds, diseaseModel: diseaseModIds })
                  }}
                  placeholder="disease / model"
                  optionFilterProp="label"
                  filterOption={(input, option) => {
                    if (!option || option.options) return false
                    return (option.label || '').toString().toLowerCase().includes(input.toLowerCase())
                  }}
                >
                  <Select.OptGroup label="Disease">
                    {diseaseData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
                  </Select.OptGroup>
                  <Select.OptGroup label="Disease Model">
                    {diseaseModelData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
                  </Select.OptGroup>
                </Select>
              </Form.Item>

              <Form.Item
                label={<span style={LABEL_STYLE}>Attribute <span style={{ color: '#ff4d4f' }}>*</span></span>}
                style={growItemStyle('150px')}
                validateStatus={(st.subjectAttribute || []).length ? '' : 'error'}
                help={(st.subjectAttribute || []).length ? '' : 'Required'}
              >
                <Select {...sel()} size="small" mode="multiple"
                  status={(st.subjectAttribute || []).length ? '' : 'error'}
                  value={st.subjectAttribute || []}
                  onChange={(v) => onStateChange(index, si, 'subjectAttribute', v)}
                  placeholder="attribute"
                >
                  {subjectAttributeData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Remarks</span>} style={growItemStyle('150px', 1.3)}>
                <Input size="small"
                  value={st.additionalRemarks || ''}
                  onChange={(e) => onStateChange(index, si, 'additionalRemarks', e.target.value)}
                  placeholder="remarks..."
                />
              </Form.Item>

            </div>
          </div>
        ))}

        <Button size="small" onClick={() => onAddState(index)}>
          + add new time point
        </Button>
      </div>
    </div>
  )
}

// ─── TissueSampleRow ─────────────────────────────────────────────────────────

const TissueSampleRow = ({
  field, index, onRemove, onDuplicate, onChange: onRowChange,
  onStateChange, onAddState, onRemoveState, onDuplicateState,
  species, strainData, biosex, lateralityData, originData,
  tissueSampleTypeData, diseaseData, diseaseModelData,
  tissueSampleAttributeData, ageUnits, weightUnits, timeUnits,
  allSubjects, allGroups,
  // true for samples that live inside a collection — the collection now
  // owns "extracted from subject/state" exclusively (every sample in it
  // must match the collection's own subject+state), so this sample's own
  // link fields are neither shown nor used.
  hideSubjectLink = false,
}) => {
  const filteredStrain = field.species
    ? strainData.filter(s => s.species === field.species)
    : []

  // once a subject is linked (directly, or inherited from a parent
  // collection), the fields we prefill from that subject/state become
  // read-only — editing them here would silently drift out of sync with
  // the subject data they're meant to mirror.
  const isPrefilled = !!field.linkedSubjectId

  const itemStyle = (w) => ({ flex: `0 0 ${w}`, marginBottom: 0, minWidth: 0 })
  const states = field.states && field.states.length ? field.states : [newTissueSampleState()]

  const allSubjectsForLinking = [
    ...allSubjects.map(s => ({ id: s.id, label: s.subjectID || `Subject ${s.id}` })),
    ...allGroups.flatMap(g =>
      g.subjects.map(s => ({ id: s.id, label: `[${g.name}] ${s.subjectID || `Subject ${s.id}`}` }))
    )
  ]

  const findLinkedSubject = (subjectId) => {
    if (!subjectId) return null
    return allSubjects.find(s => s.id === subjectId) ||
      allGroups.flatMap(g => g.subjects).find(s => s.id === subjectId) ||
      null
  }
  const linkedSubject = !hideSubjectLink ? findLinkedSubject(field.linkedSubjectId) : null
  const linkedSubjectStates = linkedSubject?.states || []

  return (
    <div style={{
      border: '1px solid #d9d9d9', borderRadius: 8, padding: '14px 18px',
      marginBottom: 16, background: '#fff',
    }}>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ whiteSpace: 'nowrap', flexShrink: 0, fontSize: 13, fontWeight: 500 }}>
          Sample {index + 1}, id:
        </span>
        <Input size="small"
          value={field.sampleID}
          onChange={(e) => onRowChange(index, 'sampleID', e.target.value)}
          placeholder="Sample id"
          style={{ flex: '1 1 180px', maxWidth: 260 }}
        />
        <Button size="small" type="default" style={{ color: 'var(--button-color-primary)', borderColor: 'var(--button-color-primary)' }} onClick={() => onDuplicate(index)}>Duplicate tissue sample</Button>
        <Button size="small" type="text" danger onClick={() => onRemove(index)}>Remove tissue sample</Button>
      </div>

      {/* ── extracted from subject / time point, plus species/strain/sex —
           all on the first line, alongside the subject-linking fields ──── */}
      {!hideSubjectLink && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: 8 }}>
          {!hideSubjectLink && allSubjectsForLinking.length > 0 && (
            <>
              <Form.Item
                label={<span style={LABEL_STYLE}>Extracted from subject <span style={{ color: '#ff4d4f' }}>*</span></span>}
                style={itemStyle('220px')}
                validateStatus={field.linkedSubjectId ? '' : 'error'}
                help={field.linkedSubjectId ? '' : 'Required'}
              >
                <Select {...sel()} size="small"
                  status={field.linkedSubjectId ? '' : 'error'}
                  value={field.linkedSubjectId || undefined}
                  onChange={(v) => onRowChange(index, { linkedSubjectId: v ?? null, linkedSubjectStateId: null })}
                  placeholder="link to subject..."
                >
                  {allSubjectsForLinking.map(s => (
                    <Option key={s.id} value={s.id}>{s.label}</Option>
                  ))}
                </Select>
              </Form.Item>

              {linkedSubjectStates.length > 1 && (
                <Form.Item
                  label={<span style={LABEL_STYLE}>Time point <span style={{ color: '#ff4d4f' }}>*</span></span>}
                  style={itemStyle('170px')}
                  validateStatus={field.linkedSubjectStateId ? '' : 'error'}
                  help={field.linkedSubjectStateId ? '' : 'Required'}
                >
                  <Select {...sel()} size="small"
                    status={field.linkedSubjectStateId ? '' : 'error'}
                    value={field.linkedSubjectStateId || undefined}
                    onChange={(v) => onRowChange(index, 'linkedSubjectStateId', v ?? null)}
                    placeholder="which time point?"
                  >
                    {linkedSubjectStates.map((st, i) => (
                      <Option key={st.id} value={st.id}>{`Time point ${i + 1}`}</Option>
                    ))}
                  </Select>
                </Form.Item>
              )}
            </>
          )}

          {!hideSubjectLink && (
            <>
              <Form.Item label={<span style={LABEL_STYLE}>Species</span>} style={itemStyle('200px')}>
                <Select {...sel()} size="small"
                  value={field.species || undefined}
                  onChange={(v) => onRowChange(index, { species: v ?? '', strain: '' })}
                  placeholder="species"
                  disabled={isPrefilled}
                >
                  {species.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Strain</span>} style={itemStyle('150px')}>
                <Select {...sel()} size="small"
                  value={field.strain || undefined}
                  onChange={(v) => onRowChange(index, 'strain', v ?? '')}
                  placeholder={
                    !field.species ? 'select species first'
                    : filteredStrain.length === 0 ? 'none'
                    : 'strain'
                  }
                  disabled={isPrefilled || !field.species || filteredStrain.length === 0}
                >
                  {filteredStrain.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Sex</span>} style={itemStyle('120px')}>
                <Select {...sel()} size="small"
                  value={field.biologicalSex || undefined}
                  onChange={(v) => onRowChange(index, 'biologicalSex', v ?? '')}
                  placeholder="sex"
                  disabled={isPrefilled}
                >
                  {biosex.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>
            </>
          )}
        </div>
      )}

      {/* ── state-independent fields ───────────────────────────────────── */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>

        <Form.Item
          label={<span style={LABEL_STYLE}>Type <span style={{ color: '#ff4d4f' }}>*</span></span>}
          style={itemStyle('160px')}
          validateStatus={field.type ? '' : 'error'}
          help={field.type ? '' : 'Required'}
        >
          <Select {...sel()} size="small"
            status={field.type ? '' : 'error'}
            value={field.type || undefined}
            onChange={(v) => onRowChange(index, 'type', v ?? '')}
            placeholder="sample type"
          >
            {tissueSampleTypeData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        <Form.Item label={<span style={LABEL_STYLE}>Laterality</span>} style={itemStyle('130px')}>
          <Select {...sel()} size="small"
            value={field.laterality || undefined}
            onChange={(v) => onRowChange(index, 'laterality', v ?? '')}
            placeholder="laterality"
          >
            {lateralityData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
          </Select>
        </Form.Item>

        <Form.Item
          label={<span style={LABEL_STYLE}>Origin <span style={{ color: '#ff4d4f' }}>*</span></span>}
          style={itemStyle('200px')}
          validateStatus={field.origin ? '' : 'error'}
          help={field.origin ? '' : 'Required'}
        >
          <Select {...sel()} size="small"
            status={field.origin ? '' : 'error'}
            value={field.origin || undefined}
            onChange={(v) => onRowChange(index, 'origin', v ?? '')}
            placeholder="origin"
            optionFilterProp="label"
            filterOption={(input, option) => {
              if (!option || option.options) return false
              return (option.label || '').toString().toLowerCase().includes(input.toLowerCase())
            }}
          >
            {[...new Set(originData.map(o => o.originType))].sort().map(type => (
              <Select.OptGroup key={type} label={type}>
                {originData
                  .filter(o => o.originType === type)
                  .map(o => (
                    <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>
                      {o.name}
                    </Option>
                  ))}
              </Select.OptGroup>
            ))}
          </Select>
        </Form.Item>

        {!hideSubjectLink && (
          <Form.Item label={<span style={LABEL_STYLE}>Pathology</span>} style={itemStyle('260px')}>
            <Select {...sel()} size="small" mode="multiple"
              value={field.pathology || []}
              onChange={(v) => onRowChange(index, 'pathology', v)}
              placeholder="disease / model"
              optionFilterProp="label"
              filterOption={(input, option) => {
                if (!option || option.options) return false
                return (option.label || '').toString().toLowerCase().includes(input.toLowerCase())
              }}
              disabled={isPrefilled}
            >
              <Select.OptGroup label="Disease">
                {diseaseData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
              </Select.OptGroup>
              <Select.OptGroup label="Disease Model">
                {diseaseModelData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
              </Select.OptGroup>
            </Select>
          </Form.Item>
        )}
      </div>

      {/* ── states (time points) — visually separated in their own boxes ──── */}
      <div style={{ marginTop: 12 }}>
        {states.map((st, si) => (
          <div key={st.id ?? si} style={{
            border: '1px solid #d9d9d9', borderRadius: 6, padding: '10px 12px',
            marginBottom: 8, background: '#fafafa',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#555' }}>
                Time point {si + 1}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button size="small" type="text"
                  onClick={() => onDuplicateState(index, si)}
                  style={{ fontSize: 11, color: 'var(--button-color-primary)' }}
                >
                  Duplicate time point
                </Button>
                {si > 0 && (
                  <Button size="small" type="text" danger
                    onClick={() => onRemoveState(index, si)}
                    style={{ fontSize: 11 }}
                  >
                    Remove time point
                  </Button>
                )}
              </div>
            </div>

            {si > 0 && (
              <Form.Item label={<span style={LABEL_STYLE}>Time since previous time point</span>} style={{ ...itemStyle('220px'), marginBottom: 8 }}>
                <ValueUnitField
                  value={st.relativeTimeValue}
                  unit={st.relativeTimeUnit}
                  onValueChange={(e) => onStateChange(index, si, 'relativeTimeValue', e.target.value)}
                  onUnitChange={(v) => onStateChange(index, si, 'relativeTimeUnit', v ?? '')}
                  units={timeUnits}
                  requireUnit
                />
              </Form.Item>
            )}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>

              <Form.Item label={<span style={LABEL_STYLE}>Age</span>} style={itemStyle('195px')}>
                <ValueUnitField
                  value={st.age}
                  unit={st.ageUnit}
                  onValueChange={(e) => onStateChange(index, si, 'age', e.target.value)}
                  onUnitChange={(v) => onStateChange(index, si, 'ageUnit', v ?? '')}
                  units={ageUnits}
                  requireUnit
                />
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Weight</span>} style={itemStyle('195px')}>
                <ValueUnitField
                  value={st.weight}
                  unit={st.weightUnit}
                  onValueChange={(e) => onStateChange(index, si, 'weight', e.target.value)}
                  onUnitChange={(v) => onStateChange(index, si, 'weightUnit', v ?? '')}
                  units={weightUnits}
                  requireUnit
                />
              </Form.Item>

              <Form.Item
                label={<span style={LABEL_STYLE}>Attribute <span style={{ color: '#ff4d4f' }}>*</span></span>}
                style={itemStyle('160px')}
                validateStatus={(st.tissueSampleAttribute || []).length ? '' : 'error'}
                help={(st.tissueSampleAttribute || []).length ? '' : 'Required'}
              >
                <Select {...sel()} size="small" mode="multiple"
                  status={(st.tissueSampleAttribute || []).length ? '' : 'error'}
                  value={st.tissueSampleAttribute || []}
                  onChange={(v) => onStateChange(index, si, 'tissueSampleAttribute', v)}
                  placeholder="attribute"
                >
                  {tissueSampleAttributeData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                </Select>
              </Form.Item>

              <Form.Item label={<span style={LABEL_STYLE}>Remarks</span>} style={{ flex: '1 1 150px', marginBottom: 0, minWidth: 0 }}>
                <Input size="small"
                  value={st.additionalRemarks || ''}
                  onChange={(e) => onStateChange(index, si, 'additionalRemarks', e.target.value)}
                  placeholder="remarks..."
                />
              </Form.Item>

            </div>
          </div>
        ))}

        <Button size="small" onClick={() => onAddState(index)}>
          + add new time point
        </Button>
      </div>
    </div>
  )
}

// ─── Subjects component ──────────────────────────────────────────────────────

export default function Subjects({ form, onChange, data = {} }) {

  const [agecategory, setAgeCat]                                 = useState([])
  const [biosex, setBiosex]                                       = useState([])
  const [handedness, setHandedness]                               = useState([])
  const [species, setSpecies]                                     = useState([])
  const [strainData, setStrainData]                               = useState([])
  const [diseaseData, setDiseaseData]                             = useState([])
  const [diseaseModelData, setDiseaseModelData]                   = useState([])
  const [subjectAttributeData, setSubjectAttributeData]           = useState([])
  const [tissueSampleTypeData, setTissueSampleTypeData]           = useState([])
  const [lateralityData, setLateralityData]                       = useState([])
  const [originData, setOriginData]                               = useState([])
  const [tissueSampleAttributeData, setTissueSampleAttributeData] = useState([])
  const [allUnits, setAllUnits]                                   = useState([])

  // An empty list of groups (as in every draft file that was saved with "subjectGroups": []) must not switch to the
  // grouped view: that hid all the flat subjects. Grouped only when there are groups and no flat subjects.
  const startMode = (sm) => ((sm?.subjectGroups?.length || 0) > 0 && !(sm?.subjects?.length || 0) ? 'grouped' : 'flat')
  const [mode, setMode]                   = useState(startMode(data.subjectMetadata))
  const [subjectsData, setSubjectData]    = useState(data.subjectMetadata?.subjects || [])
  const [groups, setGroups]               = useState(data.subjectMetadata?.subjectGroups || [])
  const [tissueCollections, setTissueCollections] = useState(data.subjectMetadata?.tissueCollections || [])
  const [tissueSamples, setTissueSamples]         = useState(data.subjectMetadata?.tissueSamples || [])
  const [tissueMode, setTissueMode]       = useState(data.subjectMetadata?.tissueCollections?.length ? 'collections' : 'flat')

  // Prefill of the subjects from an Excel or CSV file (see subjectsFileImport.js)
  const fileInputRef = useRef(null)
  const [importFile, setImportFile] = useState(null)        // { name, table } while the import dialog is open
  const [importHow, setImportHow] = useState('add')         // 'add' | 'replace', when the form already has subjects
  const [importAgeUnit, setImportAgeUnit] = useState('')    // unit for ages that have none in the file
  const tissueFileInputRef = useRef(null)
  const [tissueFile, setTissueFile] = useState(null)
  const [tissueImportHow, setTissueImportHow] = useState('add')
  const [tissueAgeUnit, setTissueAgeUnit] = useState('')
  // A draft that is imported while this step is open (the form was empty before): show the kind of content it has.
  const prevCounts = useRef({ subjects: data.subjectMetadata?.subjects?.length || 0, groups: data.subjectMetadata?.subjectGroups?.length || 0, collections: data.subjectMetadata?.tissueCollections?.length || 0 })
  useEffect(() => {
    const sm = data.subjectMetadata
    const now = { subjects: sm?.subjects?.length || 0, groups: sm?.subjectGroups?.length || 0, collections: sm?.tissueCollections?.length || 0 }
    const before = prevCounts.current
    prevCounts.current = now
    if (before.subjects + before.groups === 0 && now.subjects + now.groups > 0) setMode(startMode(sm))
    if (before.collections === 0 && now.collections > 0) setTissueMode('collections')
  }, [data.subjectMetadata?.subjects?.length, data.subjectMetadata?.subjectGroups?.length, data.subjectMetadata?.tissueCollections?.length])

  // Drives the "missing linked subject" warning banner — stays false (and
  // the banner hidden) until the user actually tries to move on from this
  // step; see the hidden Form.Item validator further down, which flips
  // this the moment form.validateFields() actually runs.
  const [showLinkWarning, setShowLinkWarning] = useState(false)
  // same idea, for the "every subject state needs an age category" check
  const [showAgeCategoryWarning, setShowAgeCategoryWarning] = useState(false)
  // same idea, for the "every subject needs a species" check
  const [showSpeciesWarning, setShowSpeciesWarning] = useState(false)
  // same idea, for the "every subject state needs an attribute" check
  const [showSubjectAttributeWarning, setShowSubjectAttributeWarning] = useState(false)
  // same idea, for the "every tissue sample needs a type/origin" checks
  const [showTypeWarning, setShowTypeWarning] = useState(false)
  const [showOriginWarning, setShowOriginWarning] = useState(false)
  const [showTissueAttributeWarning, setShowTissueAttributeWarning] = useState(false)

  const ageUnits    = allUnits.filter(u => AGE_UNIT_NAMES.has(u.name))
  const weightUnits = allUnits.filter(u => WEIGHT_UNIT_NAMES.has(u.name))

  useEffect(() => {
    setSubjectData((data.subjectMetadata?.subjects || []).map(s => migrateHandednessToSubject(migrateSubjectToStates(s))))
    setGroups((data.subjectMetadata?.subjectGroups || []).map(g => ({
      ...g,
      subjects: (g.subjects || []).map(s => migrateHandednessToSubject(migrateSubjectToStates(s))),
    })))
    // NOTE: mode is intentionally NOT re-derived here. This effect re-runs
    // on every data-prop change — which includes every keystroke, since
    // emit() updates the parent's state and the new data comes right back
    // down as a prop. Setting mode from subjectGroups' presence here used
    // to force it back to 'grouped' on every single change as soon as any
    // group had content, even after the user had deliberately switched to
    // viewing flat subjects — making it impossible to type in a flat
    // subject's id once any group existed. mode now only changes via the
    // user's own toggle click (handleModeChange), same as tissueMode.
    setTissueCollections((data.subjectMetadata?.tissueCollections || []).map(c => ({
      ...migrateCollectionToStates(c),
      samples: (c.samples || []).map(s => migratePathologyToSample(migrateTissueSampleToStates(s))),
    })))
    setTissueSamples((data.subjectMetadata?.tissueSamples || []).map(s => migratePathologyToSample(migrateTissueSampleToStates(s))))
  }, [data])

  useEffect(() => {
    const fetcher = (url, setter, key) => async () => {
      try {
        const res  = await fetch(url)
        if (!res.ok) throw new Error(`${res.status}`)
        const json = await res.json()
        setter(Array.isArray(json[key]) ? json[key] : [])
      } catch (e) { console.error(`Error fetching ${url}:`, e) }
    }
    fetcher('api/subjects/disease',              setDiseaseData,              'disease')()
    fetcher('api/subjects/diseasemodel',          setDiseaseModelData,         'diseaseModel')()
    fetcher('api/subjects/strain',                setStrainData,               'strain')()
    fetcher('api/subjects/sex',                   setBiosex,                   'biosex')()
    fetcher('api/subjects/agecategory',           setAgeCat,                   'age_cat')()
    fetcher('api/subjects/handedness',            setHandedness,               'handedness')()
    fetcher('api/subjects/species',               setSpecies,                  'species')()
    fetcher('api/subjects/units',                 setAllUnits,                 'units')()
    fetcher('api/subjects/subjectattribute',      setSubjectAttributeData,     'subjectAttribute')()
    fetcher('api/subjects/tissuesampletype',      setTissueSampleTypeData,     'tissueSampleType')()
    fetcher('api/subjects/laterality',            setLateralityData,           'laterality')()
    fetcher('api/subjects/origin',                setOriginData,               'origin')()
    fetcher('api/subjects/tissuesampleattribute', setTissueSampleAttributeData,'tissueSampleAttribute')()
  }, [])

  const emit = (patch) =>
    onChange({ subjectMetadata: { ...data.subjectMetadata, ...patch } })

  // ─── bidirectional link helpers ───────────────────────────────────────────

  const findSubjectById = (id, flatSubjects = subjectsData, grps = groups) => {
    if (!id) return null
    const flat = flatSubjects.find(s => s.id === id)
    if (flat) return flat
    for (const g of grps) {
      const found = g.subjects.find(s => s.id === id)
      if (found) return found
    }
    return null
  }

  // resolves which of a subject's states to use for prefilling — the
  // requested one if given and found, otherwise the first/baseline state
  const resolveSubjectState = (subject, stateId) => {
    if (!subject) return null
    const states = subject.states && subject.states.length ? subject.states : [newSubjectState()]
    if (stateId) {
      const found = states.find(st => st.id === stateId)
      if (found) return found
    }
    return states[0]
  }

  // builds the prefill patch that goes INTO a tissue sample from a subject.
  // species/strain/sex come from the subject itself (state-independent);
  // age and disease/disease model come from the RESOLVED STATE (a subject
  // can have several time points, each with its own age/pathology) — not
  // from the subject directly, which no longer holds those fields at all
  // since states became a list.
  const applySubjectPrefillToSample = (sample, subject, stateId) => {
    const state = resolveSubjectState(subject, stateId)
    return {
      ...sample,
      linkedSubjectId:      subject.id,
      linkedSubjectStateId: state?.id ?? null,
      species:              subject.species || '',
      strain:               subject.strain  || '',
      biologicalSex:        subject.bioSex  || '',
      // pathology is sample-level now (not per-state) — inherited from
      // the subject's state the same way species/strain/sex are.
      // Age is NOT inherited here — a tissue sample's age means time
      // since it was collected/extracted, a different concept entirely
      // from the subject's biological age, tracked independently per the
      // sample's own time points (see newTissueSampleState).
      pathology: [
        ...(state?.disease      || []),
        ...(state?.diseaseModel || []),
      ],
    }
  }

  // Whenever a subject's own data changes (species/strain/sex, or a
  // specific state's age/pathology/etc), any tissue sample or collection
  // already linked to that subject needs to be re-prefilled with the new
  // values. Without this, the "unchangeable" (disabled) fields on an
  // already-linked sample would silently go stale — showing whatever the
  // subject's data happened to be at the moment the link was first made,
  // with no way for the user to fix it since those fields are disabled.
  // Each linked sample/collection keeps re-resolving its OWN chosen
  // linkedSubjectStateId, so this correctly refreshes from the right time
  // point even when a subject has several.
  const resyncLinkedTissue = (subject, flatSamples, collections) => {
    if (!subject) return { flatSamples, collections }

    const nextFlatSamples = flatSamples.map(s =>
      s.linkedSubjectId === subject.id
        ? applySubjectPrefillToSample(s, subject, s.linkedSubjectStateId)
        : s
    )
    const nextCollections = collections.map(c => {
      if (c.linkedSubjectId !== subject.id) return c
      return { ...c, samples: c.samples.map(s => applySubjectPrefillToSample(s, subject, c.linkedSubjectStateId)) }
    })

    return { flatSamples: nextFlatSamples, collections: nextCollections }
  }

  const patchFlatSamples = (samples, targetId, patch) =>
    samples.map(s => s.id === targetId ? { ...s, ...patch } : s)

  const patchCollectionSamples = (collections, targetId, patch) =>
    collections.map(c => ({
      ...c,
      samples: c.samples.map(s => s.id === targetId ? { ...s, ...patch } : s)
    }))

  const patchFlatSubjects = (subjects, targetId, patch) =>
    subjects.map(s => s.id === targetId ? { ...s, ...patch } : s)

  const patchGroupSubjects = (grps, targetId, patch) =>
    grps.map(g => ({
      ...g,
      subjects: g.subjects.map(s => s.id === targetId ? { ...s, ...patch } : s)
    }))

  // ── dangling-reference cleanup ──────────────────────────────────────────
  const stripSampleIdsFromSubjects = (flatSubjects, grps, deletedSampleIds) => {
    if (!deletedSampleIds.length) return { flatSubjects, grps }
    const idSet = new Set(deletedSampleIds.map(String))
    const strip = (s) => {
      if (!s.linkedSampleIds?.length) return s
      const next = s.linkedSampleIds.filter(id => !idSet.has(String(id)))
      return next.length === s.linkedSampleIds.length ? s : { ...s, linkedSampleIds: next }
    }
    return {
      flatSubjects: flatSubjects.map(strip),
      grps: grps.map(g => ({ ...g, subjects: g.subjects.map(strip) })),
    }
  }

  const clearSubjectIdFromSamples = (flatSamples, collections, deletedSubjectIds) => {
    if (!deletedSubjectIds.length) return { flatSamples, collections }
    const idSet = new Set(deletedSubjectIds.map(String))
    const clear = (s) =>
      s.linkedSubjectId && idSet.has(String(s.linkedSubjectId))
        ? { ...s, linkedSubjectId: null }
        : s
    return {
      flatSamples: flatSamples.map(clear),
      collections: collections.map(c => ({
        ...c,
        linkedSubjectId: c.linkedSubjectId && idSet.has(String(c.linkedSubjectId)) ? null : c.linkedSubjectId,
        samples: c.samples.map(clear),
      })),
    }
  }

  // ── subject links samples → prefill tissues + set their linkedSubjectId ───
  const syncSubjectLinkedSamples = (
    subjectId, newSampleIds, prevSampleIds = [],
    flatSubjects = subjectsData, grps = groups
  ) => {
    const subject = findSubjectById(subjectId, flatSubjects, grps)
    if (!subject) return null

    const prevSet     = new Set(prevSampleIds.map(String))
    const newlyLinked = newSampleIds.filter(id => !prevSet.has(String(id)))
    const unlinked    = prevSampleIds.filter(id => !newSampleIds.map(String).includes(String(id)))

    let nextFlatSamples  = [...tissueSamples]
    let nextCollections  = [...tissueCollections]
    let nextFlatSubjects = flatSubjects
    let nextGroups       = grps

    // A sample being newly linked here might already belong to a
    // DIFFERENT subject — its own linkedSubjectId gets correctly
    // overwritten below, but without this, that other subject's
    // linkedSampleIds would keep a stale reference to a sample that's
    // since been reassigned elsewhere (the sample shows the new subject,
    // but the old subject's own list never finds out it lost it).
    const staleOwners = new Map() // otherSubjectId -> [sampleIds to drop]
    const allSamplesFlat = [...tissueSamples, ...tissueCollections.flatMap(c => c.samples)]
    for (const sampleId of newlyLinked) {
      const priorOwnerId = allSamplesFlat.find(s => s.id === sampleId)?.linkedSubjectId
      if (priorOwnerId && String(priorOwnerId) !== String(subjectId)) {
        if (!staleOwners.has(priorOwnerId)) staleOwners.set(priorOwnerId, [])
        staleOwners.get(priorOwnerId).push(sampleId)
      }
    }

    for (const sampleId of newlyLinked) {
      nextFlatSamples = nextFlatSamples.map(s => s.id === sampleId ? applySubjectPrefillToSample(s, subject, null) : s)
      nextCollections = nextCollections.map(c => ({
        ...c, samples: c.samples.map(s => s.id === sampleId ? applySubjectPrefillToSample(s, subject, null) : s)
      }))
    }

    for (const [priorOwnerId, sampleIds] of staleOwners) {
      const priorOwner = findSubjectById(priorOwnerId, nextFlatSubjects, nextGroups)
      if (!priorOwner) continue
      const cleanPatch = {
        linkedSampleIds: (priorOwner.linkedSampleIds || [])
          .filter(id => !sampleIds.map(String).includes(String(id)))
      }
      nextFlatSubjects = patchFlatSubjects(nextFlatSubjects, priorOwnerId, cleanPatch)
      nextGroups       = patchGroupSubjects(nextGroups, priorOwnerId, cleanPatch)
    }

    for (const sampleId of unlinked) {
      const clearPatch = { linkedSubjectId: null }
      nextFlatSamples = patchFlatSamples(nextFlatSamples, sampleId, clearPatch)
      nextCollections = patchCollectionSamples(nextCollections, sampleId, clearPatch)
    }

    setTissueSamples(nextFlatSamples)
    setTissueCollections(nextCollections)
    setSubjectData(nextFlatSubjects)
    setGroups(nextGroups)
    return {
      tissueSamples: nextFlatSamples, tissueCollections: nextCollections,
      subjects: nextFlatSubjects, subjectGroups: nextGroups,
    }
  }

  // ── tissue links subject → prefill tissue + add sample to subject's list ──
  const syncTissueLinkedSubject = (sampleId, newSubjectId, prevSubjectId, stateId = null) => {
    const subject = findSubjectById(newSubjectId)

    // 1. prefill the tissue sample
    let nextFlatSamples, nextCollections
    if (subject) {
      nextFlatSamples = tissueSamples.map(s => s.id === sampleId ? applySubjectPrefillToSample(s, subject, stateId) : s)
      nextCollections = tissueCollections.map(c => ({
        ...c, samples: c.samples.map(s => s.id === sampleId ? applySubjectPrefillToSample(s, subject, stateId) : s)
      }))
    } else {
      const clearPatch = { linkedSubjectId: newSubjectId, linkedSubjectStateId: null }
      nextFlatSamples = patchFlatSamples(tissueSamples, sampleId, clearPatch)
      nextCollections = patchCollectionSamples(tissueCollections, sampleId, clearPatch)
    }

    // 2. add sampleId to new subject's linkedSampleIds
    let nextFlatSubjects = subjectsData
    let nextGroups       = groups

    if (newSubjectId && subject) {
      const subjPatch = {
        linkedSampleIds: [...new Set([...(subject.linkedSampleIds || []), sampleId])]
      }
      nextFlatSubjects = patchFlatSubjects(subjectsData, newSubjectId, subjPatch)
      nextGroups       = patchGroupSubjects(groups, newSubjectId, subjPatch)
    }

    // 3. remove sampleId from previous subject's linkedSampleIds
    if (prevSubjectId && prevSubjectId !== newSubjectId) {
      const prevSubject = findSubjectById(prevSubjectId, nextFlatSubjects, nextGroups)
      if (prevSubject) {
        const removePatch = {
          linkedSampleIds: (prevSubject.linkedSampleIds || [])
            .filter(id => String(id) !== String(sampleId))
        }
        nextFlatSubjects = patchFlatSubjects(nextFlatSubjects, prevSubjectId, removePatch)
        nextGroups       = patchGroupSubjects(nextGroups, prevSubjectId, removePatch)
      }
    }

    setTissueSamples(nextFlatSamples)
    setTissueCollections(nextCollections)
    setSubjectData(nextFlatSubjects)
    setGroups(nextGroups)

    return {
      tissueSamples:    nextFlatSamples,
      tissueCollections: nextCollections,
      subjects:         nextFlatSubjects,
      subjectGroups:    nextGroups,
    }
  }

  // ── subject mode switch ───────────────────────────────────────────────────
  // Purely a display filter — which section is shown — NOT a migration.
  // Previously this converted subjectsData <-> groups and explicitly wiped
  // whichever one wasn't active (emit({..., subjects: undefined}) or
  // {subjectGroups: undefined}), which silently deleted real data the
  // moment someone switched the toggle. Both are now tracked independently
  // at all times, same as tissueSamples/tissueCollections already were —
  // switching this toggle only changes which section is visible.
  const handleModeChange = (e) => setMode(e.target.value)

  // ── flat subject handlers ─────────────────────────────────────────────────
  const handleSubjectChange = (i, fieldOrPatch, value) => {
    if (fieldOrPatch === 'linkedSampleIds') {
      const subject  = subjectsData[i]
      const prev     = subject?.linkedSampleIds || []
      const updated  = subjectsData.map((s, idx) =>
        idx === i ? { ...s, linkedSampleIds: value } : s
      )
      setSubjectData(updated)
      const tissueUpdates = syncSubjectLinkedSamples(subject.id, value, prev, updated, groups)
      emit(tissueUpdates || { subjects: updated })
      return
    }
    const updated = subjectsData.map((s, idx) => {
      if (idx !== i) return s
      if (typeof fieldOrPatch === 'object') return { ...s, ...fieldOrPatch }
      return { ...s, [fieldOrPatch]: value }
    })
    setSubjectData(updated)
    const { flatSamples, collections } = resyncLinkedTissue(updated[i], tissueSamples, tissueCollections)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjects: updated, tissueSamples: flatSamples, tissueCollections: collections })
  }

  // ── shared state (time-point) helpers, used by both flat and grouped subjects ──
  const patchStateInSubject = (subject, stateIndex, fieldOrPatch, value) => {
    const states = subject.states && subject.states.length ? subject.states : [newSubjectState()]
    const nextStates = states.map((st, idx) => {
      if (idx !== stateIndex) return st
      if (typeof fieldOrPatch === 'object') return { ...st, ...fieldOrPatch }
      return { ...st, [fieldOrPatch]: value }
    })
    return { ...subject, states: nextStates }
  }
  const addStateToSubject    = (subject) => ({ ...subject, states: [...(subject.states || []), newSubjectState()] })
  const removeStateFromSubject = (subject, stateIndex) => ({
    ...subject, states: (subject.states || []).filter((_, idx) => idx !== stateIndex)
  })

  // same idea, for tissue samples and collections (both use TissueSampleState)
  const patchStateInSample = (entity, stateIndex, fieldOrPatch, value) => {
    const states = entity.states && entity.states.length ? entity.states : [newTissueSampleState()]
    const nextStates = states.map((st, idx) => {
      if (idx !== stateIndex) return st
      if (typeof fieldOrPatch === 'object') return { ...st, ...fieldOrPatch }
      return { ...st, [fieldOrPatch]: value }
    })
    return { ...entity, states: nextStates }
  }
  const addStateToSample    = (entity) => ({ ...entity, states: [...(entity.states || []), newTissueSampleState()] })
  const removeStateFromSample = (entity, stateIndex) => ({
    ...entity, states: (entity.states || []).filter((_, idx) => idx !== stateIndex)
  })

  const handleSubjectStateChange = (i, si, fieldOrPatch, value) => {
    let updated = subjectsData.map((s, idx) => idx === i ? patchStateInSubject(s, si, fieldOrPatch, value) : s)

    // whenever "time since previous time point" changes for ANY state,
    // its own age needs recalculating — and so does everything after it,
    // since each one's age depends on the one before it in the chain
    if (si > 0 && (fieldOrPatch === 'relativeTimeValue' || fieldOrPatch === 'relativeTimeUnit')) {
      updated = updated.map((s, idx) =>
        idx === i ? { ...s, states: recalculateAgeChainFrom(s.states, si, ageUnits) } : s
      )
    }

    setSubjectData(updated)
    const { flatSamples, collections } = resyncLinkedTissue(updated[i], tissueSamples, tissueCollections)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjects: updated, tissueSamples: flatSamples, tissueCollections: collections })
  }
  const addSubjectState    = (i)     => {
    const updated = subjectsData.map((s, idx) => idx === i ? addStateToSubject(s) : s)
    setSubjectData(updated)
    emit({ subjects: updated })
  }
  const removeSubjectState = (i, si) => {
    const updated = subjectsData.map((s, idx) => {
      if (idx !== i) return s
      const nextStates = removeStateFromSubject(s, si).states
      // everything from si onward now has a different (or no) predecessor
      // than before the removal — recalculate their ages accordingly
      return { ...s, states: recalculateAgeChainFrom(nextStates, si, ageUnits) }
    })
    setSubjectData(updated)
    emit({ subjects: updated })
  }
  const duplicateSubjectState = (i, si) => {
    const updated = subjectsData.map((s, idx) => {
      if (idx !== i) return s
      const states = s.states || []
      const copy = { ...withoutKgIdentity(states[si]), id: Date.now() + Math.random() }
      const nextStates = [...states.slice(0, si + 1), copy, ...states.slice(si + 1)]
      // the copy lands at si+1, and everything from there on (the copy
      // itself, plus whatever used to follow the original) now has a
      // different immediate predecessor than before — recalculate the
      // whole rest of the chain, not just the copy in isolation
      return { ...s, states: recalculateAgeChainFrom(nextStates, si + 1, ageUnits) }
    })
    setSubjectData(updated)
    emit({ subjects: updated })
  }

  const addNewSubject    = () => { const u = [...subjectsData, newSubject()]; setSubjectData(u); emit({ subjects: u }) }
  const removeSubject    = (i) => {
    const deletedId = subjectsData[i]?.id
    const u = subjectsData.filter((_, idx) => idx !== i)
    const { flatSamples, collections } = clearSubjectIdFromSamples(
      tissueSamples, tissueCollections, deletedId ? [deletedId] : [])
    setSubjectData(u)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjects: u, tissueSamples: flatSamples, tissueCollections: collections })
  }
  const duplicateSubject = (i) => {
    const u = [
      ...subjectsData.slice(0, i + 1),
      { ...withoutKgIdentity(subjectsData[i]), id: Date.now() + Math.random() },
      ...subjectsData.slice(i + 1)
    ]
    setSubjectData(u); emit({ subjects: u })
  }

  // ── prefill from an Excel / CSV file ──────────────────────────────────────
  const importLookups = useMemo(() => ({
    biosex, species, strain: strainData, handedness, agecategory,
    disease: diseaseData, diseaseModel: diseaseModelData, subjectAttribute: subjectAttributeData,
    ageUnits, weightUnits, timeUnits: ageUnits,
  }), [biosex, species, strainData, handedness, agecategory, diseaseData, diseaseModelData, subjectAttributeData, allUnits])  // eslint-disable-line react-hooks/exhaustive-deps
  const imported = useMemo(
    () => (importFile ? buildFromTable(importFile.table, importLookups, { defaultAgeUnit: importAgeUnit }) : null),
    [importFile, importLookups, importAgeUnit])
  const isBlankSubject = (sub) => !String(sub.subjectID || '').trim() && (sub.states || []).every(st =>
    !st.age && !st.ageCategory && !st.weight && !(st.disease || []).length && !(st.subjectAttribute || []).length && !st.additionalRemarks)
  const existingSubjects = [...subjectsData, ...groups.flatMap(g => g.subjects || [])].filter(sub => !isBlankSubject(sub))
  const existingHasKg = hasKgEntries([...subjectsData, ...groups])

  const onImportFilePicked = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const table = await readTableFile(file)
      setImportAgeUnit('')
      setImportHow(existingSubjects.length ? 'add' : 'replace')
      setImportFile({ name: file.name, table })
    } catch (err) {
      Modal.error({ title: 'The file could not be read', content: String(err.message || err) })
    }
  }

  const applyImport = () => {
    const built = buildFromTable(importFile.table, importLookups, { defaultAgeUnit: importAgeUnit })
    if (built.fatal || !built.subjects.length) return
    const how = existingSubjects.length ? importHow : 'replace'
    const plan = planImport({ subjects: subjectsData, subjectGroups: groups }, built, how)
    const importedIds = new Set(built.subjects.map(sub => sub.id))
    const nextGroups = plan.subjectGroups.map(g => (g.subjects || []).some(sub => importedIds.has(sub.id)) ? recomputeGroupStateFromSubjects(g) : g)
    const { flatSamples, collections } = clearSubjectIdFromSamples(tissueSamples, tissueCollections, plan.removedIds)
    setSubjectData(plan.subjects)
    setGroups(nextGroups)
    setMode(plan.mode)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjects: plan.subjects, subjectGroups: nextGroups, tissueSamples: flatSamples, tissueCollections: collections })
    setImportFile(null)
    message.success(`${plan.added} subject${plan.added === 1 ? '' : 's'} imported${plan.skipped.length ? `, ${plan.skipped.length} skipped because the subject ID exists already` : ''}.`)
  }

  // kind: 'subjects' | 'tissue'; format: 'xlsx' (with the lists of allowed values) | 'csv' (the table only)
  const downloadTemplate = async (kind, format) => {
    try {
      const sheets = kind === 'tissue' ? buildTissueTemplateSheets(tissueImportLookups) : buildTemplateSheets(importLookups)
      const base = kind === 'tissue' ? 'tissue_samples_template' : 'subjects_template'
      if (format === 'csv') {
        const url = URL.createObjectURL(new Blob([csvFromRows(Object.values(sheets)[0])], { type: 'text/csv;charset=utf-8' }))
        const a = document.createElement('a'); a.href = url; a.download = `${base}.csv`; document.body.appendChild(a); a.click(); a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        return
      }
      const XLSX = await import('xlsx')
      const wb = XLSX.utils.book_new()
      for (const [name, rows] of Object.entries(sheets)) {
        const ws = XLSX.utils.aoa_to_sheet(rows)
        ws['!cols'] = (rows[0] || []).map((_, ci) => ({ wch: Math.min(60, Math.max(14, ...rows.slice(0, 40).map(r => String(r[ci] ?? '').length))) }))
        XLSX.utils.book_append_sheet(wb, ws, name)
      }
      XLSX.writeFile(wb, `${base}.xlsx`)
    } catch (err) {
      Modal.error({ title: 'The template could not be created', content: String(err.message || err) })
    }
  }

  // ── prefill the tissue samples from a file ────────────────────────────────
  const tissueImportLookups = useMemo(() => ({
    biosex, species, strain: strainData, laterality: lateralityData, tissueSampleType: tissueSampleTypeData, origin: originData,
    tissueSampleAttribute: tissueSampleAttributeData, disease: diseaseData, diseaseModel: diseaseModelData,
    ageUnits, weightUnits, timeUnits: ageUnits,
  }), [biosex, species, strainData, lateralityData, tissueSampleTypeData, originData, tissueSampleAttributeData, diseaseData, diseaseModelData, allUnits])  // eslint-disable-line react-hooks/exhaustive-deps
  const existingTissue = [...tissueSamples, ...tissueCollections.flatMap(c => c.samples || [])].filter(t => String(t.sampleID || '').trim())
  const existingTissueHasKg = hasKgEntries([...tissueSamples, ...tissueCollections])
  const tissueBuilt = useMemo(
    () => (tissueFile ? buildTissueFromTable(tissueFile.table, tissueImportLookups, { defaultAgeUnit: tissueAgeUnit }) : null),
    [tissueFile, tissueImportLookups, tissueAgeUnit])
  const tissueHow = existingTissue.length ? tissueImportHow : 'replace'
  const tissuePlan = useMemo(
    () => (tissueBuilt && !tissueBuilt.fatal
      ? planTissueImport({ subjects: subjectsData, subjectGroups: groups, tissueSamples, tissueCollections }, tissueBuilt, tissueHow, ageUnits)
      : null),
    [tissueBuilt, tissueHow, subjectsData, groups, tissueSamples, tissueCollections])   // eslint-disable-line react-hooks/exhaustive-deps

  const onTissueFilePicked = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const table = await readTableFile(file, 'tissue samples')
      setTissueAgeUnit('')
      setTissueImportHow(existingTissue.length ? 'add' : 'replace')
      setTissueFile({ name: file.name, table })
    } catch (err) {
      Modal.error({ title: 'The file could not be read', content: String(err.message || err) })
    }
  }

  const applyTissueImport = () => {
    if (!tissuePlan || !tissueBuilt || !tissueBuilt.samples.length) return
    const plan = tissuePlan
    setTissueSamples(plan.tissueSamples)
    setTissueCollections(plan.tissueCollections)
    setSubjectData(plan.subjects)
    setGroups(plan.subjectGroups)
    setTissueMode(plan.mode === 'collections' ? 'collections' : 'flat')
    emit({ tissueSamples: plan.tissueSamples, tissueCollections: plan.tissueCollections, subjects: plan.subjects, subjectGroups: plan.subjectGroups })
    setTissueFile(null)
    message.success(`${plan.added} tissue sample${plan.added === 1 ? '' : 's'} imported${plan.skipped.length ? `, ${plan.skipped.length} skipped because the sample ID exists already` : ''}.`)
  }

  // ── group handlers ────────────────────────────────────────────────────────
  const updateGroups = (next) => { setGroups(next); emit({ subjectGroups: next }) }

  const addGroup           = ()         => updateGroups([...groups, newGroup(groups.length)])
  const removeGroup        = (gi)       => {
    const deletedIds = (groups[gi]?.subjects || []).map(s => s.id)
    const nextGroups = groups.filter((_, i) => i !== gi)
    const { flatSamples, collections } = clearSubjectIdFromSamples(
      tissueSamples, tissueCollections, deletedIds)
    setGroups(nextGroups)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjectGroups: nextGroups, tissueSamples: flatSamples, tissueCollections: collections })
  }
  const renameGroup        = (gi, name) => updateGroups(groups.map((g, i) => i === gi ? { ...g, name } : g))
  const updateGroupRemarks = (gi, r)    => updateGroups(groups.map((g, i) => i === gi ? { ...g, additionalRemarks: r } : g))
  const addSubjectToGroup  = (gi)       => updateGroups(groups.map((g, i) => {
    if (i !== gi) return g
    const inherited = newSubject()
    const gs = g.groupState || newGroupState()
    // handedness is subject-level and single-valued — only prefill when
    // the group unambiguously agrees on exactly one value, same rule the
    // backend uses when writing it to SubjectGroupState
    if (gs.handedness?.length === 1) {
      inherited.handedness = gs.handedness[0]
    }
    const statePatch = {}
    // ageCategory is single-valued per state — same "only if unambiguous" rule
    if (gs.ageCategory?.length === 1) statePatch.ageCategory = gs.ageCategory[0]
    if (gs.attribute?.length) statePatch.subjectAttribute = gs.attribute
    if (gs.pathology?.length) {
      statePatch.disease      = gs.pathology.filter(id => diseaseData.find(d => d.identifier === id))
      statePatch.diseaseModel = gs.pathology.filter(id => diseaseModelData.find(d => d.identifier === id))
    }
    if (Object.keys(statePatch).length) {
      inherited.states = [{ ...inherited.states[0], ...statePatch }]
    }
    return { ...g, subjects: [...g.subjects, inherited] }
  }))

  const duplicateGroup = (gi) => {
    const copy = {
      ...withoutKgIdentity(groups[gi]),
      id:       Date.now() + Math.random(),
      name:     `${groups[gi].name} (copy)`,
      subjects: groups[gi].subjects.map(s => ({ ...withoutKgIdentity(s), id: Date.now() + Math.random() }))
    }
    updateGroups([...groups.slice(0, gi + 1), copy, ...groups.slice(gi + 1)])
  }

  // the group's own ages, categories, attributes... are computed from its subjects, so they follow a removal
  // (and are empty again when the last subject is gone)
  const removeSubjectFromGroup  = (gi, si) =>
    updateGroups(groups.map((g, i) =>
      i === gi ? recomputeGroupStateFromSubjects({ ...g, subjects: g.subjects.filter((_, j) => j !== si) }) : g
    ))

  const duplicateSubjectInGroup = (gi, si) =>
    updateGroups(groups.map((g, i) => {
      if (i !== gi) return g
      const copy = { ...withoutKgIdentity(g.subjects[si]), id: Date.now() + Math.random() }
      return { ...g, subjects: [...g.subjects.slice(0, si + 1), copy, ...g.subjects.slice(si + 1)] }
    }))

  const handleGroupSubjectChange = (gi, si, fieldOrPatch, value) => {
    if (fieldOrPatch === 'linkedSampleIds') {
      const subject = groups[gi]?.subjects?.[si]
      const prev    = subject?.linkedSampleIds || []

      const nextGroups = groups.map((g, i) => {
        if (i !== gi) return g
        const subjects = g.subjects.map((s, j) =>
          j === si ? { ...s, linkedSampleIds: value } : s
        )
        return { ...g, subjects }
      })
      setGroups(nextGroups)

      const tissueUpdates = syncSubjectLinkedSamples(
        subject.id, value, prev, subjectsData, nextGroups
      )
      emit({ subjectGroups: nextGroups, ...(tissueUpdates || {}) })
      return
    }

    let nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      const subjects = g.subjects.map((s, j) => {
        if (j !== si) return s
        if (typeof fieldOrPatch === 'object') return { ...s, ...fieldOrPatch }
        return { ...s, [fieldOrPatch]: value }
      })
      return { ...g, subjects }
    })
    nextGroups = nextGroups.map((g, i) => i === gi ? recomputeGroupStateFromSubjects(g) : g)
    const changedSubject = nextGroups[gi].subjects[si]
    const { flatSamples, collections } = resyncLinkedTissue(changedSubject, tissueSamples, tissueCollections)
    setGroups(nextGroups)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjectGroups: nextGroups, tissueSamples: flatSamples, tissueCollections: collections })
  }

  // ── group-level state (SubjectGroupState) ───────────────────────────────
  // Aggregates the group's own state from ALL of its members' states (every
  // time point, not just the first) each time anything about a member's
  // states changes: ageCategory/attribute as the union of unique values,
  // age as the {min, max} range — each end carrying its OWN unit, taken
  // from whichever specific subject-state actually holds that min/max
  // value (not a single shared unit blindly applied to both). Only
  // recomputed FROM — never cascaded back INTO — age/ageCategory, since a
  // group can legitimately span several categories or a wide age range and
  // there's no single sensible value to push down to one subject for
  // those. attribute is the one field cascaded both ways (see
  // updateGroupState below), and only applies to each subject's first
  // state, since that's the one the group-level UI is prefilling.
  const recomputeGroupStateFromSubjects = (group) => {
    const allStates = group.subjects.flatMap(s => (s.states && s.states.length) ? s.states : [{}])
    const ageCategories = [...new Set(allStates.map(st => st.ageCategory).filter(Boolean))]
    const attributes    = [...new Set(allStates.flatMap(st => st.subjectAttribute || []))]
    // handedness is subject-level (one value per subject, not per state) and
    // single-valued, same reason ageCategory doesn't cascade — there's no
    // single sensible value to push down when a group spans several
    const handednessValues = [...new Set(group.subjects.map(s => s.handedness).filter(Boolean))]
    const pathologyValues  = [...new Set(allStates.flatMap(st => [...(st.disease || []), ...(st.diseaseModel || [])]))]

    const { ageMin, ageMinUnit, ageMax, ageMaxUnit } = ageRangeOf(allStates, ageUnits)

    return {
      ...group,
      groupState: {
        ...(group.groupState || newGroupState()),
        ageCategory: ageCategories, attribute: attributes,
        handedness: handednessValues, pathology: pathologyValues,
        ageMin, ageMinUnit, ageMax, ageMaxUnit,
      },
    }
  }

  const handleGroupSubjectStateChange = (gi, si, stateIdx, fieldOrPatch, value) => {
    let nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      const subjects = g.subjects.map((s, j) => j === si ? patchStateInSubject(s, stateIdx, fieldOrPatch, value) : s)
      return { ...g, subjects }
    })

    // whenever "time since previous time point" changes for ANY state,
    // its own age needs recalculating — and so does everything after it
    if (stateIdx > 0 && (fieldOrPatch === 'relativeTimeValue' || fieldOrPatch === 'relativeTimeUnit')) {
      nextGroups = nextGroups.map((g, i) => {
        if (i !== gi) return g
        const subjects = g.subjects.map((s, j) =>
          j === si ? { ...s, states: recalculateAgeChainFrom(s.states, stateIdx, ageUnits) } : s
        )
        return { ...g, subjects }
      })
    }

    nextGroups = nextGroups.map((g, i) => i === gi ? recomputeGroupStateFromSubjects(g) : g)
    const changedSubject = nextGroups[gi].subjects[si]
    const { flatSamples, collections } = resyncLinkedTissue(changedSubject, tissueSamples, tissueCollections)
    setGroups(nextGroups)
    setTissueSamples(flatSamples)
    setTissueCollections(collections)
    emit({ subjectGroups: nextGroups, tissueSamples: flatSamples, tissueCollections: collections })
  }

  const addSubjectStateInGroup = (gi, si) => {
    let nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      return { ...g, subjects: g.subjects.map((s, j) => j === si ? addStateToSubject(s) : s) }
    })
    nextGroups = nextGroups.map((g, i) => i === gi ? recomputeGroupStateFromSubjects(g) : g)
    setGroups(nextGroups)
    emit({ subjectGroups: nextGroups })
  }

  const removeSubjectStateInGroup = (gi, si, stateIdx) => {
    let nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      const subjects = g.subjects.map((s, j) => {
        if (j !== si) return s
        const nextStates = removeStateFromSubject(s, stateIdx).states
        return { ...s, states: recalculateAgeChainFrom(nextStates, stateIdx, ageUnits) }
      })
      return { ...g, subjects }
    })
    nextGroups = nextGroups.map((g, i) => i === gi ? recomputeGroupStateFromSubjects(g) : g)
    setGroups(nextGroups)
    emit({ subjectGroups: nextGroups })
  }

  const duplicateSubjectStateInGroup = (gi, si, stateIdx) => {
    let nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      const subjects = g.subjects.map((s, j) => {
        if (j !== si) return s
        const states = s.states || []
        const copy = { ...withoutKgIdentity(states[stateIdx]), id: Date.now() + Math.random() }
        const nextStates = [...states.slice(0, stateIdx + 1), copy, ...states.slice(stateIdx + 1)]
        return { ...s, states: recalculateAgeChainFrom(nextStates, stateIdx + 1, ageUnits) }
      })
      return { ...g, subjects }
    })
    nextGroups = nextGroups.map((g, i) => i === gi ? recomputeGroupStateFromSubjects(g) : g)
    setGroups(nextGroups)
    emit({ subjectGroups: nextGroups })
  }

  // Editing the group's own state: ageCategory/age/handedness just update
  // the group display (they don't cascade down — handedness is single-
  // valued per subject, same ambiguity reason as ageCategory). attribute
  // and pathology DO cascade, overwriting every member subject's first
  // state's attribute/disease/diseaseModel, since those mappings are
  // unambiguous (both are already multi-valued per state).
  const updateGroupState = (gi, patch) => {
    const nextGroups = groups.map((g, i) => {
      if (i !== gi) return g
      const nextGroupState = { ...(g.groupState || newGroupState()), ...patch }
      let subjects = g.subjects
      if ('attribute' in patch) {
        subjects = subjects.map(s => patchStateInSubject(s, 0, 'subjectAttribute', nextGroupState.attribute || []))
      }
      if ('pathology' in patch) {
        const ids = nextGroupState.pathology || []
        const diseaseIds    = ids.filter(id => diseaseData.find(d => d.identifier === id))
        const diseaseModIds = ids.filter(id => diseaseModelData.find(d => d.identifier === id))
        subjects = subjects.map(s => patchStateInSubject(s, 0, { disease: diseaseIds, diseaseModel: diseaseModIds }))
      }
      return { ...g, groupState: nextGroupState, subjects }
    })
    setGroups(nextGroups)
    emit({ subjectGroups: nextGroups })
  }

  // ── flat tissue handlers ──────────────────────────────────────────────────
  const handleTissueSampleChange = (i, fieldOrPatch, value) => {
    const sample = tissueSamples[i]

    // subject picked/changed — TissueSampleRow sends this as an object
    // patch (not the bare string 'linkedSubjectId'), so it doesn't match
    // the generic field setter below and needs its own branch, same as
    // before but updated for the new patch shape.
    if (fieldOrPatch && typeof fieldOrPatch === 'object' && 'linkedSubjectId' in fieldOrPatch) {
      const prevSubjectId = sample?.linkedSubjectId
      const newSubjectId  = fieldOrPatch.linkedSubjectId
      const allUpdates    = syncTissueLinkedSubject(sample.id, newSubjectId, prevSubjectId, null)
      emit(allUpdates)
      return
    }

    // a specific time point picked for an already-linked subject —
    // re-prefill age/pathology from that state
    if (fieldOrPatch === 'linkedSubjectStateId') {
      const subject = findSubjectById(sample?.linkedSubjectId)
      if (subject) {
        const updated = tissueSamples.map(s => s.id === sample.id ? applySubjectPrefillToSample(s, subject, value) : s)
        setTissueSamples(updated)
        emit({ tissueSamples: updated })
        return
      }
    }

    const updated = tissueSamples.map((s, idx) => {
      if (idx !== i) return s
      if (typeof fieldOrPatch === 'object') return { ...s, ...fieldOrPatch }
      return { ...s, [fieldOrPatch]: value }
    })
    setTissueSamples(updated)
    emit({ tissueSamples: updated })
  }

  const addTissueSample    = () => { const u = [...tissueSamples, newTissueSample()]; setTissueSamples(u); emit({ tissueSamples: u }) }
  const removeTissueSample = (i) => {
    const deletedId = tissueSamples[i]?.id
    const u = tissueSamples.filter((_, idx) => idx !== i)
    const { flatSubjects, grps } = stripSampleIdsFromSubjects(
      subjectsData, groups, deletedId ? [deletedId] : [])
    setTissueSamples(u)
    setSubjectData(flatSubjects)
    setGroups(grps)
    emit({ tissueSamples: u, subjects: flatSubjects, subjectGroups: grps })
  }
  const duplicateTissueSample = (i) => {
    const u = [
      ...tissueSamples.slice(0, i + 1),
      { ...withoutKgIdentity(tissueSamples[i]), id: Date.now() + Math.random() },
      ...tissueSamples.slice(i + 1)
    ]
    setTissueSamples(u); emit({ tissueSamples: u })
  }

  const handleTissueSampleStateChange = (i, si, fieldOrPatch, value) => {
    let updated = tissueSamples.map((s, idx) => idx === i ? patchStateInSample(s, si, fieldOrPatch, value) : s)

    // whenever "time since previous time point" changes for ANY state,
    // its own age needs recalculating — and so does everything after it
    if (si > 0 && (fieldOrPatch === 'relativeTimeValue' || fieldOrPatch === 'relativeTimeUnit')) {
      updated = updated.map((s, idx) =>
        idx === i ? { ...s, states: recalculateAgeChainFrom(s.states, si, ageUnits) } : s
      )
    }

    setTissueSamples(updated)
    emit({ tissueSamples: updated })
  }
  const addTissueSampleState    = (i)     => {
    const updated = tissueSamples.map((s, idx) => idx === i ? addStateToSample(s) : s)
    setTissueSamples(updated)
    emit({ tissueSamples: updated })
  }
  const removeTissueSampleState = (i, si) => {
    const updated = tissueSamples.map((s, idx) => {
      if (idx !== i) return s
      const nextStates = removeStateFromSample(s, si).states
      return { ...s, states: recalculateAgeChainFrom(nextStates, si, ageUnits) }
    })
    setTissueSamples(updated)
    emit({ tissueSamples: updated })
  }
  const duplicateTissueSampleState = (i, si) => {
    const updated = tissueSamples.map((s, idx) => {
      if (idx !== i) return s
      const states = s.states || []
      const copy = { ...withoutKgIdentity(states[si]), id: Date.now() + Math.random() }
      const nextStates = [...states.slice(0, si + 1), copy, ...states.slice(si + 1)]
      return { ...s, states: recalculateAgeChainFrom(nextStates, si + 1, ageUnits) }
    })
    setTissueSamples(updated)
    emit({ tissueSamples: updated })
  }

  // ── collection handlers ───────────────────────────────────────────────────
  const updateCollections = (next) => { setTissueCollections(next); emit({ tissueCollections: next }) }

  // ── collection-level state (TissueSampleCollectionState) ─────────────────
  // Same relationship as recomputeGroupStateFromSubjects/updateGroupState
  // have to a subject group, applied here to a collection's member
  // samples instead: aggregates attribute as the union of unique values
  // across every sample's every time point, and age as the {min, max}
  // range, each end carrying its own unit from whichever sample-state
  // actually holds that value. Only recomputed FROM — never cascaded back
  // INTO — age, for the same reason as groups: a collection can span a
  // wide age range and there's no single value to push down. attribute is
  // cascaded both ways (see updateCollectionState below), applying to
  // each sample's first state, the one this UI is prefilling.
  const recomputeCollectionStateFromSamples = (collection) => {
    const allStates = collection.samples.flatMap(s => (s.states && s.states.length) ? s.states : [{}])
    const attributes = [...new Set(allStates.flatMap(st => st.tissueSampleAttribute || []))]

    const { ageMin, ageMinUnit, ageMax, ageMaxUnit } = ageRangeOf(allStates, ageUnits)

    return {
      ...collection,
      collectionState: {
        ...(collection.collectionState || newCollectionState()),
        attribute: attributes,
        ageMin, ageMinUnit, ageMax, ageMaxUnit,
      },
    }
  }

  const updateCollectionState = (ci, patch) => {
    const nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      const nextCollectionState = { ...(c.collectionState || newCollectionState()), ...patch }
      const samples = 'attribute' in patch
        ? c.samples.map(s => patchStateInSample(s, 0, 'tissueSampleAttribute', nextCollectionState.attribute || []))
        : c.samples
      return { ...c, collectionState: nextCollectionState, samples }
    })
    setTissueCollections(nextCollections)
    emit({ tissueCollections: nextCollections })
  }

  const addCollection       = ()          => updateCollections([...tissueCollections, newTissueSampleCollection()])
  const removeCollection    = (ci)        => {
    const deletedIds = (tissueCollections[ci]?.samples || []).map(s => s.id)
    const rest = tissueCollections.filter((_, i) => i !== ci)
    const nextCollections = rest   // removing the last one leaves none; "Add new collection" makes a new one
    const { flatSubjects, grps } = stripSampleIdsFromSubjects(
      subjectsData, groups, deletedIds)
    setTissueCollections(nextCollections)
    setSubjectData(flatSubjects)
    setGroups(grps)
    emit({ tissueCollections: nextCollections, subjects: flatSubjects, subjectGroups: grps })
  }
  const renameCollection    = (ci, id)    => updateCollections(tissueCollections.map((c, i) => i === ci ? { ...c, collectionID: id } : c))
  const updateCollRemarks   = (ci, r)     => updateCollections(tissueCollections.map((c, i) => i === ci ? { ...c, additionalRemarks: r } : c))
  // ── whole collection links subject → cascade prefill to every sample in it ──
  const updateCollLinkedSubject = (ci, subjectId) => {
    const collection = tissueCollections[ci]
    if (!collection) return

    const prevSubjectId = collection.linkedSubjectId || null
    const newSubjectId  = subjectId ?? null
    const sampleIds     = collection.samples.map(s => s.id)
    const subject       = findSubjectById(newSubjectId)

    // 1. set the collection's own link + prefill every sample inside it
    const nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return {
        ...c,
        linkedSubjectId: newSubjectId,
        linkedSubjectStateId: null, // a state picked for the old subject wouldn't be valid for a new one
        samples: subject
          ? c.samples.map(s => applySubjectPrefillToSample(s, subject, null))
          : c.samples.map(s => ({ ...s, linkedSubjectId: newSubjectId })),
      }
    })

    // 2. add all of this collection's sampleIds to the new subject's linkedSampleIds
    let nextFlatSubjects = subjectsData
    let nextGroups       = groups

    if (newSubjectId && subject) {
      const subjPatch = {
        linkedSampleIds: [...new Set([...(subject.linkedSampleIds || []), ...sampleIds])]
      }
      nextFlatSubjects = patchFlatSubjects(subjectsData, newSubjectId, subjPatch)
      nextGroups       = patchGroupSubjects(groups, newSubjectId, subjPatch)
    }

    // 3. remove them from the previous subject's linkedSampleIds, if changed
    if (prevSubjectId && prevSubjectId !== newSubjectId) {
      const prevSubject = findSubjectById(prevSubjectId, nextFlatSubjects, nextGroups)
      if (prevSubject) {
        const idSet = new Set(sampleIds.map(String))
        const removePatch = {
          linkedSampleIds: (prevSubject.linkedSampleIds || [])
            .filter(id => !idSet.has(String(id)))
        }
        nextFlatSubjects = patchFlatSubjects(nextFlatSubjects, prevSubjectId, removePatch)
        nextGroups       = patchGroupSubjects(nextGroups, prevSubjectId, removePatch)
      }
    }

    setTissueCollections(nextCollections)
    setSubjectData(nextFlatSubjects)
    setGroups(nextGroups)

    emit({
      tissueCollections: nextCollections,
      subjects:          nextFlatSubjects,
      subjectGroups:     nextGroups,
    })
  }

  const updateCollLinkedSubjectState = (ci, stateId) => {
    const collection = tissueCollections[ci]
    if (!collection) return
    const subject = findSubjectById(collection.linkedSubjectId)

    const nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return {
        ...c,
        linkedSubjectStateId: stateId ?? null,
        samples: subject
          ? c.samples.map(s => applySubjectPrefillToSample(s, subject, stateId))
          : c.samples,
      }
    })
    setTissueCollections(nextCollections)
    emit({ tissueCollections: nextCollections })
  }

  const duplicateCollection = (ci) => {
    const copy = {
      ...withoutKgIdentity(tissueCollections[ci]),
      id:                Date.now() + Math.random(),
      collectionID:      `${tissueCollections[ci].collectionID} (copy)`,
      additionalRemarks: tissueCollections[ci].additionalRemarks || '',
      samples:           tissueCollections[ci].samples.map(s => ({ ...withoutKgIdentity(s), id: Date.now() + Math.random() }))
    }
    updateCollections([...tissueCollections.slice(0, ci + 1), copy, ...tissueCollections.slice(ci + 1)])
  }

  const addSampleToCollection = (ci) => updateCollections(tissueCollections.map((c, i) => {
    if (i !== ci) return c
    const subject  = findSubjectById(c.linkedSubjectId)
    const newSample = subject
      ? applySubjectPrefillToSample(newTissueSample(), subject, c.linkedSubjectStateId)
      : newTissueSample()
    return { ...c, samples: [...c.samples, newSample] }
  }))
  const removeSampleFromCollection  = (ci, si) => {
    const deletedId = tissueCollections[ci]?.samples?.[si]?.id
    const nextCollections = tissueCollections.map((c, i) =>
      i === ci ? recomputeCollectionStateFromSamples({ ...c, samples: c.samples.filter((_, j) => j !== si) }) : c)
    const { flatSubjects, grps } = stripSampleIdsFromSubjects(
      subjectsData, groups, deletedId ? [deletedId] : [])
    setTissueCollections(nextCollections)
    setSubjectData(flatSubjects)
    setGroups(grps)
    emit({ tissueCollections: nextCollections, subjects: flatSubjects, subjectGroups: grps })
  }
  const duplicateSampleInCollection = (ci, si) =>
    updateCollections(tissueCollections.map((c, i) => {
      if (i !== ci) return c
      const copy = { ...withoutKgIdentity(c.samples[si]), id: Date.now() + Math.random() }
      return { ...c, samples: [...c.samples.slice(0, si + 1), copy, ...c.samples.slice(si + 1)] }
    }))

  const handleCollectionSampleChange = (ci, si, fieldOrPatch, value) => {
    if (fieldOrPatch === 'linkedSubjectId') {
      const sample        = tissueCollections[ci]?.samples?.[si]
      const prevSubjectId = sample?.linkedSubjectId
      const allUpdates    = syncTissueLinkedSubject(sample.id, value, prevSubjectId)
      emit(allUpdates)
      return
    }
    const nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      const samples = c.samples.map((s, j) => {
        if (j !== si) return s
        if (typeof fieldOrPatch === 'object') return { ...s, ...fieldOrPatch }
        return { ...s, [fieldOrPatch]: value }
      })
      return { ...c, samples }
    })
    updateCollections(nextCollections)
  }

  const handleCollectionSampleStateChange = (ci, si, stateIdx, fieldOrPatch, value) => {
    let nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return {
        ...c, samples: c.samples.map((s, j) => {
          if (j !== si) return s
          let nextStates = patchStateInSample(s, stateIdx, fieldOrPatch, value).states
          if (stateIdx > 0 && (fieldOrPatch === 'relativeTimeValue' || fieldOrPatch === 'relativeTimeUnit')) {
            nextStates = recalculateAgeChainFrom(nextStates, stateIdx, ageUnits)
          }
          return { ...s, states: nextStates }
        })
      }
    })
    nextCollections = nextCollections.map((c, i) => i === ci ? recomputeCollectionStateFromSamples(c) : c)
    updateCollections(nextCollections)
  }
  const addCollectionSampleState = (ci, si) => {
    let nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return { ...c, samples: c.samples.map((s, j) => j === si ? addStateToSample(s) : s) }
    })
    nextCollections = nextCollections.map((c, i) => i === ci ? recomputeCollectionStateFromSamples(c) : c)
    updateCollections(nextCollections)
  }
  const removeCollectionSampleState = (ci, si, stateIdx) => {
    let nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return {
        ...c, samples: c.samples.map((s, j) => {
          if (j !== si) return s
          const nextStates = removeStateFromSample(s, stateIdx).states
          return { ...s, states: recalculateAgeChainFrom(nextStates, stateIdx, ageUnits) }
        })
      }
    })
    nextCollections = nextCollections.map((c, i) => i === ci ? recomputeCollectionStateFromSamples(c) : c)
    updateCollections(nextCollections)
  }
  const duplicateCollectionSampleState = (ci, si, stateIdx) => {
    let nextCollections = tissueCollections.map((c, i) => {
      if (i !== ci) return c
      return {
        ...c, samples: c.samples.map((s, j) => {
          if (j !== si) return s
          const states = s.states || []
          const copy = { ...withoutKgIdentity(states[stateIdx]), id: Date.now() + Math.random() }
          const nextStates = [...states.slice(0, stateIdx + 1), copy, ...states.slice(stateIdx + 1)]
          return { ...s, states: recalculateAgeChainFrom(nextStates, stateIdx + 1, ageUnits) }
        })
      }
    })
    nextCollections = nextCollections.map((c, i) => i === ci ? recomputeCollectionStateFromSamples(c) : c)
    updateCollections(nextCollections)
  }

  // ── row props bundles ─────────────────────────────────────────────────────
  const subjectRowProps = {
    biosex, agecategory, species, strainData,
    diseaseData, diseaseModelData, subjectAttributeData,
    handedness, ageUnits, weightUnits,
    timeUnits: ageUnits,
    allTissueSamples:    tissueSamples,
    allTissueCollections: tissueCollections,
  }

  const tissueRowProps = {
    species, strainData, biosex, lateralityData,
    originData, tissueSampleTypeData,
    diseaseData, diseaseModelData, tissueSampleAttributeData,
    ageUnits, weightUnits, timeUnits: ageUnits,
    allSubjects: subjectsData,
    allGroups:   groups,
  }

  const allSubjectsForCollectionLinking = [
    ...subjectsData.map(s => ({ id: s.id, label: s.subjectID || `Subject ${s.id}` })),
    ...groups.flatMap(g =>
      g.subjects.map(s => ({ id: s.id, label: `[${g.name}] ${s.subjectID || `Subject ${s.id}`}` }))
    )
  ]

  // "incomplete" now covers two things: no subject linked at all, OR a
  // subject linked that has multiple time points but none chosen (that
  // choice is required too, same as the link itself).
  const isLinkIncomplete = (item) => {
    if (!item.linkedSubjectId) return true
    const subject = findSubjectById(item.linkedSubjectId)
    if (subject && subject.states && subject.states.length > 1 && !item.linkedSubjectStateId) return true
    return false
  }

  const missingSubjectLinkCount = allSubjectsForCollectionLinking.length > 0
    ? tissueSamples.filter(isLinkIncomplete).length +
      tissueCollections.filter(isLinkIncomplete).length
    : 0

  const allSamplesFlatAndInCollections = [...tissueSamples, ...tissueCollections.flatMap(c => c.samples)]
  const missingTypeCount   = allSamplesFlatAndInCollections.filter(s => !s.type).length
  const missingOriginCount = allSamplesFlatAndInCollections.filter(s => !s.origin).length
  const missingTissueAttributeCount = allSamplesFlatAndInCollections
    .flatMap(s => s.states || [])
    .filter(st => !(st.tissueSampleAttribute || []).length).length

  const allSubjectStates = [
    ...subjectsData.flatMap(s => s.states || []),
    ...groups.flatMap(g => g.subjects.flatMap(s => s.states || [])),
  ]
  const missingAgeCategoryCount = allSubjectStates.filter(st => !st.ageCategory).length
  const missingSubjectAttributeCount = allSubjectStates.filter(st => !(st.subjectAttribute || []).length).length

  const allSubjectsFlat = [...subjectsData, ...groups.flatMap(g => g.subjects)]
  const missingSpeciesCount = allSubjectsFlat.filter(s => !s.species).length

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <div>
      <p className="step-title">Subjects & Tissue Samples</p>

      <Tabs defaultActiveKey="subjects">

        {/* ══ SUBJECTS ══════════════════════════════════════════════════════ */}
        <TabPane tab="Subjects" key="subjects">
          <div style={{ marginBottom: 14, padding: '10px 14px', border: '1px dashed #d9d9d9', borderRadius: 8, background: '#fafafa' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={() => fileInputRef.current?.click()}>Fill in from an Excel or CSV file</Button>
              <Button type="link" onClick={() => downloadTemplate('subjects', 'xlsx')} style={{ padding: 0 }}>Download the Excel template</Button>
              <Button type="link" onClick={() => downloadTemplate('subjects', 'csv')} style={{ padding: 0 }}>Download the CSV template</Button>
              <input ref={fileInputRef} type="file" accept=".xlsx,.csv,.tsv,.txt" style={{ display: 'none' }} onChange={onImportFilePicked} data-testid="subjects-file-input" />
            </div>
            <div style={{ fontSize: 12, color: '#888', marginTop: 6 }}>
              One row per subject and time point. The file is read in your browser and is not sent anywhere; you can edit everything afterwards.
            </div>
          </div>

          <ImportPreviewModal
            open={!!importFile} title="Import subjects from" fileName={importFile?.name}
            onCancel={() => setImportFile(null)} onOk={applyImport}
            fatal={imported?.fatal} count={imported?.subjects?.length || 0}
            okLabel={`Import ${imported?.subjects?.length || 0} subject${imported?.subjects?.length === 1 ? '' : 's'}`}
            summary={imported && !imported.fatal ? `${imported.subjects.length} subject${imported.subjects.length === 1 ? '' : 's'} with ${imported.statesRead} time point${imported.statesRead === 1 ? '' : 's'}${imported.hasGroupColumn ? `, in ${imported.groups.length} group${imported.groups.length === 1 ? '' : 's'} (${imported.groups.map(g => g.name).join(', ')})` : ', as individual subjects'}.` : ''}
            existingCount={existingSubjects.length} existingLabel="subject" how={importHow} setHow={setImportHow}
            addText="Add the subjects of the file to the ones in the form (a subject with an ID that is already in the form is not imported again; the one in the form stays as it is)" replaceText="Replace all subjects and groups"
            kgWarning={existingHasKg}
            needsUnit={!!imported?.problems?.some(p => p.column === 'age_unit')} ageUnits={ageUnits} ageUnit={importAgeUnit} setAgeUnit={setImportAgeUnit}
            problems={imported?.problems} warnings={imported?.warnings}
          />

          <Form.Item label={<span style={LABEL_STYLE}>Are subjects organised into groups?</span>}>
            <Radio.Group value={mode} onChange={handleModeChange}>
              <Radio.Button value="flat">No — individual subjects</Radio.Button>
              <Radio.Button value="grouped">Yes — subject groups</Radio.Button>
            </Radio.Group>
          </Form.Item>

          {showAgeCategoryWarning && missingAgeCategoryCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingAgeCategoryCount} subject state${missingAgeCategoryCount === 1 ? '' : 's'} missing an age category`}
              description="Every subject's state needs an age category — look for the fields outlined in red below."
            />
          )}

          {showSpeciesWarning && missingSpeciesCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingSpeciesCount} subject${missingSpeciesCount === 1 ? '' : 's'} missing a species`}
              description="Every subject needs a species — look for the fields outlined in red below."
            />
          )}

          {showSubjectAttributeWarning && missingSubjectAttributeCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingSubjectAttributeCount} subject state${missingSubjectAttributeCount === 1 ? '' : 's'} missing an attribute`}
              description="Every subject's state needs at least one attribute — look for the fields outlined in red below."
            />
          )}

          <Form form={form} layout="vertical" onValuesChange={() => {}}>

            {/* Hidden — same mechanism as the tissue-link check: hooks the
                "every subject state needs an age category" check into the
                wizard's existing form.validateFields() call. */}
            <Form.Item
              name={['subjectMetadata', '_ageCategoryCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingAgeCategoryCount > 0) {
                    setShowAgeCategoryWarning(true)
                    return Promise.reject(new Error(
                      `${missingAgeCategoryCount} subject state(s) are missing an age category.`
                    ))
                  }
                  setShowAgeCategoryWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {/* Hidden — same mechanism, for "every subject state needs an attribute". */}
            <Form.Item
              name={['subjectMetadata', '_subjectAttributeCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingSubjectAttributeCount > 0) {
                    setShowSubjectAttributeWarning(true)
                    return Promise.reject(new Error(
                      `${missingSubjectAttributeCount} subject state(s) are missing an attribute.`
                    ))
                  }
                  setShowSubjectAttributeWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>


            {/* Hidden — same mechanism, for "every subject needs a species". */}
            <Form.Item
              name={['subjectMetadata', '_speciesCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingSpeciesCount > 0) {
                    setShowSpeciesWarning(true)
                    return Promise.reject(new Error(
                      `${missingSpeciesCount} subject(s) are missing a species.`
                    ))
                  }
                  setShowSpeciesWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {mode === 'flat' && (
              <>
                {subjectsData.map((field, index) => (
                  <SubjectRow key={field.id} field={field} index={index}
                    onRemove={(i) => confirmRemoval(subjectsData[i], removalWarning('subject'), () => removeSubject(i))} onDuplicate={duplicateSubject}
                    onChange={handleSubjectChange}
                    onStateChange={handleSubjectStateChange}
                    onAddState={addSubjectState}
                    onRemoveState={(i, si) => confirmRemoval(subjectsData[i]?.states?.[si], removalWarning('time point', 'subject'), () => removeSubjectState(i, si))}
                    onDuplicateState={duplicateSubjectState}
                    {...subjectRowProps}
                  />
                ))}
                <div style={{ textAlign: 'center', margin: '16px 0' }}>
                  <Button type="dashed" onClick={addNewSubject} style={{ width: '30%' }}>
                    Add new subject
                  </Button>
                </div>
              </>
            )}

            {mode === 'grouped' && (
              <>
                {groups.map((group, gi) => (
                  <div key={group.id} style={{ border: '1px solid #d9d9d9', borderRadius: 8, padding: '14px 18px', marginBottom: 20, background: '#fafafa' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                      <Input value={group.name} size="small"
                        style={{ fontWeight: 600, width: 200 }}
                        onChange={(e) => renameGroup(gi, e.target.value)}
                        placeholder={`Group ${gi + 1} name`}
                      />
                      <Button size="small" type="default" style={{ color: 'var(--button-color-primary)', borderColor: 'var(--button-color-primary)' }} onClick={() => duplicateGroup(gi)}>Duplicate group</Button>
                      <Button size="small" type="text" danger
                        onClick={() => confirmRemoval(groups[gi], removalWarning('group'), () => removeGroup(gi))}
                      >
                        Remove group
                      </Button>
                    </div>
                    <Form.Item label={<span style={LABEL_STYLE}>Enter your comments about this group of subjects</span>} style={{ marginBottom: 12 }}>
                      <Input size="small" value={group.additionalRemarks || ''}
                        onChange={(e) => updateGroupRemarks(gi, e.target.value)}
                        placeholder="Remarks..."
                      />
                    </Form.Item>

                    {/* ── group-level state (SubjectGroupState) ──────────────── */}
                    <div style={{
                      border: '1px solid #d9d9d9', borderRadius: 6, padding: '10px 12px',
                      marginBottom: 14, background: '#fff',
                    }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 8 }}>
                        Common characteristics for subjects in this group
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                        <Form.Item label={<span style={LABEL_STYLE}>Age category</span>} style={{ flex: '0 0 220px', marginBottom: 0 }}>
                          <Select {...sel()} size="small" mode="multiple"
                            value={group.groupState?.ageCategory || []}
                            onChange={(v) => updateGroupState(gi, { ageCategory: v })}
                            placeholder="age category (this group spans)..."
                          >
                            {agecategory.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                          </Select>
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Attribute</span>} style={{ flex: '0 0 220px', marginBottom: 0 }}>
                          <Select {...sel()} size="small" mode="multiple"
                            value={group.groupState?.attribute || []}
                            onChange={(v) => updateGroupState(gi, { attribute: v })}
                            placeholder="attribute..."
                          >
                            {subjectAttributeData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                          </Select>
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Handedness</span>} style={{ flex: '0 0 220px', marginBottom: 0 }}>
                          <Select {...sel()} size="small" mode="multiple"
                            value={group.groupState?.handedness || []}
                            onChange={(v) => updateGroupState(gi, { handedness: v })}
                            placeholder="handedness (this group spans)..."
                          >
                            {handedness.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                          </Select>
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Pathology</span>} style={{ flex: '0 0 260px', marginBottom: 0 }}>
                          <Select {...sel()} size="small" mode="multiple"
                            value={group.groupState?.pathology || []}
                            onChange={(v) => updateGroupState(gi, { pathology: v })}
                            placeholder="disease / model"
                            optionFilterProp="label"
                            filterOption={(input, option) => {
                              if (!option || option.options) return false
                              return (option.label || '').toString().toLowerCase().includes(input.toLowerCase())
                            }}
                          >
                            <Select.OptGroup label="Disease">
                              {diseaseData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
                            </Select.OptGroup>
                            <Select.OptGroup label="Disease Model">
                              {diseaseModelData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition} label={o.name}>{o.name}</Option>)}
                            </Select.OptGroup>
                          </Select>
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Age range (min)</span>} style={{ flex: '0 0 195px', marginBottom: 0 }}>
                          <ValueUnitField
                            value={group.groupState?.ageMin || ''}
                            unit={group.groupState?.ageMinUnit || ''}
                            onValueChange={(e) => updateGroupState(gi, { ageMin: e.target.value })}
                            onUnitChange={(v) => updateGroupState(gi, { ageMinUnit: v ?? '' })}
                            units={ageUnits}
                            valuePlaceholder="min age"
                          />
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Age range (max)</span>} style={{ flex: '0 0 195px', marginBottom: 0 }}>
                          <ValueUnitField
                            value={group.groupState?.ageMax || ''}
                            unit={group.groupState?.ageMaxUnit || ''}
                            onValueChange={(e) => updateGroupState(gi, { ageMax: e.target.value })}
                            onUnitChange={(v) => updateGroupState(gi, { ageMaxUnit: v ?? '' })}
                            units={ageUnits}
                            valuePlaceholder="max age"
                          />
                        </Form.Item>
                      </div>
                      <div style={{ fontSize: 11, color: '#999', marginTop: 6 }}>
                        Age category, handedness, and age range fill in automatically from every subject below
                        (handedness from each subject directly, the rest from every time point).
                        Attribute and pathology can be set here and apply to every subject's first time point.
                      </div>
                    </div>

                    {group.subjects.map((field, si) => (
                      <SubjectRow key={field.id} field={field} index={si}
                        label={`Subject ${si + 1}`}
                        onRemove={(i)            => confirmRemoval(groups[gi]?.subjects?.[i], removalWarning('subject'), () => removeSubjectFromGroup(gi, i))}
                        onDuplicate={(i)         => duplicateSubjectInGroup(gi, i)}
                        onChange={(i, fOrP, val) => handleGroupSubjectChange(gi, i, fOrP, val)}
                        onStateChange={(i, si2, fOrP, val) => handleGroupSubjectStateChange(gi, i, si2, fOrP, val)}
                        onAddState={(i)          => addSubjectStateInGroup(gi, i)}
                        onRemoveState={(i, si2)  => confirmRemoval(groups[gi]?.subjects?.[i]?.states?.[si2], removalWarning('time point', 'subject'), () => removeSubjectStateInGroup(gi, i, si2))}
                        onDuplicateState={(i, si2) => duplicateSubjectStateInGroup(gi, i, si2)}
                        {...subjectRowProps}
                      />
                    ))}
                    <div style={{ textAlign: 'center', marginTop: 8 }}>
                      <Button type="dashed" size="small"
                        onClick={() => addSubjectToGroup(gi)} style={{ width: '40%' }}
                      >
                        + Add subject to {group.name}
                      </Button>
                    </div>
                  </div>
                ))}
                <div style={{ textAlign: 'center', margin: '16px 0' }}>
                  <Button type="dashed" onClick={addGroup} style={{ width: '30%' }}>
                    + Add new group
                  </Button>
                </div>
              </>
            )}
          </Form>
        </TabPane>

        {/* ══ TISSUE SAMPLES ════════════════════════════════════════════════ */}
        <TabPane tab="Tissue Samples" key="tissue">
          <div style={{ marginBottom: 14, padding: '10px 14px', border: '1px dashed #d9d9d9', borderRadius: 8, background: '#fafafa' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={() => tissueFileInputRef.current?.click()}>Fill in from an Excel or CSV file</Button>
              <Button type="link" onClick={() => downloadTemplate('tissue', 'xlsx')} style={{ padding: 0 }}>Download the Excel template</Button>
              <Button type="link" onClick={() => downloadTemplate('tissue', 'csv')} style={{ padding: 0 }}>Download the CSV template</Button>
              <input ref={tissueFileInputRef} type="file" accept=".xlsx,.csv,.tsv,.txt" style={{ display: 'none' }} onChange={onTissueFilePicked} data-testid="tissue-file-input" />
            </div>
            <div style={{ fontSize: 12, color: '#888', marginTop: 6 }}>
              One row per tissue sample and time point. Fill in the subjects first: the samples are linked to them by subject_id. The file is read in your browser and is not sent anywhere.
            </div>
          </div>

          <ImportPreviewModal
            open={!!tissueFile} title="Import tissue samples from" fileName={tissueFile?.name}
            onCancel={() => setTissueFile(null)} onOk={applyTissueImport}
            fatal={tissueBuilt?.fatal} count={tissueBuilt?.samples?.length || 0}
            okLabel={`Import ${tissueBuilt?.samples?.length || 0} tissue sample${tissueBuilt?.samples?.length === 1 ? '' : 's'}`}
            summary={tissueBuilt && !tissueBuilt.fatal ? `${tissueBuilt.samples.length} tissue sample${tissueBuilt.samples.length === 1 ? '' : 's'} with ${tissueBuilt.statesRead} time point${tissueBuilt.statesRead === 1 ? '' : 's'}${tissueBuilt.hasCollectionColumn ? `, in ${tissueBuilt.collections.length} collection${tissueBuilt.collections.length === 1 ? '' : 's'} (${tissueBuilt.collections.map(c => c.collectionID).join(', ')})` : ', as individual samples'}.` : ''}
            existingCount={existingTissue.length} existingLabel="tissue sample" how={tissueImportHow} setHow={setTissueImportHow}
            addText="Add the samples of the file to the ones in the form (a sample with an ID that is already in the form is not imported again; the one in the form stays as it is)" replaceText="Replace all tissue samples and collections"
            kgWarning={existingTissueHasKg}
            needsUnit={!!tissueBuilt?.problems?.some(p => p.column === 'age_unit')} ageUnits={ageUnits} ageUnit={tissueAgeUnit} setAgeUnit={setTissueAgeUnit}
            problems={tissueBuilt && !tissueBuilt.fatal ? [...tissueBuilt.problems, ...(tissuePlan?.problems || [])] : []} warnings={tissueBuilt?.warnings}
          />

          <Form.Item
            label={<span style={LABEL_STYLE}>How many tissue samples do you have per subject?</span>}
            style={{ marginBottom: 12 }}
          >
            <Radio.Group value={tissueMode} onChange={(e) => setTissueMode(e.target.value)}>
              <Radio.Button value="flat">One tissue sample per subject</Radio.Button>
              <Radio.Button value="collections">More than one tissue sample per subject</Radio.Button>
            </Radio.Group>
          </Form.Item>

          {showLinkWarning && missingSubjectLinkCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingSubjectLinkCount} tissue sample${missingSubjectLinkCount === 1 ? '' : 's'} or collection${missingSubjectLinkCount === 1 ? '' : 's'} missing a linked subject`}
              description='Every tissue sample must be linked to the subject it was extracted from (and, if that subject has multiple time points, which one) — look for the fields outlined in red below.'
            />
          )}

          {showTypeWarning && missingTypeCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingTypeCount} tissue sample${missingTypeCount === 1 ? '' : 's'} missing a type`}
              description="Every tissue sample needs a type — look for the fields outlined in red below."
            />
          )}

          {showOriginWarning && missingOriginCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingOriginCount} tissue sample${missingOriginCount === 1 ? '' : 's'} missing an origin`}
              description="Every tissue sample needs an origin — look for the fields outlined in red below."
            />
          )}

          {showTissueAttributeWarning && missingTissueAttributeCount > 0 && (
            <Alert
              type="warning" showIcon style={{ marginBottom: 16 }}
              message={`${missingTissueAttributeCount} tissue sample state${missingTissueAttributeCount === 1 ? '' : 's'} missing an attribute`}
              description="Every tissue sample's time point needs at least one attribute — look for the fields outlined in red below."
            />
          )}

          <Form form={form} layout="vertical" onValuesChange={() => {}}>

            {/* Hidden — not a real field the user fills in. Its only job is
                to hook the "missing linked subject" check into the wizard's
                existing form.validateFields() call (used by the shared
                Next/submit button), since none of the other fields in this
                component are name-bound to that form. Whenever validation
                actually runs, this flips the banner on if something's
                still missing, and off again once it's fixed. */}
            <Form.Item
              name={['subjectMetadata', '_tissueLinkCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingSubjectLinkCount > 0) {
                    setShowLinkWarning(true)
                    return Promise.reject(new Error(
                      `${missingSubjectLinkCount} tissue sample(s)/collection(s) are missing a linked subject or time point.`
                    ))
                  }
                  setShowLinkWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {/* Hidden — same mechanism, for "every tissue sample needs a type". */}
            <Form.Item
              name={['subjectMetadata', '_tissueTypeCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingTypeCount > 0) {
                    setShowTypeWarning(true)
                    return Promise.reject(new Error(
                      `${missingTypeCount} tissue sample(s) are missing a type.`
                    ))
                  }
                  setShowTypeWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {/* Hidden — same mechanism, for "every tissue sample needs an origin". */}
            <Form.Item
              name={['subjectMetadata', '_tissueOriginCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingOriginCount > 0) {
                    setShowOriginWarning(true)
                    return Promise.reject(new Error(
                      `${missingOriginCount} tissue sample(s) are missing an origin.`
                    ))
                  }
                  setShowOriginWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {/* Hidden — same mechanism, for "every tissue sample state needs an attribute". */}
            <Form.Item
              name={['subjectMetadata', '_tissueAttributeCheck']}
              style={{ display: 'none' }}
              rules={[{
                validator: () => {
                  if (missingTissueAttributeCount > 0) {
                    setShowTissueAttributeWarning(true)
                    return Promise.reject(new Error(
                      `${missingTissueAttributeCount} tissue sample state(s) are missing an attribute.`
                    ))
                  }
                  setShowTissueAttributeWarning(false)
                  return Promise.resolve()
                },
              }]}
            >
              <Input type="hidden" />
            </Form.Item>

            {tissueMode === 'flat' && (
              <>
                {tissueSamples.map((field, index) => (
                  <TissueSampleRow key={field.id} field={field} index={index}
                    onRemove={(i) => confirmRemoval(tissueSamples[i], removalWarning('tissue sample'), () => removeTissueSample(i))}
                    onDuplicate={duplicateTissueSample}
                    onChange={handleTissueSampleChange}
                    onStateChange={handleTissueSampleStateChange}
                    onAddState={addTissueSampleState}
                    onRemoveState={(i, si) => confirmRemoval(tissueSamples[i]?.states?.[si], removalWarning('time point', 'tissue sample'), () => removeTissueSampleState(i, si))}
                    onDuplicateState={duplicateTissueSampleState}
                    {...tissueRowProps}
                  />
                ))}
                <div style={{ textAlign: 'center', margin: '16px 0' }}>
                  <Button type="dashed" onClick={addTissueSample} style={{ width: '30%' }}>
                    Add tissue sample
                  </Button>
                </div>
              </>
            )}

            {tissueMode === 'collections' && (
              <>
                {tissueCollections.map((collection, ci) => (
                  <div key={collection.id} style={{ border: '1px solid #d9d9d9', borderRadius: 8, padding: '14px 18px', marginBottom: 20, background: '#fafafa' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                      <Input size="small" value={collection.collectionID}
                        onChange={(e) => renameCollection(ci, e.target.value)}
                        style={{ fontWeight: 600, width: 220 }}
                        placeholder={`Collection ${ci + 1} id`}
                      />
                      <Button size="small" type="default" style={{ color: 'var(--button-color-primary)', borderColor: 'var(--button-color-primary)' }} onClick={() => duplicateCollection(ci)}>
                        Duplicate collection
                      </Button>
                      <Button size="small" type="text" danger
                        onClick={() => confirmRemoval(tissueCollections[ci], removalWarning('collection'), () => removeCollection(ci))}
                      >
                        Remove collection
                      </Button>
                    </div>

                    {/* ── collection remarks ── */}
                    <Form.Item label={<span style={LABEL_STYLE}>Collection remarks</span>} style={{ marginBottom: 12 }}>
                      <Input size="small"
                        value={collection.additionalRemarks || ''}
                        onChange={(e) => updateCollRemarks(ci, e.target.value)}
                        placeholder="Additional remarks about this collection..."
                      />
                    </Form.Item>

                    {/* ── extracted from subject (whole collection) — required ── */}
                    {allSubjectsForCollectionLinking.length > 0 && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: 12 }}>
                        <Form.Item
                          label={<span style={LABEL_STYLE}>Extracted from subject <span style={{ color: '#ff4d4f' }}>*</span></span>}
                          style={{ flex: '0 0 320px', marginBottom: 0 }}
                          validateStatus={collection.linkedSubjectId || blankCollection(collection) ? '' : 'error'}
                          help={collection.linkedSubjectId || blankCollection(collection) ? '' : 'Required'}
                        >
                          <Select {...sel()} size="small"
                            status={collection.linkedSubjectId || blankCollection(collection) ? '' : 'error'}
                            value={collection.linkedSubjectId || undefined}
                            onChange={(v) => updateCollLinkedSubject(ci, v ?? null)}
                            placeholder="link this whole collection to a subject..."
                          >
                            {allSubjectsForCollectionLinking.map(s => (
                              <Option key={s.id} value={s.id}>{s.label}</Option>
                            ))}
                          </Select>
                        </Form.Item>

                        {(() => {
                          const linkedSubj = [...subjectsData, ...groups.flatMap(g => g.subjects)]
                            .find(s => s.id === collection.linkedSubjectId)
                          const states = linkedSubj?.states || []
                          if (states.length <= 1) return null
                          return (
                            <Form.Item
                              label={<span style={LABEL_STYLE}>Time point <span style={{ color: '#ff4d4f' }}>*</span></span>}
                              style={{ flex: '0 0 170px', marginBottom: 0 }}
                              validateStatus={collection.linkedSubjectStateId ? '' : 'error'}
                              help={collection.linkedSubjectStateId ? '' : 'Required'}
                            >
                              <Select {...sel()} size="small"
                                status={collection.linkedSubjectStateId ? '' : 'error'}
                                value={collection.linkedSubjectStateId || undefined}
                                onChange={(v) => updateCollLinkedSubjectState(ci, v ?? null)}
                                placeholder="which time point?"
                              >
                                {states.map((st, i) => (
                                  <Option key={st.id} value={st.id}>{`Time point ${i + 1}`}</Option>
                                ))}
                              </Select>
                            </Form.Item>
                          )
                        })()}
                      </div>
                    )}

                    {/* ── inherited from subject — Species, Strain, Sex,
                         Pathology, Age. Unchangeable: these are inherited
                         from the linked subject (and its specific time
                         point), shown ONCE here rather than repeated per
                         sample or per collection time point below. ──────── */}
                    {(() => {
                      const linkedSubj = [...subjectsData, ...groups.flatMap(g => g.subjects)]
                        .find(s => s.id === collection.linkedSubjectId)
                      if (!linkedSubj) return null
                      const subjStates  = linkedSubj.states || []
                      const linkedState = subjStates.find(st => st.id === collection.linkedSubjectStateId) || subjStates[0]

                      const speciesName = species.find(o => o.identifier === linkedSubj.species)?.name
                      const strainName  = strainData.find(o => o.identifier === linkedSubj.strain)?.name
                      const sexName     = biosex.find(o => o.identifier === linkedSubj.bioSex)?.name
                      const pathologyNames = [
                        ...(linkedState?.disease || []).map(id => diseaseData.find(o => o.identifier === id)?.name),
                        ...(linkedState?.diseaseModel || []).map(id => diseaseModelData.find(o => o.identifier === id)?.name),
                      ].filter(Boolean)

                      return (
                        <div style={{
                          border: '1px solid #d9d9d9', borderRadius: 6, padding: '10px 12px',
                          marginBottom: 12, background: '#fafafa',
                        }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 6 }}>
                            Inherited from subject — same for every sample and time point in this collection
                          </div>
                          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', fontSize: 13 }}>
                            <span><b>Species:</b> {speciesName || '—'}</span>
                            <span><b>Strain:</b> {strainName || '—'}</span>
                            <span><b>Sex:</b> {sexName || '—'}</span>
                            <span><b>Pathology:</b> {pathologyNames.length ? pathologyNames.join(', ') : '—'}</span>
                          </div>
                        </div>
                      )
                    })()}

                    {/* ── collection-level state (TissueSampleCollectionState) ── */}
                    <div style={{
                      border: '1px solid #d9d9d9', borderRadius: 6, padding: '10px 12px',
                      marginBottom: 14, background: '#fff',
                    }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 8 }}>
                        Common characteristics for samples in this collection
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                        <Form.Item label={<span style={LABEL_STYLE}>Attribute</span>} style={{ flex: '0 0 220px', marginBottom: 0 }}>
                          <Select {...sel()} size="small" mode="multiple"
                            value={collection.collectionState?.attribute || []}
                            onChange={(v) => updateCollectionState(ci, { attribute: v })}
                            placeholder="attribute..."
                          >
                            {tissueSampleAttributeData.map(o => <Option key={o.identifier} value={o.identifier} title={o.definition}>{o.name}</Option>)}
                          </Select>
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Age range (min)</span>} style={{ flex: '0 0 195px', marginBottom: 0 }}>
                          <ValueUnitField
                            value={collection.collectionState?.ageMin || ''}
                            unit={collection.collectionState?.ageMinUnit || ''}
                            onValueChange={(e) => updateCollectionState(ci, { ageMin: e.target.value })}
                            onUnitChange={(v) => updateCollectionState(ci, { ageMinUnit: v ?? '' })}
                            units={ageUnits}
                            valuePlaceholder="min age"
                          />
                        </Form.Item>
                        <Form.Item label={<span style={LABEL_STYLE}>Age range (max)</span>} style={{ flex: '0 0 195px', marginBottom: 0 }}>
                          <ValueUnitField
                            value={collection.collectionState?.ageMax || ''}
                            unit={collection.collectionState?.ageMaxUnit || ''}
                            onValueChange={(e) => updateCollectionState(ci, { ageMax: e.target.value })}
                            onUnitChange={(v) => updateCollectionState(ci, { ageMaxUnit: v ?? '' })}
                            units={ageUnits}
                            valuePlaceholder="max age"
                          />
                        </Form.Item>
                      </div>
                      <div style={{ fontSize: 11, color: '#999', marginTop: 6 }}>
                        Age range fills in automatically from every time point of every sample below.
                        Attribute can be set here and applies to every sample's first time point.
                      </div>
                    </div>

                    {collection.samples.map((field, si) => (
                      <TissueSampleRow key={field.id} field={field} index={si}
                        onRemove={(i)            => confirmRemoval(tissueCollections[ci]?.samples?.[i], removalWarning('tissue sample'), () => removeSampleFromCollection(ci, i))}
                        onDuplicate={(i)         => duplicateSampleInCollection(ci, i)}
                        onChange={(i, fOrP, val) => handleCollectionSampleChange(ci, i, fOrP, val)}
                        onStateChange={(i, si2, fOrP, val) => handleCollectionSampleStateChange(ci, i, si2, fOrP, val)}
                        onAddState={(i)          => addCollectionSampleState(ci, i)}
                        onRemoveState={(i, si2)  => confirmRemoval(tissueCollections[ci]?.samples?.[i]?.states?.[si2], removalWarning('time point', 'tissue sample'), () => removeCollectionSampleState(ci, i, si2))}
                        onDuplicateState={(i, si2) => duplicateCollectionSampleState(ci, i, si2)}
                        hideSubjectLink
                        {...tissueRowProps}
                      />
                    ))}
                    <div style={{ textAlign: 'center', marginTop: 8 }}>
                      <Button type="dashed" size="small"
                        onClick={() => addSampleToCollection(ci)} style={{ width: '40%' }}
                      >
                        + Add sample to collection {ci + 1}
                      </Button>
                    </div>
                  </div>
                ))}
                <div style={{ textAlign: 'center', margin: '16px 0' }}>
                  <Button type="dashed" onClick={addCollection} style={{ width: '30%' }}>
                    + Add new collection
                  </Button>
                </div>
              </>
            )}
          </Form>
        </TabPane>
      </Tabs>
    </div>
  )
}
