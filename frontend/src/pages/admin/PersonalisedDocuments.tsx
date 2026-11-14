import { useEffect, useRef, useState } from 'react'
import { Download, FileCheck2, FileText, LockKeyhole, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  PersonalisedDocumentError, personalisedJson, personalisedPdf,
  type DocumentTemplate, type DocumentPolicy, type ApprovedDocumentChange,
  type DocumentRequest, type ArchivedDocument, type DocumentSendResult, type DocumentChannel, type DocumentChannels,
} from './personalised-documents-api'

const control = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-gray-100 disabled:opacity-70'
type Sample = { request: DocumentRequest; label: string }
type Attempt = { signature: string; key: string; state: 'ready' | 'sending' | 'recorded' | 'unknown' }
const asError = (error: unknown) => error instanceof PersonalisedDocumentError ? error : new PersonalisedDocumentError('The document request could not be completed. Please retry.')
const displayDate = (value: string) => Number.isNaN(Date.parse(value)) ? value : new Date(value).toLocaleDateString('en-ZA')

export default function PersonalisedDocuments() {
  const [templates, setTemplates] = useState<DocumentTemplate[]>([])
  const [policies, setPolicies] = useState<DocumentPolicy[]>([])
  const [changes, setChanges] = useState<ApprovedDocumentChange[]>([])
  const [archive, setArchive] = useState<ArchivedDocument[]>([])
  const [search, setSearch] = useState('')
  const [policy, setPolicy] = useState<DocumentPolicy | null>(null)
  const [templateId, setTemplateId] = useState('')
  const [changeId, setChangeId] = useState('')
  const [loading, setLoading] = useState(true)
  const [policyLoading, setPolicyLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const [archiveReload, setArchiveReload] = useState(0)
  const [error, setError] = useState<PersonalisedDocumentError | null>(null)
  const [templateError, setTemplateError] = useState<PersonalisedDocumentError | null>(null)
  const [policyError, setPolicyError] = useState<PersonalisedDocumentError | null>(null)
  const [detailError, setDetailError] = useState<PersonalisedDocumentError | null>(null)
  const [archiveError, setArchiveError] = useState<PersonalisedDocumentError | null>(null)
  const [archiveLoading, setArchiveLoading] = useState(false)
  const [samples, setSamples] = useState<Sample[]>([])
  const [preview, setPreview] = useState<{ url: string; signature: string; bulk: boolean } | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [shared, setShared] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [sendState, setSendState] = useState<Attempt['state']>('ready')
  const [result, setResult] = useState<DocumentSendResult | null>(null)
  const [downloadId, setDownloadId] = useState<string | null>(null)
  const [channel, setChannel] = useState<DocumentChannel>('whatsapp')
  const [channels, setChannels] = useState<DocumentChannels | null>(null)
  const [channelLoading, setChannelLoading] = useState(true)
  const [channelError, setChannelError] = useState<PersonalisedDocumentError | null>(null)
  const [channelReload, setChannelReload] = useState(0)
  const attempt = useRef<Attempt | null>(null)
  const previewSequence = useRef(0)
  const template = templates.find(item => item.id === templateId)
  const needsChange = templateId === 'increase-legal'
  const selectedChange = changes.find(item => String(item.id) === changeId)
  const request: DocumentRequest | null = policy && template?.available && (!needsChange || selectedChange) && !detailLoading && !detailError
    ? { policyId: policy.id, templateId, ...(needsChange && selectedChange ? { changeId: selectedChange.id } : {}) } : null
  const signature = JSON.stringify({ policy: policy?.id, templateId, changeId: needsChange ? changeId : undefined, channel, recipientEmail: channel === 'email' ? policy?.email : undefined })
  const currentSignature = useRef(signature)
  currentSignature.current = signature
  const sending = sendState === 'sending'
  const locked = sending || sendState === 'recorded' || sendState === 'unknown'
  const validPassword = /^[\x21-\x7e]{12,40}$/.test(password)
  const singlePreviewed = !!preview && !preview.bulk && preview.signature === signature
  const channelReady = !channelLoading && !channelError && channels?.[channel].configured === true && (channel !== 'email' || !!policy?.email?.trim())

  useEffect(() => {
    const controller = new AbortController()
    setChannelLoading(true)
    setChannelError(null)
    setChannels(null)
    personalisedJson<DocumentChannels>('/channels', undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setChannels(data) })
      .catch(e => { if (!controller.signal.aborted) setChannelError(asError(e)) })
      .finally(() => { if (!controller.signal.aborted) setChannelLoading(false) })
    return () => controller.abort()
  }, [channelReload])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setTemplateError(null)
    personalisedJson<DocumentTemplate[]>('/templates', undefined, controller.signal)
      .then(setTemplates).catch(e => { if (!controller.signal.aborted) setTemplateError(asError(e)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [reload])

  useEffect(() => {
    const controller = new AbortController()
    setPolicyLoading(true)
    setPolicyError(null)
    const timer = window.setTimeout(() => {
      personalisedJson<DocumentPolicy[]>(`/policies?search=${encodeURIComponent(search)}`, undefined, controller.signal)
        .then(items => { if (!controller.signal.aborted) setPolicies(items.slice(0, 50)) })
        .catch(e => { if (!controller.signal.aborted) { setPolicies([]); setPolicyError(asError(e)) } })
        .finally(() => { if (!controller.signal.aborted) setPolicyLoading(false) })
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [search, reload])

  useEffect(() => {
    const controller = new AbortController()
    setChanges([])
    setChangeId('')
    setDetailError(null)
    if (!policy) { setDetailLoading(false); return }
    setDetailLoading(true)
    personalisedJson<ApprovedDocumentChange[]>(`/changes?policyId=${encodeURIComponent(policy.id)}`, undefined, controller.signal)
      .then(items => { if (!controller.signal.aborted) setChanges(items) })
      .catch(e => { if (!controller.signal.aborted) setDetailError(asError(e)) })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false) })
    return () => controller.abort()
  }, [policy, reload])

  useEffect(() => {
    const controller = new AbortController()
    setArchive([])
    setArchiveError(null)
    if (!policy) { setArchiveLoading(false); return }
    setArchiveLoading(true)
    personalisedJson<ArchivedDocument[]>(`/archive?policyId=${encodeURIComponent(policy.id)}`, undefined, controller.signal)
      .then(items => { if (!controller.signal.aborted) setArchive(items) })
      .catch(e => { if (!controller.signal.aborted) setArchiveError(asError(e)) })
      .finally(() => { if (!controller.signal.aborted) setArchiveLoading(false) })
    return () => controller.abort()
  }, [policy, archiveReload])

  useEffect(() => {
    previewSequence.current += 1
    setPreview(null)
    setPreviewBusy(false)
    setPassword('')
    setShared(false)
    setConfirmed(false)
    setResult(null)
    setError(null)
    setSendState('ready')
    attempt.current = null
  }, [signature])

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])
  useEffect(() => () => { previewSequence.current += 1 }, [])

  async function makePreview(bulk: boolean) {
    if ((!bulk && !request) || (bulk && !samples.length)) return
    const sequence = ++previewSequence.current
    const startedSignature = signature
    setPreviewBusy(true)
    setPreview(null)
    setError(null)
    try {
      const blob = await personalisedPdf(bulk ? '/bulk-preview' : '/preview', bulk ? { requests: samples.map(item => item.request) } : request)
      if (sequence === previewSequence.current && currentSignature.current === startedSignature) {
        setPreview({ url: URL.createObjectURL(blob), signature: startedSignature, bulk })
      }
    } catch (e) {
      if (sequence === previewSequence.current) setError(asError(e))
    } finally { if (sequence === previewSequence.current) setPreviewBusy(false) }
  }

  async function sendDocument(retry = false) {
    if (!request || !channelReady || !validPassword || !shared || !confirmed || !singlePreviewed || attempt.current?.state === 'sending' || attempt.current?.state === 'recorded') return
    if (attempt.current?.state === 'unknown' && !retry) return
    if (!window.confirm(`${retry ? 'Retry the same protected send attempt' : 'Send the encrypted personalised document'} via ${channel === 'email' ? `email to ${policy?.email}` : 'WhatsApp to the policy recipient'} for policy ${policy?.policyNumber}? The PDF password must already have been provided through a separate agreed channel. Provider acceptance is not delivery.`)) return
    if (!attempt.current || attempt.current.signature !== signature) {
      attempt.current = { signature, key: crypto.randomUUID(), state: 'ready' }
    }
    const activeAttempt = attempt.current
    activeAttempt.state = 'sending'
    setSendState('sending')
    setError(null)
    try {
      const data = await personalisedJson<DocumentSendResult>('/send', {
        ...request, channel, password, confirm: true, passwordSharedSeparately: true, idempotencyKey: activeAttempt.key,
      })
      activeAttempt.state = 'recorded'
      if (currentSignature.current === activeAttempt.signature) {
        setResult(data)
        setSendState('recorded')
        setPassword('')
        setArchiveReload(value => value + 1)
      }
    } catch (e) {
      const failure = asError(e)
      activeAttempt.state = failure.uncertain ? 'unknown' : 'ready'
      if (currentSignature.current === activeAttempt.signature) {
        setError(failure)
        setSendState(activeAttempt.state)
      }
    }
  }

  async function download(item: ArchivedDocument) {
    if (!item.filename || !item.sha256) return
    setDownloadId(String(item.id))
    setError(null)
    try {
      const blob = await personalisedPdf(`/archive/${encodeURIComponent(item.id)}/pdf`)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = item.filename.replace(/[/\\]/g, '_') || 'encrypted-document.pdf'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) { setError(asError(e)) } finally { setDownloadId(null) }
  }

  function addSample() {
    if (!request || samples.length >= 10) return
    if (preview?.bulk) setPreview(null)
    const label = `${policy?.policyNumber} · ${policy?.clientName} · ${template?.label}${selectedChange ? ` · ${displayDate(selectedChange.effectiveDate)}` : ''}`
    setSamples(previous => previous.some(item => JSON.stringify(item.request) === JSON.stringify(request)) ? previous : [...previous, { request, label }])
  }

  return (
    <section id="personalised-documents" tabIndex={-1} className="scroll-mt-6 overflow-hidden rounded-xl border border-primary/25 bg-white shadow-sm">
      <header className="border-b border-primary/15 bg-primary/5 px-5 py-5 sm:px-6">
        <div className="flex items-center gap-2 text-primary"><ShieldCheck className="h-5 w-5" /><span className="text-xs font-semibold uppercase tracking-wider">Controlled client communications</span></div>
        <h2 className="mt-2 text-xl font-semibold text-gray-900">Personalised documents</h2>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">Select a policy, inspect its source-backed document, then explicitly authorise an encrypted send. Only source-supported product and template combinations can send; missing required fields block generation.</p>
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Standard Legal welcome is unavailable pending Nicole. Documents are generated at send time from current source data, not sent from a stored preview.</p>
      </header>
      <div className="space-y-6 p-5 sm:p-6">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <h3 className="flex items-center gap-2 font-semibold text-gray-900"><FileText className="h-4 w-4 text-primary" />1. Select the document</h3>
            <label className="block text-sm font-medium text-gray-700" htmlFor="pd-search">Find a policy
              <input id="pd-search" type="search" value={search} disabled={sending} onChange={event => setSearch(event.target.value)} placeholder="Search client name or policy number" className={control} />
            </label>
            {policyLoading ? <div role="status" className="h-11 animate-pulse rounded-lg bg-primary/10"><span className="sr-only">Loading policies</span></div> :
              <label className="block text-sm font-medium text-gray-700" htmlFor="pd-policy">Policy <span className="font-normal text-gray-500">(up to 50 results)</span>
                <select id="pd-policy" value={policy ? String(policy.id) : ''} disabled={sending} className={control} onChange={event => { setPolicy(policies.find(item => String(item.id) === event.target.value) ?? null); setChangeId('') }}>
                  <option value="">Select a policy</option>
                  {policy && !policies.some(item => item.id === policy.id) && <option value={String(policy.id)}>{policy.policyNumber} — {policy.clientName} · {policy.productName}</option>}
                  {policies.map(item => <option key={item.id} value={String(item.id)}>{item.policyNumber} — {item.clientName} · {item.productName}</option>)}
                </select>
              </label>}
            {!policyLoading && !policyError && !policies.length && <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">No policies found. Try another name or policy number.</p>}
            {policyError && <ErrorPanel error={policyError} retry={() => setReload(value => value + 1)} />}
            {policy && <div className="rounded-lg bg-primary/5 px-3 py-2 text-sm text-primary"><p>{policy.clientName}<br /><span className="font-medium">{policy.policyNumber}</span> · {policy.productName}{policy.isTest ? ' · Test policy' : ''}</p><p className="mt-1 break-all">Recipient email: {policy.email || 'Not recorded'}</p><p className="mt-1 text-xs">Recipients come from the policy record and cannot be overridden here.</p></div>}
            {loading ? <div role="status" className="h-11 animate-pulse rounded-lg bg-primary/10"><span className="sr-only">Loading templates</span></div> :
              <label className="block text-sm font-medium text-gray-700" htmlFor="pd-template">Source template
                <select id="pd-template" className={control} value={templateId} disabled={sending} onChange={event => { setTemplateId(event.target.value); setChangeId('') }}>
                  <option value="">Select a template</option>
                  {templates.map(item => <option key={item.id} value={item.id} disabled={!item.available}>{item.label}{!item.available ? ` — unavailable${item.reason ? `: ${item.reason}` : ''}` : ''}</option>)}
                </select>
              </label>}
            {templateError && <ErrorPanel error={templateError} retry={() => setReload(value => value + 1)} />}
            {!loading && !templateError && !templates.length && <p className="text-sm text-gray-600">No source templates are available. Sending is blocked.</p>}
            {templates.filter(item => !item.available).map(item => <p key={item.id} className="text-xs text-amber-800">{item.label}: {item.reason || 'Unavailable; no approved source template.'}</p>)}
            {needsChange && <label className="block text-sm font-medium text-gray-700" htmlFor="pd-change">Current approved premium change (required)
              <select id="pd-change" value={changeId} disabled={!policy || detailLoading || sending} onChange={event => setChangeId(event.target.value)} className={control}>
                <option value="">{detailLoading ? 'Loading approved changes…' : 'Select an approved change'}</option>
                {changes.map(item => <option key={item.id} value={String(item.id)}>{item.oldAmount} → {item.newAmount} · effective {displayDate(item.effectiveDate)}</option>)}
              </select>
            </label>}
            {detailError && <ErrorPanel error={detailError} retry={() => setReload(value => value + 1)} />}
            {needsChange && policy && !detailLoading && !detailError && !changes.length && <p className="text-xs text-gray-500">No applicable approved increase matches the current premium. Historical changes cannot be used for a new notice.</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void makePreview(false)} disabled={!request || previewBusy || sending}><FileCheck2 className="h-4 w-4" />{previewBusy ? 'Preparing preview…' : 'Preview document'}</Button>
              <Button variant="outline" onClick={addSample} disabled={!request || samples.length >= 10 || sending || previewBusy}><Plus className="h-4 w-4" />Add to bulk sample</Button>
            </div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 sm:p-5">
            <h3 className="flex items-center gap-2 font-semibold text-gray-900"><LockKeyhole className="h-4 w-4 text-primary" />2. Protect and authorise</h3>
            <p className="mt-2 text-sm text-gray-600">Preview the selected document first. The preview is an unencrypted, authenticated staff view; never share it with a client.</p>
            <label htmlFor="pd-channel" className="mt-4 block text-sm font-medium text-gray-700">Delivery channel
              <select id="pd-channel" className={control} value={channel} disabled={locked} onChange={event => setChannel(event.target.value as DocumentChannel)}>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
              </select>
            </label>
            <p className="mt-1 text-xs text-gray-500">Changing the channel clears the preview, password and authorisation. Review again before sending.</p>
            <Button variant="outline" className="mt-3" disabled={channelLoading || sending} onClick={() => setChannelReload(value => value + 1)}><RefreshCw className="h-4 w-4" />Refresh channel status</Button>
            {channelLoading ? <div role="status" className="mt-3 h-9 animate-pulse rounded-lg bg-primary/10"><span className="sr-only">Checking channel configuration</span></div> : channelError ? <div className="mt-3"><ErrorPanel error={channelError} retry={() => setChannelReload(value => value + 1)} /></div> : <div role="status" className="mt-3 text-sm">
              <p className={channels?.[channel].configured ? 'text-gray-600' : 'text-amber-800'}>{channel === 'email' ? 'Email' : 'WhatsApp'}: {channels?.[channel].configured ? 'configured; provider acceptance does not confirm delivery.' : 'not configured. Sending is blocked; ask an administrator to complete the integration.'}</p>
              {channel === 'email' && <><p className="mt-1 break-all text-gray-700">Recipient: {policy?.email || 'No email recorded — sending blocked.'}</p>{channels?.email.configured && !channels.email.webhookConfigured && <p className="mt-1 text-amber-800">Delivery webhook is not configured. Delivery, bounce and complaint updates may be unavailable.</p>}</>}
            </div>}
            <label htmlFor="pd-password" className="mt-5 block text-sm font-medium text-gray-700">PDF password
              <input id="pd-password" type="password" autoComplete="new-password" spellCheck={false} minLength={12} maxLength={40} value={password} disabled={locked} onChange={event => { setPassword(event.target.value); setConfirmed(false); attempt.current = null; setError(null) }} className={control} aria-describedby="pd-password-help" />
            </label>
            <p id="pd-password-help" className="mt-1 text-xs text-gray-500">12–40 ASCII letters, numbers or symbols; no spaces. Not saved in this browser. Never send the password alongside the PDF.</p>
            {password && !validPassword && <p className="mt-1 text-xs text-red-700">Use 12–40 ASCII characters, without spaces.</p>}
            <label className="mt-5 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1 accent-primary" checked={shared} disabled={locked} onChange={event => setShared(event.target.checked)} /><span>I have provided this password through a separate agreed channel, not alongside the PDF.</span></label>
            <label className="mt-3 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1 accent-primary" checked={confirmed} disabled={locked || !singlePreviewed} onChange={event => setConfirmed(event.target.checked)} /><span>I have reviewed the policy, document and approved change (if applicable), and authorise sending this personalised document now.</span></label>
            <Button className="mt-5 w-full" disabled={!request || !channelReady || !singlePreviewed || !validPassword || !shared || !confirmed || locked || previewBusy} onClick={() => void sendDocument()}><LockKeyhole className="h-4 w-4" />{sending ? 'Submitting protected send…' : sendState === 'recorded' ? `${result?.status ?? 'Recorded'} — repeat disabled` : 'Confirm encrypted send'}</Button>
            <p className="mt-2 text-xs text-gray-500">Provider acceptance is not proof of delivery. Repeated clicks are blocked and the server deduplicates each attempt.</p>
            {sendState === 'unknown' && <div role="status" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><p>The outcome is unknown. Do not start a new send. Refresh the archive and reconcile first. The only permitted retry reuses the exact same attempt key, channel and password.</p><Button variant="outline" className="mt-3" onClick={() => void sendDocument(true)} disabled={sending || !channelReady || !singlePreviewed || !validPassword}>Retry same attempt safely</Button></div>}
            {result && <div role="status" className={`mt-4 space-y-1 rounded-lg border p-3 text-sm ${result.status === 'FAILED' ? 'border-red-200 bg-red-50 text-red-800' : result.status === 'ACCEPTED' ? 'border-primary/20 bg-primary/5 text-primary' : 'border-amber-200 bg-amber-50 text-amber-900'}`}><p className="font-semibold">Send request status: {result.status}</p><p>{result.status === 'ACCEPTED' ? 'Provider accepted the request. Delivery is not confirmed.' : result.status === 'FAILED' ? 'The attempt failed and remains blocked pending review. Do not start another send.' : result.status === 'UNKNOWN' ? 'The outcome is unknown. Sending is blocked; reconcile the archive before further action.' : 'The existing attempt is still in progress. Sending is blocked; refresh the archive to review its outcome.'}</p><p>Template version: {result.templateVersion}.</p><p className="break-all font-mono text-xs">SHA-256: {result.sha256 || 'Not available — document preparation may be incomplete.'}</p><p className="text-xs">Refresh the archive below to review this attempt. Existing delivery attempts cannot be bypassed with a new key.</p></div>}
          </div>
        </div>
        {error && <ErrorPanel error={error} />}
        <div className="rounded-lg border border-gray-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold text-gray-900">Bulk sample preview <span className="ml-1 text-sm font-normal text-gray-500">{samples.length}/10</span></h3><p className="mt-1 text-xs text-gray-500">Add each policy using the selection above. Each sample retains its own template and approved premium change. No bulk sending.</p></div><Button variant="outline" onClick={() => void makePreview(true)} disabled={!samples.length || previewBusy || sending}>Preview combined PDF</Button></div>
          {!samples.length ? <p className="mt-3 text-sm text-gray-500">No samples selected. Add a policy and template to inspect a combined staff-only PDF.</p> : <ul className="mt-3 divide-y divide-gray-100">{samples.map((item, index) => <li key={JSON.stringify(item.request)} className="flex items-center justify-between gap-3 py-2 text-sm text-gray-700"><span>{index + 1}. {item.label}</span><button type="button" disabled={previewBusy || sending} onClick={() => { setSamples(previous => previous.filter((_, position) => position !== index)); if (preview?.bulk) setPreview(null) }} className="rounded p-2 text-gray-500 hover:bg-gray-100 disabled:opacity-40" aria-label={`Remove sample ${index + 1}`}><Trash2 className="h-4 w-4" /></button></li>)}</ul>}
        </div>
        {previewBusy && <div role="status" className="h-48 animate-pulse rounded-lg border border-primary/10 bg-primary/5 p-5 text-sm text-primary">Validating source fields and composing staff preview…</div>}
        {preview && <div className="overflow-hidden rounded-lg border border-gray-200"><div className="flex flex-wrap items-center justify-between gap-2 bg-primary/5 px-4 py-3"><h3 className="text-sm font-semibold text-primary">{preview.bulk ? 'Combined sample' : 'Selected document'} — unencrypted staff preview</h3><button type="button" className="text-sm text-primary underline" onClick={() => setPreview(null)}>Close preview</button></div><iframe title="Authenticated unencrypted personalised document preview" src={preview.url} className="h-[620px] min-h-80 w-full" /><p className="p-3 text-xs text-gray-500">If your browser cannot display PDFs, use its supported PDF viewer. A combined preview does not authorise an individual send.</p></div>}
        <div className="border-t border-gray-200 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold text-gray-900">Encrypted document archive</h3><p className="mt-1 text-sm text-gray-500">Exact archived encrypted PDFs for the selected policy. The separately agreed password is required to open each file.</p></div><Button variant="outline" disabled={!policy || archiveLoading} onClick={() => setArchiveReload(value => value + 1)}><RefreshCw className="h-4 w-4" />Refresh archive</Button></div>
          {archiveError && <div className="mt-3"><ErrorPanel error={archiveError} retry={() => setArchiveReload(value => value + 1)} /></div>}
          {archiveLoading ? <div role="status" className="mt-4 h-24 animate-pulse rounded-lg bg-primary/5"><span className="sr-only">Loading archive</span></div> : !archive.length ? <p className="mt-4 rounded-lg bg-gray-50 p-4 text-sm text-gray-500">{policy ? 'No archived documents found for this policy.' : 'Select a policy to inspect its encrypted document history.'}</p> :
            <ul className="mt-4 divide-y divide-gray-200">{archive.map(item => <li key={item.id} className="flex flex-col justify-between gap-3 py-4 sm:flex-row"><div className="min-w-0 text-sm"><p className="break-words font-medium text-gray-900">{item.filename || 'Document file not available'}</p><p className="mt-1 text-gray-600">{templates.find(entry => entry.id === item.templateId)?.label || item.templateId} · version {item.templateVersion} · Request: {item.status}</p><p className="mt-1 text-xs text-gray-500">Created {displayDate(item.createdAt)} · {item.sentAt ? `Provider submission ${displayDate(item.sentAt)}` : 'No provider submission timestamp recorded'}</p><ArchiveDelivery item={item} /><p className="mt-1 break-all font-mono text-xs text-gray-500">SHA-256: {item.sha256 || 'Not available — document preparation may be incomplete.'}</p></div><Button variant="outline" disabled={downloadId !== null || !item.filename || !item.sha256} onClick={() => void download(item)}><Download className="h-4 w-4" />{!item.filename || !item.sha256 ? 'PDF unavailable' : downloadId === String(item.id) ? 'Downloading…' : 'Encrypted PDF'}</Button></li>)}</ul>}
        </div>
      </div>
    </section>
  )
}

function ArchiveDelivery({ item }: { item: ArchivedDocument }) {
  const status = item.deliveryStatus?.toLowerCase().replace(/^email[._]/, '') || ''
  const label = status === 'delivered' ? 'Delivered — provider reported delivery.'
    : ['bounced', 'bounce', 'failed', 'delivery_failed'].includes(status) ? 'Delivery failed / bounced — not delivered.'
    : ['complained', 'complaint'].includes(status) ? 'Complaint reported — review this document before further contact.'
    : `Delivery unconfirmed${item.deliveryStatus ? ` — provider status: ${item.deliveryStatus}` : ' — no delivery event recorded'}. Acceptance is not delivery.`
  return <div className="mt-2 space-y-1 text-xs">
    <p className="text-gray-600">Channel: {item.channel === 'email' ? 'Email' : item.channel === 'whatsapp' ? 'WhatsApp' : 'Not recorded'}</p>
    <p className={['bounced', 'bounce', 'failed', 'delivery_failed', 'complained', 'complaint'].includes(status) ? 'font-medium text-red-700' : 'text-gray-700'}>{label}</p>
    <p className="break-all text-gray-500">Provider ID: {item.providerId || 'Not recorded'}</p>
    <p className="text-gray-500">Delivery updated: {item.deliveryUpdatedAt ? new Date(item.deliveryUpdatedAt).toLocaleString('en-ZA') : 'No update recorded'}</p>
  </div>
}

function ErrorPanel({ error, retry }: { error: PersonalisedDocumentError; retry?: () => void }) {
  return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><p className="font-medium">{error.message}</p>{error.fields.length > 0 && <><p className="mt-2 text-xs font-semibold">Required fields / validation issues</p><ul className="mt-1 list-inside list-disc">{error.fields.map((field, index) => <li key={index} className="break-words">{field}</li>)}</ul></>}{retry && <button type="button" className="mt-2 font-medium underline" onClick={retry}>Retry loading</button>}</div>
}
