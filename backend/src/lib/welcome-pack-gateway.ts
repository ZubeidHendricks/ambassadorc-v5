// Welcome packs require an explicit positive provider acknowledgement.
// Unlike a generic HTTP 200, this is evidence that the provider accepted
// the document, not evidence of delivery to the recipient.
export async function sendConfirmedDocument(
  phone: string, filename: string, pdf: Buffer, caption: string,
  transport: typeof fetch = fetch,
) {
  const instanceId = process.env.ULTRAMSG_INSTANCE_ID;
  const token = process.env.ULTRAMSG_TOKEN;
  if (!instanceId || !token) {
    return { sent: false, configured: false, phone, error: "WhatsApp gateway is not configured." };
  }
  const digits = phone.replace(/\D/g, "");
  const to = digits.startsWith("0") && digits.length === 10 ? `27${digits.slice(1)}` : digits;
  try {
    const response = await transport(`https://api.ultramsg.com/${instanceId}/messages/document`, {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token, to, filename, document: pdf.toString("base64"), caption,
      }).toString(),
    });
    const data: any = await response.json().catch(() => null);
    if (!response.ok || (data?.sent !== true && data?.sent !== "true") || data?.error) {
      return {
        sent: false, configured: true, phone: to,
        error: `Gateway did not confirm acceptance (HTTP ${response.status}). Reconcile before retrying.`,
      };
    }
    return { sent: true, configured: true, phone: to };
  } catch {
    return { sent: false, configured: true, phone: to,
      error: "Gateway transport outcome uncertain. Reconcile before retrying." };
  }
}