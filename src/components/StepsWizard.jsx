import { useState, useEffect, useRef } from 'react'
import { useAuthContext } from './context/NewContextProvider.jsx'
import ConfigProvider from './ConfigProvider.jsx'
import { Form as AntForm, Button, Modal, Upload, Alert, Typography, Switch, Popover, Select, Popconfirm, message } from 'antd'
import { FileTextOutlined, LoadingOutlined, CheckCircleFilled, InfoCircleOutlined, WarningFilled } from '@ant-design/icons'
import ProgressBar from './ProgressBar.jsx'
import { DatasetStep, ContributorsStep } from './MergedSteps.jsx'
import { authorProblems } from './authorModel'
import { missingRequired, STEP } from './requiredFields'
import Subjects from './Subjects.jsx'
import Funding from './Funding.jsx'
import Experiments from './Experiments.jsx'
import PopoverSave from './FinalChoice.jsx'
import DataDescriptor from './DataDescriptor.jsx'
import dayjs from 'dayjs'
import useLoginKeepalive from './useLoginKeepalive.js'
import { restoreWizardUrl } from './wizardUrl.js'
import useCollabDraft, { INTERVAL_OPTIONS, intervalLabel } from './useCollabDraft.js'
import { normalizeImportedJson } from './importNormalize.js'
import { mergeKgIntoForm } from './kgMerge.js'
import { generateDescriptorPdf } from './descriptorPdf.js'
import { removedKgEntries, applyDeleted } from './kgIdentity.js'
import { withoutBlankSpecimens } from './requiredFields.js'
import { applyWrittenIdentities } from './kgIdentity.js'
import { renderDataDescriptor, downloadBlob } from './renderDescriptor'
import { getFigures, useFigures, setFigures } from './figuresStore'

const { Text } = Typography

// ── feature flag: Data Descriptor step ──────────────────────────────────────
// Controlled via VITE_ENABLE_DATA_DESCRIPTOR in .env (set to the literal
// string "false" to disable). Defaults to enabled when unset, so dev/local
// setups don't need to configure anything — only environments that
// deliberately want it hidden (e.g. production, while the feature is still
// being finished on main) need to set it explicitly. This replaces the
// previous approach of commenting the step in/out by hand before syncing
// main into production — that required editing two files in lockstep every
// time and was easy to get subtly wrong or forget to revert.
const DATA_DESCRIPTOR_ENABLED = import.meta.env.VITE_ENABLE_DATA_DESCRIPTOR !== 'false'

const readJsonFile = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      try { resolve(JSON.parse(e.target.result)) }
      catch { reject(new Error('File is not valid JSON.')) }
    }
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.readAsText(file)
  })

