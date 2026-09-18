import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { Logo } from '@/components/ui/Logo'
import { getSetupAdminAvailability, setupAdmin, type SetupAdminAvailability } from '@/lib/api'

const EMPTY_FORM = {
  setupKey: '',
  firstName: '',
  lastName: '',
  mobileNo: '',
  email: '',
  password: '',
  passwordConfirmation: '',
}

export default function SetupAdmin() {
  const navigate = useNavigate()
  const [availability, setAvailability] = useState<SetupAdminAvailability | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let active = true
    getSetupAdminAvailability()
      .then((value) => { if (active) setAvailability(value) })
      .catch(() => {
        if (active) setError('Setup availability could not be checked. Please try again later.')
      })
    return () => { active = false }
  }, [])

  const update = (name: keyof typeof EMPTY_FORM, value: string) => {
    setForm((current) => ({ ...current, [name]: value }))
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')

    if (form.password !== form.passwordConfirmation) {
      setError('Passwords do not match.')
      return
    }
    if (!availability?.available) {
      setError('First administrator setup is not available.')
      return
    }

    setLoading(true)
    try {
      await setupAdmin({
        setupKey: form.setupKey,
        firstName: form.firstName,
        lastName: form.lastName,
        mobileNo: form.mobileNo,
        password: form.password,
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
      })
      // Secrets and credentials are held in component state only. Clear them
      // before moving to the normal login flow; no setup token is persisted.
      setForm(EMPTY_FORM)
      navigate('/login', { replace: true, state: { setupComplete: true } })
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : 'Unable to complete setup.'
      setError(message)
      getSetupAdminAvailability().then(setAvailability).catch(() => undefined)
    } finally {
      setLoading(false)
    }
  }

  const unavailableMessage =
    !availability && error
      ? 'Setup status is currently unavailable. Return to sign in and try again later.'
      : availability?.status === 'NOT_CONFIGURED'
      ? 'First administrator setup is disabled until a randomly generated FIRST_ADMIN_SETUP_KEY of at least 32 characters is configured in this deployment’s Replit Secrets.'
      : availability?.status === 'UNAVAILABLE'
        ? 'This one-time setup has expired because an account already exists.'
        : 'Checking whether first administrator setup is available…'

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#080C14] px-6 py-12 text-white">
      <div className="w-full max-w-lg">
        <div className="mb-8 flex items-center justify-between">
          <Logo size={30} textSize="text-sm" tone="light" />
          <Link to="/login" className="text-sm text-white/50 hover:text-white">Back to sign in</Link>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 sm:p-8">
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#0AB3CC]">One-time setup</p>
          <h1 className="text-2xl font-black tracking-tight">Create the first administrator</h1>
          <p className="mt-2 text-sm leading-6 text-white/55">
            This is available only while the CRM has no accounts. Enter your own administrator details and the setup key configured by the deployment owner.
          </p>

          {error && (
            <div className="mt-5 rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-sm text-red-300" role="alert">
              {error}
            </div>
          )}

          {!availability?.available ? (
            <div className="mt-6 rounded-xl border border-white/10 bg-black/20 p-4 text-sm leading-6 text-white/60">
              {unavailableMessage}
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name" value={form.firstName} onChange={(value) => update('firstName', value)} autoComplete="given-name" />
                <Field label="Last name" value={form.lastName} onChange={(value) => update('lastName', value)} autoComplete="family-name" />
              </div>
              <Field label="Mobile number" value={form.mobileNo} onChange={(value) => update('mobileNo', value)} placeholder="0712345678" autoComplete="tel" inputMode="numeric" />
              <Field label="Email (optional)" value={form.email} onChange={(value) => update('email', value)} autoComplete="email" type="email" />
              <Field label="Setup key" value={form.setupKey} onChange={(value) => update('setupKey', value)} autoComplete="off" type={showPassword ? 'text' : 'password'} />
              <div>
                <label className="mb-1.5 block text-xs font-medium uppercase tracking-[0.1em] text-white/50">Password</label>
                <div className="relative">
                  <input
                    required
                    minLength={12}
                    maxLength={128}
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(event) => update('password', event.target.value)}
                    autoComplete="new-password"
                    className="w-full rounded-xl border border-white/10 bg-white/[0.05] px-4 py-3 pr-12 text-sm outline-none focus:border-[#0AB3CC]/50"
                  />
                  <button type="button" onClick={() => setShowPassword((visible) => !visible)} className="absolute right-3 top-1/2 -translate-y-1/2 text-white/45 hover:text-white" aria-label={showPassword ? 'Hide passwords' : 'Show passwords'}>
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-xs text-white/40">Use at least 12 characters.</p>
              </div>
              <Field label="Confirm password" value={form.passwordConfirmation} onChange={(value) => update('passwordConfirmation', value)} autoComplete="new-password" type={showPassword ? 'text' : 'password'} minLength={12} />
              <button type="submit" disabled={loading} className="flex w-full justify-center rounded-xl bg-white py-3 text-sm font-bold text-[#080C14] transition-opacity disabled:opacity-60">
                {loading ? 'Creating administrator…' : 'Create administrator'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  autoComplete,
  inputMode,
  minLength,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  placeholder?: string
  autoComplete?: string
  inputMode?: 'numeric'
  minLength?: number
}) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-medium uppercase tracking-[0.1em] text-white/50">{label}</label>
      <input
        required={label !== 'Email (optional)'}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        minLength={minLength}
        maxLength={label === 'Setup key' ? 512 : label.includes('name') ? 100 : label === 'Mobile number' ? 10 : undefined}
        className="w-full rounded-xl border border-white/10 bg-white/[0.05] px-4 py-3 text-sm outline-none focus:border-[#0AB3CC]/50"
      />
    </div>
  )
}