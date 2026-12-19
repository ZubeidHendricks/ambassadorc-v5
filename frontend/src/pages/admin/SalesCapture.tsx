import { ClipboardCheck, Edit3, Send, ShieldCheck, UserCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Product, SaleAgentOption } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { ReactNode } from 'react'

export type CaptureForm = {
  clientFirstName: string
  clientSurname: string
  clientId: string
  clientMobile: string
  clientAddress: string
  clientPersal: string
  clientDepartment: string
  clientFirstDebitDate: string
  dependants: string
  validationAgentName: string
  productId: string
  collectionMethod: 'PERSAL' | 'DEBIT_ORDER'
  /** App user id of the agent the sale is credited to */
  assignedAgentId: string
}

export type Validation = { id: boolean; mobile: boolean; spelling: boolean }

const fields: Array<{ key: keyof CaptureForm; label: string; type?: string; area?: boolean }> = [
  { key: 'clientFirstName', label: 'Client first name' },
  { key: 'clientSurname', label: 'Client surname' },
  { key: 'clientId', label: 'Client ID' },
  { key: 'clientMobile', label: 'Client mobile number' },
  { key: 'clientAddress', label: 'Client address', area: true },
  { key: 'clientPersal', label: 'Client Persal' },
  { key: 'clientDepartment', label: 'Client department' },
  { key: 'clientFirstDebitDate', label: 'Client first debit date', type: 'date' },
  { key: 'dependants', label: 'Dependants', area: true },
]

const checks: Array<[keyof Validation, string]> = [
  ['id', 'Validate 13 digit ID'],
  ['mobile', 'Validate 10 digit mobile number'],
  ['spelling', 'Check spelling and address'],
]

interface SalesCaptureProps {
  form: CaptureForm
  products: Product[]
  validation: Validation
  stage: 'capture' | 'validation' | 'qa-bay'
  status: string
  message: string
  capturing: boolean
  attribution: { id: number; name: string | null; contact: string | null } | null
  agents: SaleAgentOption[]
  canAssign: boolean
  currentUser: { id: number; name: string } | null
  onChange: (key: keyof CaptureForm, value: string) => void
  onSubmitSale: () => void
  onEdit: () => void
  onSubmitValidation: () => void
  onClear: () => void
}

