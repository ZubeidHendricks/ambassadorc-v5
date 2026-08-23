/**
 * UltraMsg WhatsApp Integration
 *
 * Sends WhatsApp messages via UltraMsg (https://ultramsg.com).
 * UltraMsg connects via WhatsApp Web — no Meta template approval required.
 * A regular WhatsApp number is linked once via QR code in the UltraMsg dashboard.
 *
 * Required environment variables:
 *   ULTRAMSG_INSTANCE_ID  — from UltraMsg dashboard (e.g. "instance12345")
 *   ULTRAMSG_TOKEN        — from UltraMsg dashboard settings
 *
 * Optional per-template customisation:
 *   LIFESAVER_AMBASSADOR_LOGIN_URL — ambassador login link
 */

export type UltraMsgTemplate =
  | 'ambassador_invite'
  | 'referrals_received'
  | 'member_signup'

export interface UltraMsgTemplateInfo {
  id: UltraMsgTemplate
  name: string
  description: string
  trigger: string
}

export const ULTRAMSG_TEMPLATES: UltraMsgTemplateInfo[] = [
  {
    id: 'ambassador_invite',
    name: 'Ambassador Programme Information',
    description: 'Explain the invitation-only activation rewards to an existing invited ambassador',
    trigger: 'Send after operations has created an invited ambassador account',
  },
  {
    id: 'referrals_received',
    name: 'Referrals Received',
    description: 'Confirm a referral batch without promising payment on submission',
    trigger: 'Send when an ambassador submits a referral batch',
  },
  {
    id: 'member_signup',
    name: 'Legacy Member Sign-Up Notice',
    description: 'Explain that direct member sign-up intake is closed',
    trigger: 'Manual notice for historical member-signup enquiries only',
  },
]

// ── Message builders ─────────────────────────────────────────────────────────

function buildAmbassadorInvite(name?: string): string {
  const loginUrl =
    process.env.LIFESAVER_AMBASSADOR_LOGIN_URL ?? 'http://lifesaverambassador.com/login'
  const greeting = name ? `Hi ${name},\n\n` : ''
  return `${greeting}*LIFESAVER — Ambassador Programme*

The programme is invitation-only. If operations has created your ambassador account, you can submit referrals through the portal.

Submitting a referral does not create a payment.

• Earn R100 only when an explicitly attributed policy successfully activates.
• Receive one R1,000 monthly bonus when you reach 11 or more successful activations in a calendar month.

👉 Ambassador Login: ${loginUrl}`
}

function buildReferralsReceived(name?: string): string {
  const loginUrl =
    process.env.LIFESAVER_AMBASSADOR_LOGIN_URL ?? 'http://lifesaverambassador.com/login'
  const greeting = name ? `Hi ${name},\n\n` : ''
  return `${greeting}*LIFESAVER — Referrals Received* ✅

We have received your referral batch.
Submitting referrals does not create a payment.

• Earn R100 only when an explicitly attributed policy successfully activates.
• Receive one R1,000 monthly bonus when you reach 11 or more successful activations in a calendar month.

👉 Ambassador Login: ${loginUrl}`
}

function buildMemberSignup(name?: string): string {
  const loginUrl =
    process.env.LIFESAVER_AMBASSADOR_LOGIN_URL ?? 'http://lifesaverambassador.com/login'
  const greeting = name ? `Hi ${name},\n\n` : ''
  return `${greeting}*LIFESAVER — Direct Member Sign-Up Intake Is Closed*

New ambassador referrals must be submitted through the referral-batch flow in the portal.
Historical member-signup records remain available, but no payment is earned from a direct member-signup submission.

• Earn R100 only when an explicitly attributed policy successfully activates.
• Receive one R1,000 monthly bonus when you reach 11 or more successful activations in a calendar month.

👉 Ambassador Login: ${loginUrl}`
}

export function buildTemplateBody(
  template: UltraMsgTemplate,
  name?: string
): string {
  switch (template) {
    case 'ambassador_invite':
      return buildAmbassadorInvite(name)
    case 'referrals_received':
      return buildReferralsReceived(name)
    case 'member_signup':
      return buildMemberSignup(name)
  }
}

// ── Phone normalisation ──────────────────────────────────────────────────────

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  // 0xx SA numbers → 27xx
  if (digits.startsWith('0') && digits.length === 10) {
    return '27' + digits.slice(1)
  }
  // Already international
  if (digits.startsWith('27') && digits.length === 11) return digits
  return digits
}

