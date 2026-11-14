import { Router, raw } from "express";
import prisma from "../lib/prisma";
import { verifyResendEvent } from "../services/resend-delivery";

const router = Router();
export async function recordEmailEvent(id: string, event: any, db = prisma) {
  const statuses: Record<string, string> = {
    "email.delivered": "DELIVERED", "email.bounced": "BOUNCED", "email.complained": "COMPLAINED",
  };
  const status = statuses[event.type];
  if (!status) return;
  const providerId = event.data?.email_id, occurredAt = new Date(event.created_at);
  if (typeof providerId !== "string" || !providerId || !Number.isFinite(occurredAt.getTime()))
    throw new Error("Invalid event");
  // Retain events even if they race the send response storing the provider ID.
  await db.$executeRaw`INSERT INTO document_email_events (id,"providerId",status,"occurredAt")
    VALUES (${id},${providerId},${status},${occurredAt}) ON CONFLICT DO NOTHING`;
  await reconcileEmailEvents(providerId, db);
}
export async function reconcileEmailEvents(providerId: string, db = prisma) {
  // Adverse outcomes dominate delivery irrespective of webhook arrival order.
  await db.$executeRaw`UPDATE client_document_archives a SET
    "deliveryStatus"=e.status, "deliveryUpdatedAt"=e."occurredAt"
    FROM (SELECT status,"occurredAt" FROM document_email_events WHERE "providerId"=${providerId}
      ORDER BY CASE status WHEN 'COMPLAINED' THEN 3 WHEN 'BOUNCED' THEN 2 ELSE 1 END DESC,
      "occurredAt" DESC LIMIT 1) e
    WHERE a."providerId"=${providerId} AND a.channel='email'`;
}
router.post("/", raw({ type: "application/json", limit: "256kb" }), async (req, res) => {
  if (!process.env.RESEND_WEBHOOK_SECRET) { res.status(503).json({ error: "Webhook not configured" }); return; }
  let event;
  const id = req.get("svix-id") ?? "";
  try {
    if (!Buffer.isBuffer(req.body)) throw new Error("Raw body required");
    event = verifyResendEvent(req.body.toString("utf8"), {
      id, timestamp: req.get("svix-timestamp") ?? "", signature: req.get("svix-signature") ?? "",
    });
  } catch { res.status(400).json({ error: "Invalid webhook signature" }); return; }
  try {
    await recordEmailEvent(id, event);
    res.json({ received: true });
  } catch { res.status(500).json({ error: "Event could not be recorded" }); }
});
export default router;
