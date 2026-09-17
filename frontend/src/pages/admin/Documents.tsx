import { useState, useEffect } from 'react'
import { FileText, Download, Eye, Send, Mail, MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { DataTable, type Column } from '@/components/ui/data-table'
import {
  getWelcomePacks,
  generateWelcomePack,
  getClients,
  getProducts,
  downloadWelcomePackPdf,
  downloadInterimCommsPdf,
  sendWelcomePackWhatsApp,
  sendInterimCommsWhatsApp,
  type WelcomePack,
  type Client,
  type Product,
} from '@/lib/api'

export default function Documents() {
  const [packs, setPacks] = useState<WelcomePack[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [selectedClient, setSelectedClient] = useState('')
  const [selectedProduct, setSelectedProduct] = useState('')
  const [generating, setGenerating] = useState(false)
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
      await downloadWelcomePackPdf(r.id, r.clientName)
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : 'Failed to download PDF.')
    } finally {
      setDownloadingId(null)
    }
  }

  const handleSendWhatsApp = async (r: WelcomePack) => {
    setDownloadError('')
    setSendStatus('')
    setSendingId(r.id)
    try {
      const result = await sendWelcomePackWhatsApp(r.id)
      setSendStatus(`Welcome pack sent to ${r.clientName} on WhatsApp (${result.phone}).`)
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : 'Failed to send via WhatsApp.')
    } finally {
      setSendingId(null)
    }
  }

  const handleInterimCommsWhatsApp = async () => {
    if (!commsClient || !commsSubject.trim() || !commsBody.trim()) return
    setCommsBusy(true)
    setCommsError('')
    setCommsDone('')
    try {
      const result = await sendInterimCommsWhatsApp({
        clientId: Number(commsClient),
        subject: commsSubject.trim(),
        body: commsBody.trim(),
      })
      setCommsDone(`Letter sent via WhatsApp to ${result.phone}.`)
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
    getWelcomePacks().then(setPacks).catch(() => {})
    getClients(undefined, 1, 100).then((r) => setClients(r.data)).catch(() => {})
    getProducts(1, 100).then((r) => setProducts(r.data)).catch(() => {})
  }, [])

  const handleGenerate = async () => {
    if (!selectedClient || !selectedProduct) return
    setGenerating(true)
    try {
      const pack = await generateWelcomePack({
        clientId: Number(selectedClient),
        productId: Number(selectedProduct),
      })
      setPacks((prev) => [pack, ...prev])
      setSelectedClient('')
      setSelectedProduct('')
    } catch {
      // handle
    } finally {
      setGenerating(false)
    }
  }

  const columns: Column<WelcomePack>[] = [
    {
      key: 'clientName',
      header: 'Client',
      render: (r) => <span className="font-medium text-gray-900">{r.clientName}</span>,
    },
    { key: 'productName', header: 'Product' },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <StatusBadge status={r.status} />,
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
            disabled={sendingId === r.id}
            className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 disabled:opacity-40"
            title="Send via WhatsApp"
          >
            <MessageCircle className="h-4 w-4" />
          </button>
          <button
            onClick={(e) => e.stopPropagation()}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            title="View"
          >
            <Eye className="h-4 w-4" />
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
          Generate and manage welcome pack documents for clients.
        </p>
      </div>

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
            <label className="mb-1 block text-sm font-medium text-gray-700">Product</label>
            <select
              value={selectedProduct}
              onChange={(e) => setSelectedProduct(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="">Select product...</option>
              {products
                .filter((p) => p.active)
                .map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
            </select>
          </div>
          <Button
            onClick={handleGenerate}
            disabled={!selectedClient || !selectedProduct || generating}
          >
            <Send className="h-4 w-4" />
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
          Generate a branded PDF letter to a client for ad-hoc communications.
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
            disabled={!commsClient || !commsSubject.trim() || !commsBody.trim() || commsBusy}
          >
            <MessageCircle className="h-4 w-4" />
            {commsBusy ? 'Working...' : 'Send via WhatsApp'}
          </Button>
          {commsError && <span className="text-sm text-red-600">{commsError}</span>}
          {commsDone && <span className="text-sm text-emerald-600">{commsDone}</span>}
        </div>
      </div>

      {/* Packs List */}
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