const deepMerge = (base, incoming) => incoming
const DATASET_VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const StepsWizard = ({ externalFormData, onFormDataChange }) => {
  const loginLost = useLoginKeepalive()
  const skjemaInfo = useAuthContext()

  const normalizeOptionsData = (val) => {
    if (Array.isArray(val)) return val
    if (!val) return []
    return [val]
  }

  const normalizeDatesForForm = (data) => {
    if (!data) return data
    const d1 = data.dataset1
    if (!d1) return data
    return {
      ...data,
      dataset1: {
        ...d1,
        copyrightYear: d1.copyrightYear
          ? (() => { const d = dayjs(d1.copyrightYear); return d.isValid() ? d : null })()
          : null,
        embargoDate: d1.embargoDate
          ? (() => { const d = dayjs(d1.embargoDate); return d.isValid() ? d : null })()
          : null,
      }
    }
  }

  const initialValues = {
    datasetVersionId: skjemaInfo?.datasetVersionId || '',
    contactperson: {
      firstName: skjemaInfo?.nettskjemaInfo?.contactFirstName || '',
      familyName: skjemaInfo?.nettskjemaInfo?.contactSurname  || '',
      email:      skjemaInfo?.nettskjemaInfo?.contactEmail    || '',
    },
    custodian: {
      firstName:   skjemaInfo?.nettskjemaInfo?.custodionaFirstName  || '',
      familyName:  skjemaInfo?.nettskjemaInfo?.custodianSurname     || '',
      email:       skjemaInfo?.nettskjemaInfo?.custodianEmail       || '',
      orcid:       skjemaInfo?.nettskjemaInfo?.custodianORCID       || '',
      institution: skjemaInfo?.nettskjemaInfo?.custodianInstitution || '',
    },
    groupLeader: {
      name:  skjemaInfo?.nettskjemaInfo?.GroupLeaderName  || '',
      orcid: skjemaInfo?.nettskjemaInfo?.GroupLeaderOrcid || '',
    },
    dataset1: {
      dataTitle:         skjemaInfo?.nettskjemaInfo?.dataTitle         || '',
      briefSummary:      skjemaInfo?.nettskjemaInfo?.briefSummary      || '',
      embargo:           skjemaInfo?.nettskjemaInfo?.embargo           || false,
      optionsData:       normalizeOptionsData(skjemaInfo?.nettskjemaInfo?.optionsData),
      dataStandart:      normalizeOptionsData(skjemaInfo?.nettskjemaInfo?.dataStandart),
      otherDataStandart: skjemaInfo?.nettskjemaInfo?.otherDataStandart || '',
      embargoReview:     skjemaInfo?.nettskjemaInfo?.embargoReview     || false,
      submitJournalName: skjemaInfo?.nettskjemaInfo?.submitJournalName || '',
    },
    dataset2: {
      Data2UrlDoiRepo: skjemaInfo?.nettskjemaInfo?.Data2UrlDoiRepo || '',
      Data2DoiJournal: skjemaInfo?.nettskjemaInfo?.Data2DoiJournal || '',
    },
  }

  const formDataRef                                     = useRef({})
  const [formData, setFormData]                         = useState({})
  const [form]                                          = AntForm.useForm()
  const [currentStepIndex, setCurrentStepIndex]         = useState(0)
  const [isModalVisible, setIsModalVisible]             = useState(false)
  const [authorIssues, setAuthorIssues]                  = useState([])    // what is missing in the Contributors step
  const [showAuthorIssues, setShowAuthorIssues]           = useState(false)
  const [importModalVisible, setImportModalVisible]     = useState(false)
  const [importPreview, setImportPreview]               = useState(null)
  const [importError, setImportError]                   = useState('')
  const [applyingImport, setApplyingImport]             = useState(false)
  const [importFileName, setImportFileName]             = useState('')
  // Unsaved-changes tracking: the form lives only in memory, so the user must download a draft to keep it.
  const [lastSavedAt, setLastSavedAt]                   = useState(null)
  const [dirty, setDirty]                               = useState(false)
  const lastUserInputRef                                = useRef(0)   // time of the last real edit by the user
  const figureItems                                     = useFigures()
  const figuresSeen                                     = useRef(false)
  const figuresToApply                                  = useRef(null) // pictures/tables loaded from the Collab drive, applied together with the draft
  const [datasetChosen, setDatasetChosen]               = useState(false) // ticket with several datasets: the person has chosen one
  const [editTick, setEditTick]                         = useState(0) // counts real edits (triggers the Collab autosave)

  useEffect(() => {
    // Only a real edit by the user marks the form as changed. Values that the wizard fills in by itself
    // (prefills when a step opens, importing a draft, navigation) arrive without a recent edit and are ignored.
    const mark = () => { lastUserInputRef.current = Date.now() }
    const markClick = (e) => {
      const t = e.target
      if (!t?.closest) return
      if (t.closest('.ant-select-item, .ant-checkbox-wrapper, .ant-radio-wrapper, .ant-picker-cell, .ant-switch')) { mark(); return }
      const btn = t.closest('button')
      // add/remove/use-draft buttons inside a step change data; navigation, import and download buttons do not
      if (btn && btn.closest('form') && !btn.closest('.next-back-button')) mark()
    }
    window.addEventListener('keydown', mark, true)
    window.addEventListener('input', mark, true)
    window.addEventListener('click', markClick, true)
    return () => {
      window.removeEventListener('keydown', mark, true)
      window.removeEventListener('input', mark, true)
      window.removeEventListener('click', markClick, true)
    }
  }, [])

  useEffect(() => {
    const warn = (e) => {
      if (!dirty) return
      e.preventDefault(); e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    if (externalFormData && Object.keys(externalFormData).length > 0) {
      formDataRef.current = externalFormData
      setFormData(externalFormData)
      form.setFieldsValue(normalizeDatesForForm(externalFormData))
    }
  }, [externalFormData])

  useEffect(() => {
    formDataRef.current = initialValues
    setFormData(initialValues)
    onFormDataChange?.(initialValues)
  }, [skjemaInfo])

  const handleInputChange = (data) => {
    if (Date.now() - lastUserInputRef.current < 2500) { setDirty(true); setEditTick((n) => n + 1) }
    setFormData((prev) => {
      const next = { ...prev, ...data }
      formDataRef.current = next
      onFormDataChange?.(next)
      return next
    })
  }

  // ── JSON import ───────────────────────────────────────────────────────────

  const handleJsonUpload = async (file) => {
    setImportError('')
    setImportPreview(null)
    setImportFileName(file.name)
    try {
      const parsed = await readJsonFile(file)
      const knownKeys = ['datasetVersionId', 'contactperson', 'custodian',
                         'dataset1', 'dataset2', 'funding', 'contribution',
                         'experiments', 'subjectMetadata']
      if (!knownKeys.some(k => k in parsed)) {
        setImportError('This does not look like a Metadata Wizard JSON file.')
        setImportModalVisible(true)
        return false
      }
      setImportPreview(parsed)
      setImportModalVisible(true)
    } catch (err) {
      setImportError(err.message)
      setImportModalVisible(true)
    }
    return false
  }

  // The reference data (data types) from the server; null while it is not available yet. Right after a deployment the
  // server may still be loading it: wait (bounded) instead of silently importing without the data-type mapping.
  const loadDataTypes = async () => {
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 60000)
      const res = await fetch('api/kginfo/datatypes', { signal: ctrl.signal })
      clearTimeout(timer)
      if (res.ok) return (await res.json()).dataTypes || []
    } catch (e) {
      console.warn('Could not load KG data types for import:', e.message)
    }
    return null
  }

  // Puts a parsed draft into the form (everything the draft has replaces the form's value). Returns false when the
  // reference data from the server is not available yet.
  const applyParsed = async (parsed) => {
    // The exported JSON holds KG URLs for "type of data" and free-form values for
    // the data standards; map them back to what the form widgets understand.
    const dataTypes = await loadDataTypes()
    if (dataTypes === null) {
      setImportError('The reference data from the server is not available yet (the wizard may have just been updated). Please wait a moment and click "Apply to form" again.')
      return false
    }
    const normalized = normalizeImportedJson(parsed, dataTypes)
    let merged = deepMerge(formDataRef.current, normalized)
    // Which dataset this form belongs to. A ticket can cover several datasets (one Collab each): a draft of any of
    // them is accepted. A draft of a dataset that is not named in the ticket never moves the submission and the
    // Collab copy to another dataset. Without a ticket the draft's own ID is used.
    const ticketId = String(skjemaInfo?.datasetVersionId || '').trim()
    const draftId = String(normalized?.datasetVersionId || '').trim()
    const candidates = skjemaInfo?.datasetCandidates || []
    const sameId = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase()
    if (ticketId) {
      const known = (id) => !!id && (sameId(id, ticketId) || candidates.some(c => sameId(c.id, id)))
      const currentId = String(formDataRef.current?.datasetVersionId || '').trim()
      if (draftId && known(draftId)) {
        merged = { ...merged, datasetVersionId: draftId }
        if (candidates.length > 1) setDatasetChosen(true)
        if (!sameId(draftId, currentId)) {
          const title = candidates.find(c => sameId(c.id, draftId))?.title
          message.info(`The draft belongs to ${title ? `"${title}"` : 'another dataset of this ticket'}; the form now describes this dataset.`, 8)
        }
      } else {
        if (draftId) {
          message.warning('This draft was made for a dataset that is not named in your ticket. It was loaded into the dataset you are working on; the file structure and the format table are read again from its bucket.', 10)
        }
        merged = { ...merged, datasetVersionId: known(currentId) ? currentId : ticketId }
      }
    } else if (draftId && DATASET_VERSION_ID.test(draftId)) {
      // No ticket: the dataset ID of the draft decides the Collab drive that the automatic saving writes to.
      merged = { ...merged, datasetVersionId: draftId }
      message.info(`The draft belongs to the dataset ${draftId}. Automatic saving now goes to the Collab drive of this dataset.`, 8)
    } else if (draftId && !DATASET_VERSION_ID.test(draftId)) {
      message.warning(`The dataset version ID in this draft ("${draftId}") is not a valid ID (it must look like 12345678-1234-1234-1234-123456789abc), so the bucket cannot be read.`, 10)
    }
    formDataRef.current = merged
    setFormData(merged)
    form.setFieldsValue(normalizeDatesForForm(merged))
    onFormDataChange?.(merged)
    if (figuresToApply.current) { setFigures(figuresToApply.current); figuresToApply.current = null }
    collab.resolve()
    return true
  }

  const applyImportedJson = async () => {
    if (!importPreview || applyingImport) return
    setApplyingImport(true)
    try {
      if (!(await applyParsed(importPreview))) return
      setImportModalVisible(false)
      setImportPreview(null)
      setImportFileName('')
      setImportError('')
    } finally {
      setApplyingImport(false)
    }
  }

  const handleImportCancel = () => {
    figuresToApply.current = null
    setImportModalVisible(false)
    setImportPreview(null)
    setImportError('')
    setImportFileName('')
  }

  const buildImportSummary = (parsed) => {
    if (!parsed) return []
    const lines = []
    const n = (x) => (Array.isArray(x) ? x.length : 0)
    const name = (p) => `${p?.firstName || ''} ${p?.familyName || ''}`.trim()
    if (parsed.datasetVersionId)                      lines.push(`Dataset version ID: ${parsed.datasetVersionId}`)
    if (name(parsed.contactperson))                   lines.push(`Contact person: ${name(parsed.contactperson)}`)
    if (name(parsed.custodian))                       lines.push(`Data custodian: ${name(parsed.custodian)}${n(parsed.contribution?.authors) || parsed.contribution?.custodianPosition ? ' (also listed as an author)' : ''}`)
    if (parsed.dataset1?.dataTitle)                   lines.push(`Dataset title: ${parsed.dataset1.dataTitle}`)
    if (parsed.dataset1?.briefSummary)                lines.push(`Summary: ${parsed.dataset1.briefSummary.slice(0, 80)}${parsed.dataset1.briefSummary.length > 80 ? '…' : ''}`)
    const d1 = parsed.dataset1 || {}
    if (d1.license)                                   lines.push('Licence: set')
    if (d1.copyright === 'Yes' || d1.copyright === true) {
      const holder = d1.copyrightHolder === 'Organization' ? d1.copyrightOrganization : `${d1.copyrightFirstName || ''} ${d1.copyrightLastName || ''}`.trim()
      const year = d1.copyrightYear ? new Date(d1.copyrightYear).getUTCFullYear() : ''
      if (holder || year) lines.push(`Copyright: ${[holder, year].filter(Boolean).join(', ')}`)
    }
    if (n(parsed.funding?.funders))                   lines.push(`Funders: ${parsed.funding.funders.length}`)
    const nAuth = n(parsed.contribution?.authors)
    if (nAuth || name(parsed.custodian))              lines.push(`Authors: ${nAuth}${name(parsed.custodian) ? ' + the data custodian' : ''}`)
    if (n(parsed.contribution?.contributor?.othercontr)) lines.push(`Other contributors: ${parsed.contribution.contributor.othercontr.length}`)
    if (n(parsed.experiments?.experimentalApproach))  lines.push(`Experimental approaches: ${parsed.experiments.experimentalApproach.length}`)
    if (n(parsed.experiments?.techniques))            lines.push(`Techniques: ${parsed.experiments.techniques.length}`)
    if (n(parsed.experiments?.studyTargets))          lines.push(`Study targets: ${parsed.experiments.studyTargets.length}`)
    const subjects    = n(parsed.subjectMetadata?.subjects)
    const groups      = n(parsed.subjectMetadata?.subjectGroups)
    const tissues     = n(parsed.subjectMetadata?.tissueSamples)
    const collections = n(parsed.subjectMetadata?.tissueCollections)
    if (subjects)    lines.push(`Subjects: ${subjects}`)
    if (groups)      lines.push(`Subject groups: ${groups}`)
    if (tissues)     lines.push(`Tissue samples: ${tissues}`)
    if (collections) lines.push(`Tissue collections: ${collections}`)
    return lines
  }

  // ── step definitions ──────────────────────────────────────────────────────
  //
  //  Index  Component         Visible when
  //  ─────  ────────────────  ──────────────────────────────
  //    0    DatasetStep       always (welcome, dataset questions, additional information)
  //    1    Funding           always
  //    2    ContributorsStep  always (contact person, data custodian, authors, other contributors)
  //    3    Experiments       always
  //    4    Subjects          only when subjectschoice === 'Yes'
  //    5    DataDescriptor    always (last step) — only when
  //                           VITE_ENABLE_DATA_DESCRIPTOR !== 'false'

  const steps = [
    { id: 0, component: DatasetStep      },   // welcome, dataset questions, additional information
    { id: 1, component: Funding          },
    { id: 2, component: ContributorsStep },   // contact person, data custodian, authors, other contributors
    { id: 3, component: Experiments      },
    { id: 4, component: Subjects         },  // may be skipped
    ...(DATA_DESCRIPTOR_ENABLED
      ? [{ id: 5, component: DataDescriptor }]  // always last, when enabled
      : []),
  ]

  const SUBJECTS_INDEX = 4
  // Last real step index, derived from the actual steps array rather than
  // hardcoded — automatically tracks whichever step is really last:
  // DataDescriptor (7) when the flag is on, Subjects (6) when it's off.
  const lastStepIndex = steps.length - 1

  const subjectStepEnabled = formData?.experiments?.subjectschoice === 'Yes'
  const subjectStepVisible = formData?.experiments?.subjectschoice !== 'No'

  // When DataDescriptor is enabled, it's always the last step regardless of
  // Subjects, so no falling back further. When disabled, the last step is
  // Subjects if enabled, or Experiments (5) otherwise — same behavior as
  // before DataDescriptor existed.
  const lastLogicalStepIndex = DATA_DESCRIPTOR_ENABLED
    ? lastStepIndex
    : (subjectStepEnabled ? SUBJECTS_INDEX : SUBJECTS_INDEX - 1)

  // If subjects get disabled while the user is on (or past) the Subjects
  // step, jump to wherever the real last step now is.
  useEffect(() => {
    if (!subjectStepEnabled && currentStepIndex > lastLogicalStepIndex) {
      setCurrentStepIndex(lastLogicalStepIndex)
    }
  }, [subjectStepEnabled, currentStepIndex, lastLogicalStepIndex])

  // ── navigation ────────────────────────────────────────────────────────────

  const nextStep = () => {
    // All steps, including DataDescriptor, now share the same form instance,
    // so validateFields() here covers whichever step is currently mounted.
    const advance = () => {
      completeCurrentStep()
      setCurrentStepIndex((prev) => {
        if (prev >= lastLogicalStepIndex) return prev
        // skip Subjects if not enabled
        const next = prev + 1
        if (next === SUBJECTS_INDEX && !subjectStepEnabled) return next + 1
        return next
      })
    }

    form.validateFields()
      .then(() => {
        // Contributors: every author needs an email and an affiliation
        if (steps[currentStepIndex].component === ContributorsStep) {
          const issues = authorProblems(formDataRef.current || formData)
          setAuthorIssues(issues)
          setShowAuthorIssues(issues.length > 0)
          if (issues.length) return
        }
        advance()
      })
      .catch(() => setIsModalVisible(true))
  }

  const prevStep = () => {
    if (currentStepIndex <= 0) return
    setCurrentStepIndex((prev) => {
      const next = prev - 1
      // skip Subjects when going back if not enabled
      if (next === SUBJECTS_INDEX && !subjectStepEnabled) return next - 1
      return next
    })
  }

  // ── ProgressBar click navigation — also skip Subjects if disabled ─────────
  const goToWizardStep = (clickedVisualIndex) => {
    // The ProgressBar hides Subjects when not visible, so visual indices
    // may not match logical indices. Rebuild the mapping here.
    let logicalIndex = clickedVisualIndex
    if (!subjectStepVisible && clickedVisualIndex >= SUBJECTS_INDEX) {
      // every visual step at or after where Subjects would be is shifted by 1
      logicalIndex = clickedVisualIndex + 1
    }
    setCurrentStepIndex(logicalIndex)
  }

  const handleCancel = () => setIsModalVisible(false)
  const handleOk     = () => setIsModalVisible(false)

  const CurrentStep = steps[currentStepIndex].component

  const [statuses, setStatuses] = useState(() => Array(steps.length).fill(false))

  const completeCurrentStep = () => {
    setStatuses((prev) => {
      const next = [...prev]
      next[currentStepIndex] = true
      return next
    })
  }

  // ── KG / drive helpers (unchanged) ───────────────────────────────────────

  const mapDataset1OptionsToIds = async (formData) => {
    try {
      const res   = await fetch('api/kginfo/datatypes')
      if (!res.ok) throw new Error(`${res.status}`)
      const json  = await res.json()
      const types = json.dataTypes || []
      const labelToId = new Map(types.map((t) => [t.name.toLowerCase(), t.identifier]))
      const labels    = formData.dataset1?.optionsData || []
      const mapped    = labels.map((val) =>
        typeof val !== 'string' ? val : labelToId.get(val.toLowerCase()) || val
      )
      return { ...formData, dataset1: { ...(formData.dataset1 || {}), optionsData: mapped } }
    } catch (e) {
      console.error('Error mapping dataset1.optionsData to KG ids:', e)
      return formData
    }
  }

  // Builds the Word data descriptor from the current form data (same generator as the
  // download button in the Data Descriptor step) and returns it as { blob, filename }.
  const buildDocx = async () => {
    const fd = formDataRef.current || {}
    const dd = fd.dataDescriptor || {}
    const missing = ['summary', 'methods', 'usageNotes'].filter(f => !(dd[f] || '').toString().trim())
    if (missing.length || !(dd.authors || []).length) {
      const err = new Error('The data descriptor is not complete yet (it needs a summary, methods, usage notes and authors).')
      err.incomplete = true
      throw err
    }
    return renderDataDescriptor({
      dd: { ...dd, title: fd.dataset1?.dataTitle || dd.title },
      figures: getFigures(),
      fullData: fd,
    })
  }

  const blobToBase64 = async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(bin)
  }

  // Sent with Submit: the Word data descriptor and a PDF of it go to the top folder of the Collab drive and to the
  // ticket. Returns { status: 'sent' | 'skipped' | 'error', drive, ticket, reason }; it never throws.
  const sendDescriptor = async (ticketId) => {
    let docx
    try { docx = await buildDocx() } catch (e) { return { status: e.incomplete ? 'skipped' : 'error', reason: e.message } }
    const fd = formDataRef.current || {}
    let pdfBase64 = null, pdfNote = ''
    try {
      const dd = fd.dataDescriptor || {}
      pdfBase64 = await blobToBase64(generateDescriptorPdf({ dd: { ...dd, title: fd.dataset1?.dataTitle || dd.title }, figures: getFigures(), fullData: fd }))
    } catch (e) { console.warn('PDF of the data descriptor failed:', e); pdfNote = 'The PDF could not be made, only the Word file was sent.' }
    const docxBase64 = await blobToBase64(docx.blob)
    const dsv = String(fd.datasetVersionId || skjemaInfo?.datasetVersionId || '').toLowerCase()
    const problems = []
    let drive = false, ticket = false
    if (collab.available && DATASET_VERSION_ID.test(dsv)) {
      try {
        const r = await fetch('/api/drive/descriptor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ datasetVersionId: dsv, docxBase64, pdfBase64 }) })
        const body = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(body.error || `The server answered ${r.status}.`)
        drive = true
      } catch (e) { problems.push(`Not saved in the Collab drive: ${e.message}`) }
    } else problems.push('There is no Collab drive for this dataset, so the files were not saved there.')
    if (ticketId) {
      try {
        const r = await fetch('/api/zammad/save-docx', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticketId, docxBase64, pdfBase64, datasetTitle: fd.dataset1?.dataTitle || 'dataset' }) })
        const body = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(body.error || `The server answered ${r.status}.`)
        ticket = true
      } catch (e) { problems.push(`Not attached to the ticket: ${e.message}`) }
    }       // no ticket (the page was opened with a dataset link only): nothing to attach to, and not a problem
    if (pdfNote) problems.push(pdfNote)
    return { status: drive || ticket ? 'sent' : 'error', drive, ticket, reason: problems.join(' ') }
  }

  const downloadDocx = async () => {
    const { blob, filename } = await buildDocx()
    downloadBlob(blob, filename)
  }

  const getTicketId = async () => {
    const ticketNumber = skjemaInfo?.ticketNumber || ''
    if (!ticketNumber) return { json: async () => ({ ticketId: null }) }
    return fetch(`/api/zammad/zammadinfo?TicketNumber=${ticketNumber}`)
  }

  const saveJsonToZammad = async (ticketId) => {
    try {
      const payload  = await mapDataset1OptionsToIds(formDataRef.current)
      const response = await fetch('/api/zammad/save-json', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketId,
          formData: payload,
          datasetTitle: formDataRef.current?.dataset1?.dataTitle || 'dataset'
        })
      })
      return response
    } catch (err) {
      console.error('Error saving to Zammad:', err)
      throw err
    }
  }

  // KG upload can take several minutes for large submissions. Rather than
  // holding one HTTP request open the whole time (fragile against any
  // proxy/browser idle timeout along the way — this is what caused
  // "Failed to fetch" even though the upload was completing fine
  // server-side), this starts a background job and polls for its result.
  // Each poll is a fast, independent request, so no single connection stays
  // open long enough to hit anyone's timeout.
  const KG_POLL_INTERVAL_MS = 3000
  const KG_MAX_WAIT_MS      = 15 * 60 * 1000 // 15 min safety cap

  const savePythonKG = async (ticketId) => {
    const payload  = await mapDataset1OptionsToIds(formDataRef.current)
    // what the person removed from the form and the KG still has: the upload deletes it there
    const removedKg = removedKgEntries(formDataRef.current.subjectMetadata)
    if (payload.subjectMetadata) payload.subjectMetadata = withoutBlankSpecimens(payload.subjectMetadata)      // rows that were never filled in are not submitted
    if (removedKg.length) payload.subjectMetadata = { ...(payload.subjectMetadata || {}), removedKg }
    const startRes = await fetch(`api/python/runpython${ticketId ? `?ticketId=${encodeURIComponent(ticketId)}&ticketNumber=${encodeURIComponent(skjemaInfo?.ticketNumber || '')}` : ''}`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload, null, 2),
    })

    // auth/write errors are still reported synchronously, no job started
    if (!startRes.ok) {
      const data = await startRes.json().catch(() => ({}))
      return { ok: false, status: startRes.status, data }
    }

    const { jobId } = await startRes.json()
    const pollStart = Date.now()

    while (true) {
      await new Promise((resolve) => setTimeout(resolve, KG_POLL_INTERVAL_MS))

      let statusRes
      try {
        statusRes = await fetch(`api/python/runpython/status/${jobId}`)
      } catch (err) {
        // a single dropped poll isn't fatal — try again next interval
        console.warn('KG status poll failed, retrying:', err.message)
        continue
      }

      if (!statusRes.ok) {
        const data = await statusRes.json().catch(() => ({}))
        return { ok: false, status: statusRes.status, data }
      }

      const statusData = await statusRes.json()

      if (statusData.status === 'running') {
        if (Date.now() - pollStart > KG_MAX_WAIT_MS) {
          return {
            ok: false, status: 504,
            data: { error: 'Upload is taking unusually long. It may still complete in the background — check with support if unsure.' },
          }
        }
        continue
      }

      // The form takes over the instances the entries were written to, also after a partial upload, so that a
      // second submission writes to the same instances instead of creating new ones.
      const writtenEntries = statusData.status === 'success' ? statusData.result?.writtenEntries : statusData.writtenEntries
      const deleted = statusData.status === 'success' ? statusData.result?.deleted : statusData.deleted
      if (writtenEntries?.length || deleted?.length) {
        const written = applyWrittenIdentities(formDataRef.current.subjectMetadata, writtenEntries)
        handleInputChange({ subjectMetadata: applyDeleted(written, deleted) })      // deleted in the KG: no longer remembered
      }

      if (statusData.status === 'success') {
        return { ok: true, status: 200, data: statusData.result }
      }

      // status === 'error'
      return { ok: false, status: 500, data: statusData }
    }
  }

  const saveJsonToDrive = async () => {
    const payload = await mapDataset1OptionsToIds(formDataRef.current)
    return fetch('api/drive/driveupload', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload, null, 2),
    })
  }

  useEffect(() => {          // adding, changing or removing a figure/table counts as an edit for the Collab autosave
    if (!figuresSeen.current) { figuresSeen.current = true; return }
    setEditTick((n) => n + 1)
  }, [figureItems])

  const collab = useCollabDraft({
    datasetVersionId: formData?.datasetVersionId || skjemaInfo?.datasetVersionId,
    getPayload: () => mapDataset1OptionsToIds(formDataRef.current),
    editTick,
    onSaved: () => setDirty(false),
    paused: (skjemaInfo?.datasetCandidates || []).length > 1 && !datasetChosen,   // several datasets: no copy before the person chose one
  })

  const toggleCollab = (on) => { if (on) collab.enable(); else collab.disable() }

  const [ticketNoteDone, setTicketNoteDone] = useState(false)   // the "ticket could not be read" notes were seen
  const [loadState, setLoadState]         = useState({ status: 'idle' })   // idle | loading | done | partial | error
  const autoLoaded                        = useRef(false)
  const draftApplied                      = useRef(false)
  const currentDsv                        = String(formData?.datasetVersionId || skjemaInfo?.datasetVersionId || '').toLowerCase()
  const linkDsv                           = skjemaInfo?.urlDatasetVersionId || ''
  const draftExists                       = !!collab.remote?.exists

  // what the Knowledge Graph already holds for this dataset version (its collab space and the dataset version),
  // read with the person's own login
  const fetchKg = async () => {
    const res = await fetch(`/api/kgcollab/content?datasetVersionId=${currentDsv}`, { credentials: 'same-origin', cache: 'no-store' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `The server answered ${res.status}.`)
    return body
  }

  const applyKgContent = async (payload, prefer) => {
    const dataTypes = await loadDataTypes()
    if (dataTypes === null) throw new Error('The reference data from the server is not available yet (the wizard may have just been updated). Please try again in a moment.')
    const normalized = normalizeImportedJson(payload.data, dataTypes)
    const { data: merged, added, changed } = mergeKgIntoForm(formDataRef.current, normalized, { prefer })
    formDataRef.current = merged
    setFormData(merged)
    form.setFieldsValue(normalizeDatesForForm(merged))
    onFormDataChange?.(merged)
    return { added, changed }
  }

  // The form is prefilled once per page load, in this order: the curation request (already in the form), then the draft
  // of the Collab drive (it replaces the curation request where it has a value), then the Knowledge Graph (it comes
  // first: it replaces both where it has a value, because a curator may have corrected it). Nothing is written to the
  // Knowledge Graph by loading.
  const runAutoLoad = async () => {
    setLoadState({ status: 'loading' })
    try {
      if (draftExists && !draftApplied.current) {
        const parsed = await collab.load()
        figuresToApply.current = await collab.loadFigures().catch(() => null)
        if (!(await applyParsed(parsed))) throw new Error('The reference data from the server is not available yet. Please try again in a moment.')
        draftApplied.current = true
      }
    } catch (e) {
      setLoadState({ status: 'error', error: e.message })
      return
    }
    try {
      const body = await fetchKg()
      const { changed } = await applyKgContent(body, 'kg')
      if (changed || draftApplied.current) setEditTick((t) => t + 1)     // the copy in the Collab drive follows what was loaded (automatic saving)
      setLoadState({ status: 'done' })
    } catch (e) {
      setLoadState({ status: 'partial', error: e.message })
    }
  }

  useEffect(() => {
    if (autoLoaded.current) return
    if (!DATASET_VERSION_ID.test(currentDsv) || !skjemaInfo?.nettskjemaInfo) return
    if ((skjemaInfo?.datasetCandidates || []).length > 1 && !datasetChosen) {
      if (linkDsv && currentDsv === linkDsv) setDatasetChosen(true)      // the link named the dataset: nothing left to choose
      return                                                             // several datasets: wait until one is chosen
    }
    if (collab.available && (collab.remote === null || collab.remote.problem)) return   // wait for the check of the Collab drive
    autoLoaded.current = true
    runAutoLoad()
  }, [currentDsv, linkDsv, collab.available, collab.remote, skjemaInfo?.nettskjemaInfo, datasetChosen])

  // the address bar follows the dataset when the link named one and another dataset of the ticket is chosen later
  useEffect(() => {
    if (!linkDsv || !DATASET_VERSION_ID.test(currentDsv) || currentDsv === linkDsv) return
    restoreWizardUrl({ ticket: skjemaInfo?.ticketNumber, datasetVersionId: currentDsv })
  }, [currentDsv])

  const downloadJson = async () => {
    const payload = await mapDataset1OptionsToIds(formDataRef.current)
    const blob    = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url     = URL.createObjectURL(blob)
    const a       = document.createElement('a')
    a.href = url; a.download = 'metadata_wizard.json'
    document.body.appendChild(a); a.click()
    document.body.removeChild(a); URL.revokeObjectURL(url)
    setDirty(false); setLastSavedAt(new Date())
  }

  const isLastLogicalStep = currentStepIndex === lastLogicalStepIndex
  const importSummary     = buildImportSummary(importPreview)

  return (
    <ConfigProvider>
      {loginLost && (
        <Alert type="warning" showIcon style={{ marginBottom: 8 }}
          message="Your EBRAINS login has ended"
          description="Everything you entered is still in this page. To read a bucket again you need to log in once more: open the wizard in a new browser tab and log in there, then come back to this tab. Please do not reload this tab before you have downloaded a draft." />
      )}
      <ProgressBar
        step={currentStepIndex}
        status={statuses}
        onChanged={goToWizardStep}
        subjectStepVisible={subjectStepVisible}
        dataDescriptorEnabled={DATA_DESCRIPTOR_ENABLED}
      />

      {/* ── Draft bar: nothing is stored in the browser ──── */}
      {/* a ticket can cover several datasets: the person chooses which one this form is for */}
      {(skjemaInfo?.datasetCandidates || []).length > 1 && (() => {
        const list = skjemaInfo.datasetCandidates
        const current = String(formData?.datasetVersionId || skjemaInfo?.datasetVersionId || '').toLowerCase()
        return (
          <Alert type={datasetChosen ? 'info' : 'warning'} showIcon style={{ margin: '8px 16px 4px' }}
            message={`This ticket covers ${list.length} datasets. Choose the dataset you are describing now.`}
            description={<>
              <Select
                style={{ width: '100%', maxWidth: 900 }}
                popupMatchSelectWidth={false}
                value={list.some(c => c.id === current) ? current : undefined}
                placeholder="Choose a dataset"
                onChange={(id) => {
                  setDatasetChosen(true)
                  handleInputChange({ datasetVersionId: id })
                  message.info('The metadata, the file structure and the data descriptor now go to the chosen dataset. Answers you already entered stay in the form.', 8)
                }}
                options={list.map(c => ({ value: c.id, label: c.title ? `${c.title} (${c.id})` : c.id }))}
              />
              <div style={{ fontSize: 12, color: '#666', marginTop: 4 }}>
                Everything you submit goes to this dataset. Submit once for each dataset of the ticket.{!datasetChosen && ' The Collab copy of your answers starts after you have chosen the dataset here.'}
              </div>
            </>} />
        )
      })()}

      {!collab.available && !skjemaInfo?.ticketNumber && (
        <Alert type="warning" showIcon style={{ margin: '8px 16px 4px' }}
          message="This page was opened without a ticket number."
          description="Automatic saving in the Collab drive and the upload to the Knowledge Graph need the dataset of your data sharing Collab. Please close this page and open the wizard from the link provided in your data sharing Collab: that link contains the ticket number. If you have a draft file that contains the dataset ID, you can also import it with Import draft; the dataset ID of the draft then decides where your answers are saved." />
      )}

      {(() => {
        const on = collab.enabled && collab.available    // no dataset ID (page opened without a ticket link): there is no Collab drive to save to
        const every = intervalLabel(collab.intervalSec)
        const warn = (on && (collab.paused || collab.status === 'error' || !!collab.remote?.problem)) || collab.pending || (!on && dirty)
        let icon = <InfoCircleOutlined style={{ color: '#1677ff' }} />
        let text
        if (on) {
          if (collab.paused) { icon = <WarningFilled style={{ color: '#faad14' }} />; text = <>Nothing is saved yet. Automatic saving in the Collab drive starts after you choose the dataset in the box above. You can click Download draft meanwhile.</> }
          else if (collab.remote?.problem) { icon = <WarningFilled style={{ color: '#faad14' }} />; text = <>Could not check the Collab drive for an earlier draft yet ({collab.remote.problem}). Trying again; automatic saving waits until this works. You can click Download draft meanwhile.</> }
          else if (collab.status === 'error') { icon = <WarningFilled style={{ color: '#cf1322' }} />; text = <span style={{ color: '#cf1322' }}>Not saved in the Collab drive: {collab.error} Your answers are still in this page; click Download draft to be safe.</span> }
          else if (collab.pending) { icon = <WarningFilled style={{ color: '#faad14' }} />; text = <>Automatic saving is paused: the copy that is already saved in the Collab drive has not been loaded yet (see below).</> }
          else if (collab.status === 'saving') { icon = <LoadingOutlined />; text = <>Saving in the Collab drive…</> }
          else if (collab.unsaved) { icon = <LoadingOutlined />; text = <>Changes not saved yet. They will be saved automatically within {every}.</> }
          else if (collab.savedAt) { icon = <CheckCircleFilled style={{ color: '#52c41a' }} />; text = <>All changes are saved in the Collab drive (last saved {collab.savedAt.toLocaleTimeString()}, with figures and tables).</> }
          else text = <>Your answers are saved automatically in the Collab drive of this dataset.</>
        } else {
          if (dirty) icon = <WarningFilled style={{ color: '#faad14' }} />
          text = <><strong>Your answers are not stored on any server or in this browser.</strong>{' '}
            {!collab.available && skjemaInfo?.ticketNumber ? <span style={{ color: '#ad6800' }}>Your ticket does not name a data sharing Collab, so there is no Collab drive to save to.{' '}</span> : null}
            {collab.available && collab.note ? <span style={{ color: '#ad6800' }}>{collab.note}{' '}</span> : null}
            {dirty ? 'You have changes that are not saved. Click Download draft before you close this page.'
              : lastSavedAt ? `Draft downloaded at ${lastSavedAt.toLocaleTimeString()}.` : 'To continue later, click Download draft and keep the file.'}
            {' '}Figures and tables are not part of the draft file.</>
        }
        return (
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            padding: '6px 16px', minHeight: 56, boxSizing: 'border-box', background: warn ? '#fffbe6' : '#f0f7ff', flexWrap: 'wrap',
            border: `1px solid ${warn ? '#ffe58f' : '#bae0ff'}`, borderRadius: 6, margin: '8px 16px 4px', gap: 12,
          }}>
            <span style={{ fontSize: 12, color: '#555', flex: '1 1 260px' }}>
              <span style={{ marginRight: 6 }}>{icon}</span>{text}
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {collab.available && (
                <>
                  <span style={{ fontSize: 12, color: '#555' }}>
                    <Switch size="small" checked={collab.enabled} loading={collab.status === 'saving' && !collab.savedAt}
                      onChange={toggleCollab} /> Collab copy{' '}
                    {on && (
                      <>
                        <span style={{ color: '#888' }}>save every</span>{' '}
                        <Select size="small" value={collab.intervalSec} onChange={collab.setIntervalSec} style={{ width: 120 }}
                          title="How often changes are saved automatically in the Collab drive"
                          options={INTERVAL_OPTIONS.map(v => ({ value: v, label: intervalLabel(v) }))} />{' '}
                      </>
                    )}
                    <Popover trigger="click" placement="bottomRight" title="Collab copy"
                      content={
                        <div style={{ maxWidth: 340, fontSize: 13 }}>
                          <p style={{ margin: '0 0 8px' }}>Keeps a copy of your answers, figures and tables in the Collab drive of this dataset, so you can continue later, also on another computer.</p>
                          <p style={{ margin: '0 0 8px' }}>While you make changes, the copy is saved automatically at most as often as the interval you choose next to the switch. You can also use <b>Save now</b>.</p>
                          <p style={{ margin: '0 0 8px' }}><b>Each save replaces the previous one</b>, so a change you made and later regret cannot be undone from the saved copy. Use <b>Download draft</b> to keep a version you want to return to.</p>
                          <p style={{ margin: 0 }}>If you switch it off, nothing is saved anywhere and you must use Download draft before closing the page. The interval is forgotten when you close the page.</p>
                        </div>}>
                      <InfoCircleOutlined style={{ cursor: 'pointer', color: '#1677ff' }} title="About the Collab copy" />
                    </Popover>
                  </span>
                  {on && collab.unsaved && (
                    <Button size="small" onClick={collab.saveNow} title="Save the copy in the Collab drive now">Save now</Button>
                  )}
                </>
              )}
              <Button size="small" type={!on && dirty ? 'primary' : 'default'} onClick={downloadJson}
                title="Download everything you have entered, including the data descriptor, as a draft file">
                Download draft
              </Button>
              <Upload accept=".json" showUploadList={false} beforeUpload={handleJsonUpload}>
                <Button size="small" icon={<FileTextOutlined />}
                  title="Import a draft file you downloaded earlier (or received from a colleague)">
                  Import draft
                </Button>
              </Upload>
            </div>
          </div>
        )
      })()}

      {skjemaInfo?.urlTicketUnavailable && !!skjemaInfo?.datasetVersionId && !ticketNoteDone && (
        <Alert type="warning" showIcon closable onClose={() => setTicketNoteDone(true)} style={{ margin: '4px 16px' }}
          message="The ticket could not be read"
          description="The ticket system (Zammad) does not answer, so the information from your curation request is not loaded. The wizard works from the dataset version in the link." />
      )}

      <Modal open={!!skjemaInfo?.urlTicketUnavailable && !skjemaInfo?.datasetVersionId && !ticketNoteDone}
        title="The ticket system (Zammad) is not available"
        onCancel={() => setTicketNoteDone(true)}
        footer={[<Button key="ok" type="primary" onClick={() => setTicketNoteDone(true)}>I understand</Button>]}>
        <p>Ticket {skjemaInfo?.nettskjemaInfo?.ticketNumber || ''} could not be read, so the wizard cannot be prefilled from your curation request, and it does not know the dataset of your ticket.</p>
        <p>This means that <b>no draft can be saved</b> in the Collab drive, nothing can be loaded from the Knowledge Graph and nothing can be uploaded. Your answers are kept only in this page.</p>
        <p>You can fill in the form and keep your work with <b>Download draft</b> (and continue later with <b>Import draft</b>). Please try again later, or open the wizard with a link that also contains the dataset version (…&amp;DatasetVersionUUID=…).</p>
      </Modal>

      {skjemaInfo?.urlDatasetIgnored && (
        <Alert type="warning" showIcon closable style={{ margin: '4px 16px' }}
          message="The dataset version in the link is not part of your ticket"
          description="The link named a dataset version that the ticket does not cover, so the dataset of the ticket is used. If you meant another dataset, open the link with only the dataset version (DatasetVersionUUID) or with a ticket that covers it." />
      )}

      {loadState.status === 'loading' && (
        <Alert type="info" showIcon icon={<LoadingOutlined />} style={{ margin: '4px 16px' }}
          message="Loading what is already known about this dataset…" />
      )}

      {loadState.status === 'done' && !collab.pending && (
        <Alert type="info" showIcon closable style={{ margin: '4px 16px' }}
          message="The form is prefilled"
          description="The form is prefilled from your curation request and from the information that you submitted before. Please check it, add or change what is missing or wrong, and submit the form at the end." />
      )}

      {loadState.status === 'partial' && (
        <Alert type="warning" showIcon style={{ margin: '4px 16px' }}
          message="Part of the information could not be loaded"
          description={<>
            {loadState.error} The form is prefilled from your curation request{draftApplied.current ? ' and your saved answers' : ''} only. Please check it and add what is missing.{' '}
            <Button size="small" onClick={runAutoLoad}>Try again</Button>
          </>} />
      )}

      {collab.pending && loadState.status !== 'loading' && (
        <Alert type="warning" showIcon style={{ margin: '4px 16px' }}
          message="Your saved answers could not be loaded"
          description={<>
            {loadState.error ? `${loadState.error} ` : ''}Automatic saving is paused so that the answers saved in the Collab drive (saved {collab.remote?.mtime ? new Date(collab.remote.mtime).toLocaleString() : 'earlier'}) are not overwritten.{' '}
            <Button size="small" type="primary" onClick={runAutoLoad}>Try again</Button>{' '}
            <Popconfirm title="Replace the saved answers with this form?" description="What is only in the saved answers is lost. Use Download draft first if you want a copy."
              okText="Replace" cancelText="Cancel" onConfirm={() => collab.resolve()}>
              <Button size="small" danger>Discard the saved answers and start with this form</Button>
            </Popconfirm>
          </>} />
      )}

      {/* ── Import preview modal ─────────────────────────────────────────── */}
      <Modal
        open={importModalVisible}
        title={
          <span>
            <FileTextOutlined style={{ marginRight: 8, color: '#1677ff' }} />
            Import Metadata JSON{importFileName ? ` — ${importFileName}` : ''}
          </span>
        }
        width={580}
        onCancel={handleImportCancel}
        footer={[
          <Button key="cancel" onClick={handleImportCancel}>Cancel</Button>,
          importPreview && (
            <Button key="apply" type="primary" loading={applyingImport} onClick={applyImportedJson}>
              {applyingImport ? 'Applying…' : 'Apply to form'}
            </Button>
          )
        ].filter(Boolean)}
      >
        {importError && (
          <Alert type="error" showIcon message={importError} style={{ marginBottom: 12 }} />
        )}
        {importPreview && (
          <>
            <Alert type="info" showIcon style={{ marginBottom: 16 }}
              message="The following data was found in the file"
              description={
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                  {importSummary.map((line, i) => (
                    <li key={i}><Text style={{ fontSize: 13 }}>{line}</Text></li>
                  ))}
                </ul>
              }
            />
            <Alert type="warning" showIcon style={{ marginBottom: 4 }}
              message="Existing form values will be overwritten by any matching fields from the imported file." />
          </>
        )}
      </Modal>

      {/* ── Current step ─────────────────────────────────────────────────── */}
      <CurrentStep form={form} onChange={handleInputChange} data={formData}
        showErrors={showAuthorIssues} onGoToContributors={() => setCurrentStepIndex(2)} onGoToStep={(i) => setCurrentStepIndex(i)} />

      {/* ── Navigation buttons ───────────────────────────────────────────── */}
      <div className="buttons-save-next-back">
        {currentStepIndex > 0 && (
          <Button onClick={prevStep} className="next-back-button">Back</Button>
        )}
        <div className="spacer" />

        {!isLastLogicalStep && (
          <Button onClick={nextStep} className="next-back-button">Next</Button>
        )}

        {isLastLogicalStep && (
          <PopoverSave
            uploadpythonKG={savePythonKG}
            saveJsonToDrive={saveJsonToDrive}
            saveJsonToZammad={saveJsonToZammad}
            sendDescriptor={sendDescriptor}
            saveDraftNow={async () => {
              if (!(collab.available && collab.enabled && !collab.paused && !collab.pending)) return false
              await new Promise(r => setTimeout(r, 100))      // let the form state that the upload just updated settle
              return collab.saveNow()
            }}
            driveLink={collab.remote?.libraryId && DATASET_VERSION_ID.test(currentDsv) ? `https://drive.ebrains.eu/library/${collab.remote.libraryId}/d-${currentDsv}/` : ''}
            downloadDocx={downloadDocx}
            dataDescriptorEnabled={DATA_DESCRIPTOR_ENABLED}
            getTicketId={getTicketId}
            downloadJson={downloadJson}
            getMissing={() => {
              const list = missingRequired(formDataRef.current || formData, { subjectsDone: statuses[SUBJECTS_INDEX] || currentStepIndex === SUBJECTS_INDEX })
              if ((skjemaInfo?.datasetCandidates || []).length > 1 && !datasetChosen) {     // several datasets: choose one before submitting
                const item = 'Choose the dataset you are describing (the box at the top of the page). The ticket covers several datasets.'
                const first = list.find(m => m.step === STEP.dataset)
                if (first) first.items.unshift(item)
                else list.unshift({ step: STEP.dataset, title: 'Dataset', items: [item] })
              }
              return list
            }}
            onGoToStep={(i) => setCurrentStepIndex(i)}
          />
        )}
      </div>

      {/* ── Validation warning modal ─────────────────────────────────────── */}
      <Modal title="Please complete the authors" open={authorIssues.length > 0 && showAuthorIssues}
        onOk={() => setAuthorIssues([])} onCancel={() => setAuthorIssues([])} okText="OK" cancelButtonProps={{ style: { display: 'none' } }}>
        <p>Every author needs an email address and at least one affiliation:</p>
        <ul style={{ paddingLeft: 18 }}>{authorIssues.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </Modal>

      <Modal title="Warning" open={isModalVisible}
        onOk={handleOk} onCancel={handleCancel} okText="OK" cancelText="Cancel">
        <p>Please fill in the required fields before proceeding.</p>
      </Modal>
    </ConfigProvider>
  )
}

export default StepsWizard