export function SalesCapture({
  form, products, validation, stage, status, message, capturing, attribution,
  agents, canAssign, currentUser, onChange, onSubmitSale, onEdit, onSubmitValidation, onClear,
}: SalesCaptureProps) {
  const validCount = Object.values(validation).filter(Boolean).length
  const assignedAgentName = !canAssign
    ? currentUser?.name ?? '—'
    : agents.find(agent => String(agent.id) === form.assignedAgentId)?.name
      ?? (currentUser && String(currentUser.id) === form.assignedAgentId ? currentUser.name : 'Not chosen yet')
  const reviewRows = [
    { label: 'Assigned agent', value: assignedAgentName },
    { label: 'Product', value: products.find(product => String(product.id) === form.productId)?.name || '—' },
    { label: 'Collection method', value: form.collectionMethod === 'PERSAL' ? 'Persal (Q-Link)' : 'Debit Order (Netcash)' },
    ...fields.map(field => ({ label: field.label, value: form[field.key] || '—' })),
  ]

  return (
    <section className="sales-surface min-w-0 overflow-hidden rounded-2xl">
      <header className="border-b border-black/8 bg-[#f8fbfc] px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">Sales Capture</p>
            <h2 className="mt-1 text-xl font-semibold">Client record worksheet</h2>
            <p className="mt-1 text-sm text-gray-500">Capture first. Submit Sale runs the validation checks before review.</p>
          </div>
          <div className="rounded-lg bg-[#e5f3f5] px-3 py-2 text-right text-xs">
            <b className="text-primary">Status {status}</b>
            <span className="ml-2 text-gray-600">{validCount}/3 checks passed</span>
          </div>
        </div>
        {attribution ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-[#91d0d8] bg-[#e5f3f5] px-3 py-2 text-xs text-[#043a54]">
            <b>Referral attribution active</b>
            <span className="min-w-0 break-words">
              Lead #{attribution.id}{attribution.name ? ` · ${attribution.name}` : ''}{attribution.contact ? ` · ${attribution.contact}` : ''}
            </span>
            <button type="button" onClick={onClear} disabled={capturing} className="ml-auto font-semibold underline disabled:opacity-50">
              Clear attribution
            </button>
          </div>
        ) : (
          <p className="mt-4 text-xs text-gray-500">No referral lead is attributed to this sale.</p>
        )}
      </header>

      <fieldset disabled={capturing} aria-busy={capturing} className="grid min-w-0 lg:grid-cols-[1.15fr_.85fr]">
        <legend className="sr-only">Sales capture and validation</legend>
        <div className="min-w-0 border-b border-black/8 p-5 lg:border-r lg:border-b-0">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="productId" label="Product">
              <select id="productId" value={form.productId} onChange={event => onChange('productId', event.target.value)} className="sales-field h-10 w-full px-3">
                <option value="">Select product</option>
                {products.map(product => (
                  <option key={product.id} value={String(product.id)}>{product.name} — {product.premiumAmount != null && product.premiumAmount > 0 ? `R${product.premiumAmount}` : 'Rate not recorded'}</option>
                ))}
              </select>
            </Field>
            <Field id="collection" label="Collection method">
              <select id="collection" value={form.collectionMethod} onChange={event => onChange('collectionMethod', event.target.value)} className="sales-field h-10 w-full px-3">
                <option value="PERSAL">Persal (Q-Link)</option>
                <option value="DEBIT_ORDER">Debit Order (Netcash)</option>
              </select>
            </Field>
            <Field id="assignedAgentId" label="Assign to agent">
              {canAssign ? (
                <select id="assignedAgentId" value={form.assignedAgentId} onChange={event => onChange('assignedAgentId', event.target.value)} className="sales-field h-10 w-full px-3">
                  <option value="">Select agent…</option>
                  {currentUser && !agents.some(agent => agent.id === currentUser.id) && (
                    <option value={String(currentUser.id)}>{currentUser.name} (me)</option>
                  )}
                  {agents.map(agent => (
                    <option key={agent.id} value={String(agent.id)}>{agent.name}{currentUser && agent.id === currentUser.id ? ' (me)' : ''}</option>
                  ))}
                </select>
              ) : (
                <p id="assignedAgentId" className="sales-field flex h-10 w-full items-center px-3 text-sm text-gray-700">
                  {currentUser ? `${currentUser.name} (sales you capture are credited to you)` : 'Credited to you'}
                </p>
              )}
            </Field>
            {fields.map(field => (
              <Field key={field.key} id={field.key} label={field.label}>
                {field.area ? (
                  <textarea
                    id={field.key}
                    rows={field.key === 'dependants' ? 3 : 2}
                    value={form[field.key]}
                    onChange={event => onChange(field.key, event.target.value)}
                    className="sales-field w-full resize-y px-3 py-2"
                    placeholder={field.key === 'dependants' ? 'One dependant per line' : `Enter ${field.label.toLowerCase()}`}
                  />
                ) : (
                  <input
                    id={field.key}
                    type={field.type || 'text'}
                    value={form[field.key]}
                    onChange={event => onChange(field.key, event.target.value)}
                    className="sales-field h-10 w-full px-3"
                    placeholder={field.key === 'clientId' ? '13 digit ID number' : field.key === 'clientMobile' ? '10 digit mobile number' : `Enter ${field.label.toLowerCase()}`}
                  />
                )}
              </Field>
            ))}
          </div>
          <div className="mt-5 flex flex-col gap-4 border-t border-black/10 pt-4 sm:flex-row sm:items-center">
            <Button type="button" onClick={onSubmitSale}><Send className="h-4 w-4" />Submit Sale</Button>
            <div className="grid gap-1 text-xs">
              {checks.map(([key, text]) => (
                <p key={key} className={cn('flex items-center gap-2', validation[key] ? 'text-emerald-700' : 'text-amber-700')}>
                  <ClipboardCheck className="h-3.5 w-3.5" />{text}
                </p>
              ))}
            </div>
          </div>
        </div>

        <aside className="min-w-0 bg-[#fbfbfb]">
          <div className="border-b border-black/8 p-5">
            <div className="flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-primary" />
              <h3 className="font-semibold">Validation review</h3>
            </div>
            <p role="status" aria-live="polite" className="mt-2 text-sm text-gray-600">{message}</p>
          </div>
          <dl className="divide-y divide-black/6 p-5 text-sm">
            {reviewRows.map(row => (
              <div key={row.label} className="grid grid-cols-[125px_minmax(0,1fr)] gap-3 py-2">
                <dt className="font-semibold text-gray-600">{row.label}</dt>
                <dd className="min-w-0 whitespace-pre-wrap break-words">{row.value}</dd>
              </div>
            ))}
          </dl>
          <div className="border-t border-black/8 p-5">
            <Field id="validationAgentName" label="Validation Agent Name">
              <input id="validationAgentName" value={form.validationAgentName} onChange={event => onChange('validationAgentName', event.target.value)} className="sales-field h-10 w-full px-3" placeholder="Validation Agent Name" />
            </Field>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" onClick={onEdit} disabled={stage === 'capture'}>
                <Edit3 className="h-4 w-4" />Edit
              </Button>
              <Button type="button" variant="success" onClick={onSubmitValidation} disabled={stage !== 'validation' || capturing}>
                <ShieldCheck className="h-4 w-4" />{capturing ? 'Saving…' : 'Submit Validation'}
              </Button>
            </div>
          </div>
        </aside>
      </fieldset>
    </section>
  )
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-gray-700">{label}</label>
      {children}
    </div>
  )
}