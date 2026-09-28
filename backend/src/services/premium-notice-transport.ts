/** Premium notices use a dedicated provider adapter so the gateway request ID can be audited. */
export type PremiumNoticeTransportResult = {
  sent: boolean; configured: boolean; providerId: string | null; uncertain: boolean; error?: string
};
export async function sendPremiumNoticeDocument(phone: string, filename: string, pdf: Buffer, caption: string): Promise<PremiumNoticeTransportResult> {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID;
  const token = process.env.ULTRAMSG_TOKEN;
  if (!instanceId || !token) return { sent: false, configured: false, providerId: null, uncertain: false };
  const digits = phone.replace(/\D/g, "");
  const to = digits.startsWith("0") && digits.length === 10 ? `27${digits.slice(1)}` : digits;
  if (!/^27\d{9}$/.test(to))
    return { sent: false, configured: true, providerId: null, uncertain: false, error: "Invalid South African cellphone number." };
  try {
    const response = await fetch(`https://api.ultramsg.com/${encodeURIComponent(instanceId)}/messages/document`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, to, filename, document: pdf.toString("base64"), caption }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => null) as Record<string, unknown> | null;
    const accepted = response.ok && (data?.sent === true || data?.sent === "true") && !data?.error;
    // Provider IDs are untrusted data, never log the payload or token.
    const rawId = data?.id ?? data?.messageId;
    const providerId = accepted && (typeof rawId === "string" || typeof rawId === "number")
      ? String(rawId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 200) || null : null;
    const explicitlyRejected = response.status < 500 && !!data &&
      (!!data.error || data.sent === false || data.sent === "false");
    return { sent: accepted, configured: true, providerId, uncertain: !accepted && !explicitlyRejected };
  } catch {
    // Timeout/network failures can happen after gateway acceptance.
    return { sent: false, configured: true, providerId: null, uncertain: true };
  }
}