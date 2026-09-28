import prisma from "./prisma";

export class WelcomePackAlreadyExists extends Error {
  constructor() {
    super("A welcome pack already exists for this policy. Review the existing pack instead of generating a duplicate.");
  }
}

export async function prepareWelcomePack(
  policyId: number,
  clientId: number,
  templateName: string,
  type: "HTML" | "PDF",
  userId: string,
  ipAddress?: string | null,
  db = prisma,
) {
  return db.$transaction(async (tx) => {
    // Serialize all creators for this policy, even if none exists yet.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(728314, ${policyId})::text`;
    const existing = await tx.welcomePack.findFirst({ where: { policyId }, select: { id: true } });
    if (existing) throw new WelcomePackAlreadyExists();
    const pack = await tx.welcomePack.create({
      data: { policyId, clientId, templateName, type, status: "GENERATED" },
      include: {
        client: { select: { id: true, firstName: true, lastName: true } },
        policy: { select: { id: true, policyNumber: true, product: { select: { id: true, name: true } } } },
      },
    });
    await tx.auditLog.create({
      data: {
        userId, action: "WELCOME_PACK_GENERATED", entity: "WelcomePack",
        entityId: String(pack.id), details: { clientId, policyId, templateName },
        ipAddress: ipAddress ?? null,
      },
    });
    return pack;
  });
}

export async function prepareDailyWelcomePacks(limit = 50, db = prisma, userId = "SYSTEM_AGENT") {
  const policies = await db.policy.findMany({
    where: { status: "ACTIVE", welcomePacks: { none: {} } },
    orderBy: { id: "asc" },
    take: Math.min(100, Math.max(1, limit)),
    include: { product: { select: { name: true, type: true } } },
  });
  let generated = 0;
  let alreadyExists = 0;
  const errors: string[] = [];
  for (const policy of policies) {
    const templateName = `welcome-${policy.product.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    try {
      await prepareWelcomePack(policy.id, policy.clientId, templateName, "HTML", userId, null, db);
      generated++;
    } catch (error) {
      if (error instanceof WelcomePackAlreadyExists) alreadyExists++;
      else errors.push(`Policy ${policy.policyNumber}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { examined: policies.length, generated, alreadyExists, errors, limit: Math.min(100, Math.max(1, limit)) };
}