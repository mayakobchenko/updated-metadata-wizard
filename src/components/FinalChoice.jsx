import { useState } from 'react'
import { Button, Modal, Result, Spin, Alert } from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  LoadingOutlined,
  SendOutlined,
  WarningOutlined,
  ReloadOutlined,
  DownloadOutlined,
} from '@ant-design/icons'
import { describeUnlinked, describeDeleted } from './kgIdentity.js'

export default function FinalChoice({ uploadpythonKG, saveJsonToZammad, saveDocxToZammad, downloadDocx, dataDescriptorEnabled, getTicketId, downloadJson, formData, getMissing, onGoToStep }) {

  // ── mandatory fields: the metadata cannot be submitted while something is missing ──
  const [missing, setMissing] = useState([])


  // ── second button: send the Word data descriptor to the ticket (own article) ──
  const [ddStatus, setDdStatus] = useState(null) // null | 'loading' | 'success' | 'error'
  const [ddError, setDdError]   = useState('')
  const handleSubmitDd = async () => {
    setDdStatus('loading'); setDdError('')
    try {
      const ticketRes  = await getTicketId()
      const ticketData = await ticketRes.json()
      const ticketId   = ticketData?.ticketId ?? null
      if (!ticketId) throw new Error('No support ticket was found for this submission.')
      const res = await saveDocxToZammad(ticketId)
      if (!res?.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.error || `Server error ${res?.status}`)
      }
      setDdStatus('success')
    } catch (e) {
      setDdError(e.message || 'Could not send the data descriptor.')
      setDdStatus('error')
    }
  }
  const handleDownloadDd = async () => {
    try { await downloadDocx() } catch (e) { setDdError(e.message) }
  }

  const [status, setStatus]             = useState(null)
  const [errorDetail, setErrorDetail]   = useState('')
  const [modalVisible, setModalVisible] = useState(false)
  const [unlinked, setUnlinked]         = useState([])     // what the submission unlinked in the Knowledge Graph

  // ── download the form data as a JSON file ─────────────────────────────────
  // The parent (StepsWizard) owns the form data and passes `downloadJson`, which
  // downloads the CURRENT form data in the same format that is saved to the ticket.
  // (This component used to read a `formData` prop that was never passed, so the
  // downloaded file was always empty.)
  const handleDownloadJson = () => {
    if (typeof downloadJson === 'function') {
      downloadJson()
      return
    }
    try {
      const dataToSave = formData || {}
      const blob       = new Blob(
        [JSON.stringify(dataToSave, null, 2)],
        { type: 'application/json' }
      )
      const url      = URL.createObjectURL(blob)
      const link     = document.createElement('a')
      link.href      = url
      link.download  = `ebrains_metadata_${Date.now()}.json`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('Download failed:', e.message)
    }
  }

  const handleSubmit = async () => {
    const open = typeof getMissing === 'function' ? getMissing() : []
    if (open.length) { setMissing(open); return }
    setStatus('loading')
    setErrorDetail('')
    setUnlinked([])
    setModalVisible(true)

    // ── step 1: fetch ticket ID silently ──────────────────────────────────────
    let ticketId = null
    try {
      const ticketRes  = await getTicketId()
      const ticketData = await ticketRes.json()
      ticketId = ticketData?.ticketId ?? null
    } catch (e) {
      console.warn('Could not fetch ticket ID:', e.message)
    }

    // ── step 2: save JSON to Zammad FIRST ─────────────────────────────────────
    // This is a safety net, so it deliberately runs before — and doesn't
    // depend on — the KG upload, which can take much longer and has more
    // ways to fail (network, KG availability, session expiry). Even if KG
    // upload times out, is interrupted, or the user closes the tab, the
    // form data is already safely attached to the support ticket.
    let zammadSucceeded = false
    if (ticketId && saveJsonToZammad) {
      try {
        const zRes      = await saveJsonToZammad(ticketId)
        zammadSucceeded = !!(zRes?.ok)
        if (!zammadSucceeded) {
          console.warn('Zammad save returned non-OK response')
        }
      } catch (e) {
        console.warn('Zammad save failed:', e.message)
      }
    }

    // ── step 3: KG upload (runs as a background job; uploadpythonKG polls
    // internally and resolves once the job reaches a final state) ────────────
    let kgSucceeded   = false
    let kgErrorDetail = ''
    let sessionExpired = false

    try {
      const kgResult = await uploadpythonKG(ticketId)

      if (!kgResult) {
        kgErrorDetail = 'No response from the upload server.'
      } else if (kgResult.status === 401) {
        if (kgResult.data?.code === 'SESSION_EXPIRED') {
          sessionExpired = true
        } else {
          kgErrorDetail = kgResult.data?.error || 'Authentication failed.'
        }
      } else if (kgResult.ok && !kgResult.data?.error) {
        kgSucceeded = true
        const gone = new Set((kgResult.data?.deleted || []).map(d => d.id))      // a deleted instance is not also listed as unlinked
        setUnlinked([...describeDeleted(kgResult.data?.deleted, kgResult.data?.notDeleted), ...describeUnlinked((kgResult.data?.unlinked || []).filter(u => !gone.has(u.id)))])
      } else {
        kgErrorDetail = kgResult.data?.error || kgResult.data?.message || `Server error ${kgResult.status}`
      }
    } catch (err) {
      kgErrorDetail = err.message || 'Network error during upload.'
    }

    // ── step 4: set final status ──────────────────────────────────────────────
    if (sessionExpired) {
      setStatus('session_expired')
      return
    }

    if (kgSucceeded) {
      setStatus(zammadSucceeded ? 'success' : 'success_no_ticket')
      return
    }

    setErrorDetail(kgErrorDetail)
    setStatus(zammadSucceeded ? 'error_but_json_saved' : 'error')
  }

  const handleClose = () => {
    if (status !== 'loading') {
      setModalVisible(false)
      setStatus(null)
      setErrorDetail('')
    }
  }

  const handleReload = () => window.location.reload()

  const unlinkedNote = unlinked.length > 0 && (
    <Alert
      type="info"
      showIcon
      style={{ textAlign: 'left', marginTop: 12 }}
      message={`${unlinked.length} change${unlinked.length === 1 ? '' : 's'} in the Knowledge Graph for what you removed`}
      description={
        <>
          <div>These were removed in the form. What nothing else links to is deleted in the Knowledge Graph; the rest is kept and listed with the reason.</div>
          <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{unlinked.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </>
      }
    />
  )

  const downloadButton = (
    <Button
      key="download"
      icon={<DownloadOutlined />}
      onClick={handleDownloadJson}
    >
      Download draft
    </Button>
  )

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'stretch' }}>
      <Button
        type="primary"
        size="large"
        icon={<SendOutlined />}
        onClick={handleSubmit}
        disabled={status === 'loading'}
        style={{ minWidth: 220 }}
      >
        Submit metadata
      </Button>
      {dataDescriptorEnabled && (
        <>
          <Button
            size="large"
            icon={<SendOutlined />}
            onClick={handleSubmitDd}
            loading={ddStatus === 'loading'}
            style={{ minWidth: 220 }}
          >
            Submit data descriptor
          </Button>
          {ddStatus === 'success' && (
            <Alert type="success" showIcon style={{ maxWidth: 320 }}
              message="Data descriptor is sent to your curator/support ticket." />
          )}
          {ddStatus === 'error' && (
            <Alert type="error" showIcon style={{ maxWidth: 320 }}
              message="The data descriptor was not sent"
              description={<>{ddError} <a onClick={handleDownloadDd}>Download the Word file</a> and send it to curation-support@ebrains.eu.</>} />
          )}
        </>
      )}
      </div>

      <Modal
        open={missing.length > 0}
        onCancel={() => setMissing([])}
        centered
        width={560}
        title={<span><WarningOutlined style={{ color: '#faad14', marginRight: 8 }} />The metadata cannot be submitted yet</span>}
        footer={[<Button key="ok" type="primary" onClick={() => setMissing([])}>OK, I will complete it</Button>]}
      >
        <p>Please fill in all mandatory fields first. These are still missing:</p>
        {missing.map((m) => (
          <div key={m.step} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <b>{m.title}</b>
              {onGoToStep && <Button size="small" onClick={() => { setMissing([]); onGoToStep(m.step) }}>Go to {m.title}</Button>}
            </div>
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{m.items.map((it, i) => <li key={i}>{it}</li>)}</ul>
          </div>
        ))}
      </Modal>

      <Modal
        open={modalVisible}
        onCancel={handleClose}
        footer={null}
        closable={status !== 'loading'}
        maskClosable={status !== 'loading'}
        centered
        width={540}
      >

        {/* ── loading ── */}
        {status === 'loading' && (
          <Result
            icon={<Spin indicator={<LoadingOutlined style={{ fontSize: 48 }} spin />} />}
            title="Submitting your metadata..."
            subTitle="This can take a few minutes for larger datasets — feel free to leave this open, it'll update automatically when it's done."
          />
        )}

        {/* ── full success ── */}
        {status === 'success' && (
          <Result
            status="success"
            icon={<CheckCircleOutlined style={{ color: '#52c41a', fontSize: 56 }} />}
            title="Submission successful!"
            subTitle="Your metadata has been submitted to the EBRAINS Knowledge Graph and saved to your support ticket."
            extra={[
              <Button type="primary" key="close" onClick={handleClose}>Close</Button>
            ]}
          >
            {unlinkedNote}
          </Result>
        )}

        {/* ── KG succeeded but Zammad failed ── */}
        {status === 'success_no_ticket' && (
          <Result
            icon={<WarningOutlined style={{ color: '#faad14', fontSize: 56 }} />}
            title="Metadata uploaded successfully"
            subTitle="Your metadata is in the Knowledge Graph, but could not be saved to your support ticket automatically."
            extra={[
              downloadButton,
              <Button type="primary" key="close" onClick={handleClose}>Close</Button>
            ]}
          >
            {unlinkedNote}
            <Alert
              type="warning"
              showIcon
              message="Please send your draft manually"
              description={
                <span>
                  Use the <strong>Download draft</strong> button to save your form
                  data, then send it to{' '}
                  <a href="mailto:curation-support@ebrains.eu">
                    curation-support@ebrains.eu
                  </a>
                </span>
              }
            />
          </Result>
        )}

        {/* ── KG failed but JSON saved to Zammad ── */}
        {status === 'error_but_json_saved' && (
          <Result
            icon={<WarningOutlined style={{ color: '#fa8c16', fontSize: 56 }} />}
            title="Knowledge Graph upload failed"
            subTitle="Your metadata could not be uploaded to the Knowledge Graph, but your JSON has been saved to your support ticket so the curation team can assist you."
            extra={[
              downloadButton,
              <Button key="close" onClick={handleClose}>Close</Button>
            ]}
          >
            <Alert
              type="warning"
              showIcon
              message="The curation team has your JSON"
              description={
                <span>
                  Your form data was saved to your support ticket automatically.
                  The curation team at{' '}
                  <a href="mailto:curation-support@ebrains.eu">
                    curation-support@ebrains.eu
                  </a>
                  {' '}can complete the upload manually.
                  {errorDetail && (
                    <span style={{ display: 'block', marginTop: 8, color: '#888', fontSize: 12 }}>
                      Technical details: {errorDetail}
                    </span>
                  )}
                </span>
              }
            />
          </Result>
        )}

        {/* ── session expired ── */}
        {status === 'session_expired' && (
          <Result
            icon={<WarningOutlined style={{ color: '#faad14', fontSize: 56 }} />}
            title="Your session has expired"
            subTitle="Your login session timed out before the upload could complete. Please make sure to download the metadata json file before reloading the page. Please reload the page to log back in, then uploade the saved json file and submit again."
            extra={[
              downloadButton,
              <Button
                type="primary"
                key="reload"
                icon={<ReloadOutlined />}
                onClick={handleReload}
              >
                Reload page
              </Button>,
              <Button key="close" onClick={handleClose}>Cancel</Button>
            ]}
          >
            <Alert
              type="info"
              showIcon
              message=""
              description={
                <span>
                  Use <strong>Download draft</strong> to save your current form
                  data before reloading. After logging back in, use{' '}
                  <strong>Import draft</strong> to restore it instantly.
                </span>
              }
            />
          </Result>
        )}

        {/* ── both KG and Zammad failed ── */}
        {status === 'error' && (
          <Result
            status="error"
            icon={<CloseCircleOutlined style={{ color: '#ff4d4f', fontSize: 56 }} />}
            title="Submission failed"
            extra={[
              downloadButton,
              <Button key="close" onClick={handleClose}>Close</Button>
            ]}
          >
            <Alert
              type="error"
              showIcon
              message="Please download your draft and send it manually"
              description={
                <span>
                  Use the <strong>Download draft</strong> button to save your form
                  data, then send it to{' '}
                  <a href="mailto:curation-support@ebrains.eu">
                    curation-support@ebrains.eu
                  </a>
                  {errorDetail && (
                    <span style={{ display: 'block', marginTop: 8, color: '#888', fontSize: 12 }}>
                      Technical details: {errorDetail}
                    </span>
                  )}
                </span>
              }
            />
          </Result>
        )}

      </Modal>
    </>
  )
}