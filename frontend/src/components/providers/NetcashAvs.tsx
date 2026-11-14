import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { getAvsPreflight, verifyAvs, type AvsPreflight, type AvsResult } from '@/lib/api'

const confirmations = {
  serviceEnabledConfirmed: 'I confirmed Risk Reports and real-time AVS are enabled for this merchant.',
  bankSupportConfirmed: 'I confirmed this account’s bank supports real-time AVS with Netcash.',
  consentConfirmed: 'I have the account holder’s consent and authority to submit these details.',
  chargeAccepted: 'I confirmed the charge below with Netcash and authorise this one paid enquiry, even if results are unavailable.',
}
const emptyConfirmations = { serviceEnabledConfirmed: false, bankSupportConfirmed: false, consentConfirmed: false, chargeAccepted: false }
const checkLabels: Record<string, string> = {
  accountExists: 'Account existence', accountActive: 'Account active',
  ownershipIdMatch: 'Ownership / SA ID match', surnameMatch: 'Surname match',
  acceptsDebits: 'Accepts debits', acceptsCredits: 'Accepts credits',
}

export default function NetcashAvs() {
  const [preflight, setPreflight] = useState<AvsPreflight | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AvsResult | null>(null)
  const [confirm, setConfirm] = useState(emptyConfirmations)
  const [fields, setFields] = useState({ bank: '', accountNumber: '', branchCode: '', accountType: 'Savings',
    enquiryName: '', idNumber: '', accountReference: '', chargeZar: '', confirmationReference: '' })
  const load = () => getAvsPreflight().then(setPreflight).catch(e => setError(e.message))
  useEffect(() => { void load() }, [])
  const edit = (name: keyof typeof fields, value: string) => {
    setFields(p => ({ ...p, [name]: value })); setResult(null); setConfirm(emptyConfirmations)
  }
  const paused = !!preflight && preflight.blockedUntil > Date.now()
  const ready = preflight?.configured && preflight.credentialConfigured && !paused &&
    Object.values(confirm).every(Boolean) && Object.values(fields).every(v => v.trim())

  return <section className="mt-4 space-y-3 border-t pt-4 text-sm" aria-label="Account ownership verification">
    <h3 className="font-semibold">Account ownership verification (AVS)</h3>
    <p className="text-xs text-gray-600">Separate from CDV bank-format checks. A CDV pass does not confirm existence, active status or ownership. Consumer SA ID enquiries only. Collection submissions remain disabled.</p>
    {!preflight ? <Button variant="outline" size="sm" onClick={() => void load()}>Load AVS readiness</Button> : <>
      <p className="text-xs">{preflight.serviceEnablement} {preflight.charges}</p>
      <a className="text-xs underline" href={preflight.source} target="_blank" rel="noreferrer">Netcash bank support and AVS documentation</a>
      {(!preflight.configured || !preflight.credentialConfigured) && <p role="status" className="text-amber-800 text-xs">
        AVS is blocked until Netcash is configured and NETCASH_RISK_REPORTS_SERVICE_KEY is stored in Replit Secrets. Do not enter service keys here.
      </p>}
      {paused && <p role="status" className="text-amber-800 text-xs">Enquiries paused until {new Date(preflight.blockedUntil).toLocaleTimeString()}. Check the previous outcome in Netcash before retrying.</p>}
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>Refresh readiness (no provider call)</Button>
    </>}
    <form className="space-y-3" onSubmit={async e => {
      e.preventDefault()
      if (!ready || busy) return
      setBusy(true); setError(''); setResult(null)
      try {
        setResult(await verifyAvs({ ...fields, ...confirm, chargeZar: Number(fields.chargeZar) }))
      } catch (e) { setError(e instanceof Error ? e.message : 'AVS unavailable') }
      finally { setBusy(false); setConfirm(emptyConfirmations); await load() }
    }}>
      <fieldset disabled={busy} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-xs">Bank<select required value={fields.bank} onChange={e => edit('bank', e.target.value)} className="w-full rounded border p-2">
          <option value="">Choose a supported bank</option>
          {preflight?.supportedBanks.map(bank => <option key={bank}>{bank}</option>)}
        </select></label>
        <label className="text-xs">Account type<select value={fields.accountType} onChange={e => edit('accountType', e.target.value)} className="w-full rounded border p-2">
          {['Current', 'Savings', 'Transmission'].map(type => <option key={type}>{type}</option>)}
        </select></label>
        {([
          ['accountNumber', 'Account number', '[0-9]{4,11}'],
          ['branchCode', 'Branch code (6 digits)', '[0-9]{6}'],
          ['enquiryName', 'Account holder name', undefined],
          ['idNumber', 'SA identity number', '[0-9]{13}'],
          ['accountReference', 'Enquiry reference (letters, digits, hyphens)', '[A-Za-z0-9\\-]{1,58}'],
          ['confirmationReference', 'Netcash confirmation / tariff reference', undefined],
        ] as const).map(([key, label, pattern]) => <label key={key} className="text-xs">{label}
          <input required autoComplete="off" pattern={pattern} maxLength={key === 'enquiryName' ? 100 : key === 'confirmationReference' ? 120 : 58}
            minLength={key === 'enquiryName' || key === 'confirmationReference' ? 3 : undefined}
            value={fields[key]} onChange={e => edit(key, e.target.value)} className="w-full rounded border p-2" />
        </label>)}
        <label className="text-xs">Confirmed charge per enquiry (ZAR, including VAT)
          <input required type="number" min="0" max="10000" step="0.01" value={fields.chargeZar}
            onChange={e => edit('chargeZar', e.target.value)} className="w-full rounded border p-2" />
        </label>
        <p className="text-xs text-gray-600 sm:col-span-2">Standard Bank 11-digit accounts require branch 051001. Unsupported banks are blocked because Netcash may charge without returning results. Do not include customer details in the tariff reference.</p>
        {Object.entries(confirmations).map(([key, label]) => <label key={key} className="flex items-start gap-2 text-xs sm:col-span-2">
          <input type="checkbox" checked={confirm[key as keyof typeof confirm]} onChange={e => setConfirm(p => ({ ...p, [key]: e.target.checked }))} />
          {label}
        </label>)}
      </fieldset>
      <Button type="submit" size="sm" disabled={!ready || busy}>{busy ? 'Enquiry in progress…' : `Authorise one AVS enquiry${fields.chargeZar ? ` — R${Number(fields.chargeZar).toFixed(2)}` : ''}`}</Button>
    </form>
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-xs text-red-800">{error}</p>}
    {result && <div role="status" className="space-y-2 rounded bg-gray-50 p-3 text-xs">
      <p className="font-semibold">{result.ownershipVerified ? 'Ownership verified by AVS' : 'Ownership not verified'}</p>
      <p>{result.message} Response: {result.responseCode}</p>
      <dl>{Object.entries(result.checks).map(([key, value]) => <div key={key} className="flex justify-between gap-2 py-1">
        <dt>{checkLabels[key] || key}</dt><dd>{value === 'confirmed' ? 'Confirmed' : value === 'not_confirmed' ? 'Not confirmed' : 'Unavailable / not applicable'}</dd>
      </div>)}</dl>
      <p>No collection or payment has been submitted.</p>
    </div>}
  </section>
}
