import { useEffect, useState } from 'react'
import type { PremiumChange } from '@/lib/api'
import {
  type NativePolicy, searchNativeActivePolicies, requestNativePremiumChange,
  decideNativePremiumChange, retryNativePremiumNotice,
} from '@/lib/policyPremium'

const rand = (amount: number) => `R ${amount.toFixed(2)}`

export default function PolicyPremiumPanel({ changes, refresh }: {
  changes: PremiumChange[]; refresh: () => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const [policies, setPolicies] = useState<NativePolicy[]>([])
  const [selected, setSelected] = useState<NativePolicy | null>(null)
  const [newAmount, setNewAmount] = useState('')
  const [reason, setReason] = useState('')
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      searchNativeActivePolicies(search).then(rows => {
        if (live) setPolicies(rows)
      }).catch(err => {
        if (live) setError(err instanceof Error ? err.message : 'Policy search failed.')
      })
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [search])

  async function execute(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError(''); setMessage('')
    try {
      await action()
      await refresh()
      setMessage(success)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed.')
    } finally { setBusy(false) }
  }

  const native = changes.filter(change => change.source === 'native' && change.policyId)
  return (
    <div className="space-y-5 rounded-xl border border-[#cdd9e6] bg-white p-5">
      <div>
        <h2 className="font-semibold text-[#182b44]">Individual policy premium adjustment</h2>
        <p className="mt-1 text-sm text-slate-600">
          This changes one ACTIVE native policy, not the product catalogue price. Search and select the exact policy.
          Future-dated requests remain pending: an admin must return to approve them on or after the effective date.
          No automatic scheduler is configured.
        </p>
      </div>
      <label className="block text-sm font-medium">Search active native policies (number or client name)
        <input className="mt-1 w-full rounded-lg border p-2" value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <div className="max-h-40 overflow-y-auto rounded-lg border">
        {policies.map(policy => (
          <button type="button" key={policy.id} onClick={() => { setSelected(policy); setError(''); setMessage('') }}
            className={`block w-full border-b px-3 py-2 text-left text-sm hover:bg-blue-50 ${selected?.id === policy.id ? 'bg-blue-50 font-semibold' : ''}`}>
            {policy.policyNumber} · {policy.clientName} · {policy.productName} · {rand(policy.premiumAmount)}
          </button>
        ))}
        {!policies.length && <p className="p-3 text-sm text-slate-500">No ACTIVE native policies found.</p>}
      </div>
      {selected && <form className="space-y-3" onSubmit={event => {
        event.preventDefault()
        void execute(async () => {
          await requestNativePremiumChange(selected.id, selected.premiumAmount, Number(newAmount), reason.trim(), date)
          setSelected(null); setNewAmount(''); setReason(''); setDate('')
        }, 'Request created. Review it below; approval and notice require separate explicit confirmation.')
      }}>
        <p className="text-sm">Selected: <strong>{selected.policyNumber}</strong> · Current policy premium: <strong>{rand(selected.premiumAmount)}</strong> (verified again by server)</p>
        <label className="block text-sm">New monthly policy premium (R)
          <input className="mt-1 w-full rounded-lg border p-2" type="number" step="0.01" min="0.01" required value={newAmount} onChange={event => setNewAmount(event.target.value)} />
        </label>
        <label className="block text-sm">Reason
          <textarea className="mt-1 w-full rounded-lg border p-2" required maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} />
        </label>
        <label className="block text-sm">Effective date
          <input className="mt-1 w-full rounded-lg border p-2" type="date" required value={date} onChange={event => setDate(event.target.value)} />
        </label>
        <button disabled={busy} className="rounded-lg bg-[#185ca8] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Request policy change</button>
      </form>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="text-sm text-green-700">{message}</p>}
      <h3 className="font-semibold text-[#182b44]">Native policy requests and notice status</h3>
      <p className="text-xs text-slate-600">Gateway acceptance is not delivery. An uncertain notice outcome must be reconciled with the provider before another attempt.</p>
      {!native.length && <p className="text-sm text-slate-500">No native policy requests on this page.</p>}
      {native.map(change => {
        const future = change.effectiveDate?.slice(0, 10) > new Date().toISOString().slice(0, 10)
        return <div key={change.id} className="rounded-lg border p-3 text-sm">
          <strong>{change.policyNumber}</strong> · {rand(Number(change.currentAmount))} → {rand(Number(change.newAmount))}
          <p>Effective {change.effectiveDate?.slice(0, 10)} · {change.status} · Notice: {change.noticeStatus ?? 'NOT_SENT'}</p>
          {change.noticeAttemptedAt && <p>Attempted: {new Date(change.noticeAttemptedAt).toLocaleString('en-ZA')}</p>}
          {change.noticeProviderId && <p>Gateway request ID: {change.noticeProviderId} (not proof of delivery)</p>}
          {change.reason && <p>Reason: {change.reason}</p>}
          {change.noticeError && <p className="text-amber-800">{change.noticeError}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {change.status === 'pending' && <>
              <button type="button" disabled={busy || future} className="rounded bg-[#185ca8] px-3 py-1 text-white disabled:opacity-50"
                onClick={() => {
                  if (window.confirm(`Approve policy ${change.policyNumber}: ${rand(Number(change.currentAmount))} to ${rand(Number(change.newAmount))} effective ${change.effectiveDate?.slice(0, 10)}? This applies the premium now and automatically generates and attempts to send the statutory PDF notice via WhatsApp.`))
                    void execute(() => decideNativePremiumChange(change.id, 'APPROVED'), 'Policy approved. Review the persisted notice status below; gateway acceptance is not delivery.')
                }}>Confirm approval + send notice</button>
              {future && <span className="text-amber-800">Not due yet; return on the effective date to confirm.</span>}
              <button type="button" disabled={busy} className="rounded border px-3 py-1" onClick={() => {
                if (window.confirm('Reject this policy premium request?')) void execute(() => decideNativePremiumChange(change.id, 'REJECTED'), 'Request rejected.')
              }}>Reject</button>
            </>}
            {change.status === 'approved' && ['FAILED', 'NOT_SENT'].includes(change.noticeStatus ?? '') &&
              <button type="button" disabled={busy} className="rounded border px-3 py-1" onClick={() => {
                if (window.confirm('Retry the notice? Only do this if no gateway acceptance was recorded.'))
                  void execute(() => retryNativePremiumNotice(change.id), 'Notice attempt completed. Review its status below.')
              }}>Retry notice</button>}
          </div>
        </div>
      })}
    </div>
  )
}