// ── Send ─────────────────────────────────────────────────────────────────────

export interface UltraMsgSendResult {
  sent: boolean
  phone: string
  template: UltraMsgTemplate
  configured: boolean
  error?: string
}

export async function sendUltraMsgWhatsApp(
  phone: string,
  template: UltraMsgTemplate,
  name?: string
): Promise<UltraMsgSendResult> {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID
  const token = process.env.ULTRAMSG_TOKEN

  if (!instanceId || !token) {
    return {
      sent: false,
      phone,
      template,
      configured: false,
      error: 'ULTRAMSG_INSTANCE_ID and ULTRAMSG_TOKEN environment variables are not set',
    }
  }

  const to = normalizePhone(phone)
  const body = buildTemplateBody(template, name)

  const url = `https://api.ultramsg.com/${instanceId}/messages/chat`

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, to, body }).toString(),
  })

  const data: any = await res.json().catch(() => ({}))

  if (!res.ok || data?.sent === 'false' || data?.error) {
    throw new Error(
      data?.error ?? `UltraMsg returned HTTP ${res.status}`
    )
  }

  return { sent: true, phone: to, template, configured: true }
}

// ── Document send ────────────────────────────────────────────────────────────

export interface UltraMsgDocumentResult {
  sent: boolean
  phone: string
  configured: boolean
  error?: string
}

/**
 * Sends a PDF (or other document) as a WhatsApp attachment via UltraMsg's
 * /messages/document endpoint. The file is passed as base64.
 */
export async function sendUltraMsgDocument(
  phone: string,
  filename: string,
  fileBuffer: Buffer,
  caption?: string
): Promise<UltraMsgDocumentResult> {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID
  const token = process.env.ULTRAMSG_TOKEN

  if (!instanceId || !token) {
    return {
      sent: false,
      phone,
      configured: false,
      error: 'WhatsApp is not configured (ULTRAMSG_INSTANCE_ID and ULTRAMSG_TOKEN are not set).',
    }
  }

  const to = normalizePhone(phone)
  const url = `https://api.ultramsg.com/${instanceId}/messages/document`

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token,
        to,
        filename,
        document: fileBuffer.toString('base64'),
        ...(caption ? { caption } : {}),
      }).toString(),
    })

    const data: any = await res.json().catch(() => ({}))

    if (!res.ok || data?.sent === 'false' || data?.error) {
      const detail =
        typeof data?.error === 'string' ? data.error : JSON.stringify(data?.error ?? `HTTP ${res.status}`)
      return { sent: false, phone: to, configured: true, error: `UltraMsg send failed: ${detail}` }
    }

    return { sent: true, phone: to, configured: true }
  } catch (err) {
    // Network/transport failure — never throw, so callers can audit the attempt
    const detail = err instanceof Error ? err.message : String(err)
    return { sent: false, phone: to, configured: true, error: `UltraMsg transport error: ${detail}` }
  }
}

// ── Status ───────────────────────────────────────────────────────────────────

export function getUltraMsgStatus(): {
  configured: boolean
  instanceId: string | null
} {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID
  const token = process.env.ULTRAMSG_TOKEN
  return {
    configured: !!(instanceId && token),
    instanceId: instanceId ?? null,
  }
}

// ── Message History ──────────────────────────────────────────────────────────

export interface UltraMsgMessage {
  id: string
  type: string
  chatId: string
  from: string
  to: string
  body: string
  time: number
  status: string
  ack: string
}

export async function fetchUltraMsgMessages(
  status: 'all' | 'queue' | 'sent' | 'unsent' | 'invalid' | 'expired' = 'sent',
  page = 1,
  limit = 100
): Promise<UltraMsgMessage[]> {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID
  const token = process.env.ULTRAMSG_TOKEN

  if (!instanceId || !token) return []

  const params = new URLSearchParams({
    token,
    page: String(page),
    limit: String(limit),
    ...(status !== 'all' ? { status } : {}),
  })

  const url = `https://api.ultramsg.com/${instanceId}/messages?${params}`
  const res = await fetch(url)

  if (!res.ok) throw new Error(`UltraMsg messages API returned HTTP ${res.status}`)

  const data: any = await res.json()

  // UltraMsg returns { messages: [...] } or directly an array
  return Array.isArray(data) ? data : (data?.messages ?? [])
}
