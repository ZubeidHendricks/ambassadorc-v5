import prisma from "./prisma";

// QUEUED is a durable claim. A stuck QUEUED attempt needs operator reconciliation,
// never an automatic retry (the gateway may have accepted the document).
export async function claimWelcomePackSend(id: number, userId: string, db = prisma) {
  return db.$transaction(async (tx) => {
    const claim = await tx.welcomePack.updateMany({
      where: { id, status: "GENERATED", sentAt: null },
      data: { status: "QUEUED" },
    });
    if (claim.count !== 1) return false;
    await tx.auditLog.create({
      data: { userId, action: "WELCOME_PACK_SEND_CLAIMED", entity: "WelcomePack", entityId: String(id),
        details: { channel: "WHATSAPP" } },
    });
    return true;
  });
}

export async function finishWelcomePackSend(
  id: number, userId: string, clientId: number, phone: string,
  result: { sent: boolean; error?: string | null },
  db = prisma,
) {
  await db.$transaction(async (tx) => {
    const updated = await tx.welcomePack.updateMany({
      where: { id, status: "QUEUED" },
      data: result.sent ? { status: "SENT", sentAt: new Date() } : { status: "FAILED" },
    });
    if (updated.count !== 1) throw new Error("Send claim changed; reconcile this delivery before proceeding.");
    await tx.auditLog.create({
      data: {
        userId, action: result.sent ? "WHATSAPP_SEND_SUCCESS" : "WHATSAPP_SEND_FAILED",
        entity: "WelcomePack", entityId: String(id),
        details: { documentType: "WelcomePack", documentId: id, clientId, phone,
          channel: "WHATSAPP", ...(result.sent ? { providerAccepted: true } : { error: result.error ?? "Unknown gateway error" }) },
      },
    });
  });
}