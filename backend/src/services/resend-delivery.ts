import { Resend } from "resend";

export type EmailAttachment = { filename: string; content: Buffer };
export const emailConfiguration = () => ({
  configured: Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim()),
  webhookConfigured: Boolean(process.env.RESEND_WEBHOOK_SECRET?.trim()),
});
export function resendClient() {
  if (!emailConfiguration().configured) throw new Error("Email is not configured");
  return new Resend(process.env.RESEND_API_KEY);
}
export async function domainStatus(client = resendClient()) {
  const address = process.env.RESEND_FROM_EMAIL?.match(/(?:<)?([^<>\s]+@[^<>\s]+)(?:>)?$/)?.[1];
  if (!address) return { status: "invalid_sender", records: [] };
  const name = address.split("@")[1].toLowerCase();
  try {
    let after: string | undefined;
    do {
      const result = await client.domains.list({ limit: 100, ...(after ? { after } : {}) });
      if (result.error) return { status: "unavailable", records: [] };
      const domain = result.data?.data.find(d => d.name.toLowerCase() === name);
      if (domain) {
        const detail = await client.domains.get(domain.id);
        if (detail.error || !detail.data) return { status: "unavailable", records: [] };
        return { status: detail.data.status, records: detail.data.records };
      }
      after = result.data?.has_more ? result.data.data.at(-1)?.id : undefined;
    } while (after);
    return { status: "not_registered", records: [] };
  } catch { return { status: "unavailable", records: [] }; }
}
export async function sendDocumentEmail(input: {
  to: string; subject: string; text: string; attachments: EmailAttachment[]; key: string;
}, client?: Resend) {
  if (!emailConfiguration().configured) throw new Error("Email is not configured");
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(input.to))
    throw new Error("A single valid recipient email is required");
  const sdk = client ?? resendClient();
  const verification = await domainStatus(sdk);
  if (verification.status !== "verified") throw new Error("Sender domain verification is required");
  try {
    const result = await sdk.emails.send({
      from: process.env.RESEND_FROM_EMAIL!,
      to: [input.to], subject: input.subject, text: input.text,
      ...(process.env.RESEND_REPLY_TO ? { replyTo: process.env.RESEND_REPLY_TO } : {}),
      attachments: input.attachments.map(a => ({ filename: a.filename, content: a.content, contentType: "application/pdf" })),
    }, { idempotencyKey: input.key });
    if (result.error) return { sent: false, uncertain: true, providerId: null };
    return { sent: Boolean(result.data?.id), uncertain: !result.data?.id, providerId: result.data?.id ?? null };
  } catch { return { sent: false, uncertain: true, providerId: null }; }
}

export function verifyResendEvent(payload: string, headers: { id: string; timestamp: string; signature: string }) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new Error("Webhook is not configured");
  // Verification needs no API credential and performs no network request.
  return new Resend("webhook-verification-only").webhooks.verify({
    payload, headers, webhookSecret: secret,
  });
}
