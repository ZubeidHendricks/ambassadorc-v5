import { useState, useEffect } from 'react'
import { FileText, Download, Mail, MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { DataTable, type Column } from '@/components/ui/data-table'
import {
  getClients,
  downloadWelcomePackPdf,
  downloadInterimCommsPdf,
  type WelcomePack,
  type Client,
} from '@/lib/api'

type ListedPack = WelcomePack & { deliveryUnverified?: boolean; source?: string }
type EligiblePolicy = { id: number; policyNumber: string }

async function documentsRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/documents${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const json = await response.json()
  if (!response.ok || !json.success) throw new Error(json.error || `Request failed (${response.status})`)
  return json.data as T
}

export default function Documents() {
  const [packs, setPacks] = useState<ListedPack[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [policies, setPolicies] = useState<EligiblePolicy[]>([])
  const [selectedClient, setSelectedClient] = useState('')
  const [selectedPolicy, setSelectedPolicy] = useState('')
  const [generating, setGenerating] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [preparationStatus, setPreparationStatus] = useState('')
  const [gatewayReady, setGatewayReady] = useState(false)
  const [showSyncedHistory, setShowSyncedHistory] = useState(false)
  const [downloadingId, setDownloadingId] = useState<number | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [sendStatus, setSendStatus] = useState('')
  // Interim comms form state
  const [commsClient, setCommsClient] = useState('')
  const [commsSubject, setCommsSubject] = useState('')
  const [commsBody, setCommsBody] = useState('')
  const [commsBusy, setCommsBusy] = useState(false)
  const [commsError, setCommsError] = useState('')
  const [commsDone, setCommsDone] = useState('')

  const handleDownloadPdf = async (r: WelcomePack) => {
    setDownloadError('')
    setDownloadingId(r.id)
    try {
      if ((r as ListedPack).source === 'sync') {
        const response = await fetch(`/api/documents/welcome-pack/${r.id}/pdf?source=sync`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}` },
        })
        if (!response.ok) throw new Error(`PDF download failed (${response.status}).`)
        const url = URL.createObjectURL(await response.blob())
        const link = document.createElement('a')
        link.href = url
        link.download = `WelcomePack_${r.id}.pdf`
        link.click()
        URL.revokeObjectURL(url)
      } else {
        await downloadWelcomePackPdf(r.id, r.clientName)
      }
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : 'Failed to download PDF.')
    } finally {
      setDownloadingId(null)
    }
  }

  const refreshPacks = async (sync = showSyncedHistory) => {
    const result = await documentsRequest<{ documents: ListedPack[] }>(`/welcome-pack?limit=100${sync ? '&source=sync' : ''}`)
    setPacks(result.documents)
  }

  const handleSendWhatsApp = async (r: ListedPack) => {
    if (!window.confirm(`Send welcome pack to ${r.clientName} via WhatsApp? This contacts the client now. Provider acceptance does not confirm delivery.`)) return
    setDownloadError('')
    setSendStatus('')
    setSendingId(r.id)
    try {
      const result = await documentsRequest<{ phone: string }>(`/welcome-pack/${r.id}/send-whatsapp`, 'POST', { confirm: true })
      setSendStatus(`Provider accepted the welcome pack for ${r.clientName} (${result.phone}); delivery is not confirmed.`)
      await refreshPacks()
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : 'Failed to send via WhatsApp.')
    } finally {
      setSendingId(null)
    }
  }

  const handleInterimCommsWhatsApp = async () => {
    if (!commsClient || !commsSubject.trim() || !commsBody.trim()) return
    if (!window.confirm(`Send "${commsSubject.trim()}" via WhatsApp now? This contacts the selected client. Provider acceptance does not confirm delivery.`)) return
    setCommsBusy(true)
    setCommsError('')
    setCommsDone('')
    try {
      const result = await documentsRequest<{ phone: string }>('/interim-comms/send-whatsapp', 'POST', {
        clientId: Number(commsClient),
        subject: commsSubject.trim(),
        body: commsBody.trim(),
        confirm: true,
      })
      setCommsDone(`Provider accepted the letter for ${result.phone}; delivery is not confirmed.`)
      setCommsSubject('')
      setCommsBody('')
    } catch (e) {
      setCommsError(e instanceof Error ? e.message : 'Failed to send via WhatsApp.')
    } finally {
      setCommsBusy(false)
    }
  }

  const handleInterimComms = async () => {
    if (!commsClient || !commsSubject.trim() || !commsBody.trim()) return
    setCommsBusy(true)
    setCommsError('')
    setCommsDone('')
    try {
      const client = clients.find((c) => String(c.id) === commsClient)
      await downloadInterimCommsPdf(
        { clientId: Number(commsClient), subject: commsSubject.trim(), body: commsBody.trim() },
        client ? `${client.firstName}_${client.lastName}` : undefined
      )
      setCommsDone('PDF letter generated and downloaded.')
      setCommsSubject('')
      setCommsBody('')
    } catch (e) {
      setCommsError(e instanceof Error ? e.message : 'Failed to generate the letter.')
    } finally {
      setCommsBusy(false)
    }
  }

  useEffect(() => {
    documentsRequest<{ whatsappConfigured: boolean }>('/welcome-pack/readiness')
      .then((r) => setGatewayReady(r.whatsappConfigured))
      .catch((e) => setDownloadError(e instanceof Error ? e.message : 'Failed to check gateway readiness.'))
    getClients(undefined, 1, 100).then((r) => setClients(r.data)).catch((e) => setDownloadError(e instanceof Error ? e.message : 'Failed to load clients.'))
  }, [])

  useEffect(() => {
    refreshPacks(showSyncedHistory).catch((e) => setDownloadError(e instanceof Error ? e.message : 'Failed to load welcome packs.'))
  }, [showSyncedHistory])

  useEffect(() => {
    setSelectedPolicy('')
    setPolicies([])
    if (selectedClient) documentsRequest<EligiblePolicy[]>(`/welcome-pack/eligible-policies?clientId=${Number(selectedClient)}`)
      .then(setPolicies)
      .catch((e) => setDownloadError(e instanceof Error ? e.message : 'Failed to load client policies.'))
  }, [selectedClient])

  const handleGenerate = async () => {
    if (!selectedClient || !selectedPolicy) return
    setGenerating(true)
    setDownloadError('')
    try {
      await documentsRequest('/welcome-pack', 'POST', {
        clientId: Number(selectedClient),
        policyId: Number(selectedPolicy),
        type: 'PDF',
      })
      await refreshPacks()
      setSendStatus('Welcome pack generated. No message sent.')
      setSelectedClient('')
      setSelectedPolicy('')
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : 'Failed to generate welcome pack.')
    } finally {
      setGenerating(false)
    }
  }

  const handlePrepareDaily = async () => {
    setPreparing(true)
    setPreparationStatus('')
    try {
      const result = await documentsRequest<{ examined: number; generated: number; alreadyExists: number; errors: string[]; limit: number }>('/welcome-pack/prepare-daily', 'POST')
      setPreparationStatus(`Examined ${result.examined} of up to ${result.limit} eligible policies; generated ${result.generated}, concurrently existing ${result.alreadyExists}. No messages sent.${result.errors.length ? ` Errors: ${result.errors.join('; ')}` : ''}`)
      await refreshPacks()
    } catch (e) {
      setPreparationStatus(e instanceof Error ? e.message : 'Preparation failed.')
    } finally {
      setPreparing(false)
    }
  }

  const columns: Column<ListedPack>[] = [
    {
      key: 'clientName',
      header: 'Client',
      render: (r) => <span className="font-medium text-gray-900">{r.clientName}</span>,
    },
    { key: 'productName', header: 'Product' },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <span><StatusBadge status={r.status} />{r.deliveryUnverified && <span className="ml-2 text-xs text-amber-700">Delivery unverified (historical)</span>}{r.status.toLowerCase() === 'sent' && !r.deliveryUnverified && <span className="ml-2 text-xs text-gray-500">Provider accepted; delivery unconfirmed</span>}{r.status.toLowerCase() === 'queued' && <span className="ml-2 text-xs text-amber-700">Reconcile before retry</span>}</span>,
    },
    {
      key: 'sentAt',
      header: 'Sent',
      render: (r) => r.sentAt ? new Date(r.sentAt).toLocaleDateString('en-ZA') : '-',
    },
    {
      key: 'viewedAt',
      header: 'Viewed',
      render: (r) => r.viewedAt ? new Date(r.viewedAt).toLocaleDateString('en-ZA') : '-',
    },
    {
      key: 'signedAt',
      header: 'Signed',
      render: (r) => r.signedAt ? new Date(r.signedAt).toLocaleDateString('en-ZA') : '-',
    },
    {
      key: 'actions',
      header: '',
      sortable: false,
      render: (r) => (
        <div className="flex items-center gap-1">
          {r.downloadUrl && (
            <a
              href={r.downloadUrl}
              onClick={(e) => e.stopPropagation()}
              className="rounded-lg p-1.5 text-primary hover:bg-primary/10"
              title="Download"
            >
              <Download className="h-4 w-4" />
            </a>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleDownloadPdf(r)
            }}
            disabled={downloadingId === r.id}
            className="rounded-lg p-1.5 text-primary hover:bg-primary/10 disabled:opacity-40"
            title="Download PDF"
          >
            <FileText className="h-4 w-4" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleSendWhatsApp(r)
            }}
            disabled={sendingId !== null || !gatewayReady || r.source === 'sync' || r.status.toLowerCase() !== 'generated'}
            className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 disabled:opacity-40"
            title={!gatewayReady ? 'WhatsApp gateway not configured' : 'Send via WhatsApp (requires confirmation)'}
          >
            <MessageCircle className="h-4 w-4" />
          </button>
        </div>
      ),
    },
  ]

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Welcome Packs</h1>
        <p className="mt-1 text-sm text-gray-500">
          Generating a PDF does not contact the client. Sending is a separate, confirmed action.
        </p>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <h2 className="font-semibold">Daily welcome-pack preparation (operator-run)</h2>
        <p className="my-2 text-sm text-gray-600">Prepare up to 50 active policies without packs per click. Not scheduled automatically; no SMS, links, or WhatsApp messages are sent.</p>
        <Button disabled={preparing} onClick={handlePrepareDaily}>{preparing ? 'Preparing...' : 'Prepare daily welcome packs'}</Button>
        {preparationStatus && <p className="mt-2 text-sm text-gray-700">{preparationStatus}</p>}
      </div>
      <p className="text-sm text-gray-600">WhatsApp gateway: {gatewayReady ? 'Configured (availability and delivery not guaranteed)' : 'Not configured — sending unavailable'}. Historical “sent” entries without a success audit are delivery unverified.</p>

      {/* Generate Section */}
      <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2 text-gray-900">
          <FileText className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Generate Welcome Pack</h2>
        </div>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1 block text-sm font-medium text-gray-700">Client</label>
            <select
              value={selectedClient}
              onChange={(e) => setSelectedClient(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="">Select client...</option>
              {clients.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.firstName} {c.lastName} ({c.idNumber})
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-sm font-medium text-gray-700">Client policy</label>
            <select
              value={selectedPolicy}
              onChange={(e) => setSelectedPolicy(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="">Select policy...</option>
              {policies.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                  {p.policyNumber}
                  </option>
                ))}
            </select>
          </div>
          <Button
            onClick={handleGenerate}
            disabled={!selectedClient || !selectedPolicy || generating}
          >
            {generating ? 'Generating...' : 'Generate'}
          </Button>
        </div>
      </div>

      {downloadError && (
        <p className="text-sm text-red-600">{downloadError}</p>
      )}
      {sendStatus && (
        <p className="text-sm text-emerald-600">{sendStatus}</p>
      )}

      {/* Interim Communication */}
      <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2 text-gray-900">
          <Mail className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Interim Communication (PDF Letter)</h2>
        </div>
        <p className="mt-1 text-sm text-gray-500">
          Generate a branded PDF for manual handling, or separately send it through the gateway after confirmation. A PDF download does not contact the client.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Client</label>
            <select
              value={commsClient}
              onChange={(e) => setCommsClient(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="">Select client...</option>
              {clients.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.firstName} {c.lastName} ({c.idNumber})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Subject</label>
            <input
              type="text"
              value={commsSubject}
              maxLength={200}
              onChange={(e) => setCommsSubject(e.target.value)}
              placeholder="e.g. Update on your policy servicing"
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-sm font-medium text-gray-700">Message body</label>
            <textarea
              value={commsBody}
              onChange={(e) => setCommsBody(e.target.value)}
              rows={5}
              placeholder="Write the letter content here. Separate paragraphs with a blank line."
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            onClick={handleInterimComms}
            disabled={!commsClient || !commsSubject.trim() || !commsBody.trim() || commsBusy}
          >
            <FileText className="h-4 w-4" />
            {commsBusy ? 'Working...' : 'Generate PDF Letter'}
          </Button>
          <Button
            variant="outline"
            onClick={handleInterimCommsWhatsApp}
            disabled={!gatewayReady || !commsClient || !commsSubject.trim() || !commsBody.trim() || commsBusy}
          >
            <MessageCircle className="h-4 w-4" />
            {commsBusy ? 'Working...' : 'Send via WhatsApp'}
          </Button>
          {commsError && <span className="text-sm text-red-600">{commsError}</span>}
          {commsDone && <span className="text-sm text-emerald-600">{commsDone}</span>}
        </div>
      </div>

      {/* Packs List */}
      <div className="flex items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={showSyncedHistory} onChange={(e) => setShowSyncedHistory(e.target.checked)} />
          Show historical synced welcome-pack records (delivery unverified)
        </label>
      </div>
      <DataTable
        data={packs}
        columns={columns}
        pageSize={10}
        searchable
        searchPlaceholder="Search documents..."
        searchKeys={['clientName', 'productName']}
      />
    </div>
  )
}
