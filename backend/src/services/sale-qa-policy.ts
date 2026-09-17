import { Prisma, QualityCheckStatus, SaleStatus } from "@prisma/client";
import { lockSaleForLifecycle, SaleLifecycleError } from "./sale-lifecycle-lock";

const qualityCheckInclude = {
  sale: {
    include: {
      client: { select: { id: true, firstName: true, lastName: true } },
      product: { select: { id: true, name: true } },
    },
  },
  checker: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.QualityCheckInclude;

export async function createNativeQaCheck(
  tx: Prisma.TransactionClient,
  input: {
    saleId: number;
    checkerId: number;
    ipAddress?: string | null;
  },
) {
  await lockSaleForLifecycle(tx, input.saleId);

  const sale = await tx.sale.findUnique({
    where: { id: input.saleId },
    select: { policy: { select: { id: true } } },
  });
  if (!sale) throw new SaleLifecycleError(404, "Sale not found.");
  if (sale.policy) {
    throw new SaleLifecycleError(
      409,
      `Sale #${input.saleId} is already linked to policy #${sale.policy.id} and cannot re-enter QA.`,
    );
  }

  const pendingCheck = await tx.qualityCheck.findFirst({
    where: { saleId: input.saleId, status: "PENDING" },
    select: { id: true },
  });
  if (pendingCheck) {
    throw new SaleLifecycleError(409, "A pending QA check already exists for this sale.");
  }

  const check = await tx.qualityCheck.create({
    data: { saleId: input.saleId, checkerId: input.checkerId },
    include: qualityCheckInclude,
  });
  await tx.sale.update({
    where: { id: input.saleId },
    data: { status: SaleStatus.QA_PENDING },
  });
  await tx.auditLog.create({
    data: {
      userId: String(input.checkerId),
      action: "CREATE",
      entity: "QualityCheck",
      entityId: String(check.id),
      details: { saleId: input.saleId },
      ipAddress: input.ipAddress ?? null,
    },
  });
  return check;
}

export async function reviewNativeQaCheck(
  tx: Prisma.TransactionClient,
  input: {
    id: number;
    status: QualityCheckStatus;
    notes?: string | null;
    reviewerId: number;
    ipAddress?: string | null;
  },
) {
  const located = await tx.qualityCheck.findUnique({
    where: { id: input.id },
    select: { saleId: true },
  });
  if (!located) throw new SaleLifecycleError(404, "QA check not found.");

  await lockSaleForLifecycle(tx, located.saleId);

  const existing = await tx.qualityCheck.findUnique({
    where: { id: input.id },
    include: { sale: { select: { policy: { select: { id: true } } } } },
  });
  if (!existing) throw new SaleLifecycleError(404, "QA check not found.");
  if (existing.sale.policy) {
    throw new SaleLifecycleError(
      409,
      `Sale #${existing.saleId} is linked to policy #${existing.sale.policy.id} and cannot be changed through QA.`,
    );
  }
  if (existing.status !== QualityCheckStatus.PENDING) {
    throw new SaleLifecycleError(400, "This QA check has already been processed.");
  }

  const check = await tx.qualityCheck.update({
    where: { id: input.id },
    data: {
      status: input.status,
      notes: input.notes ?? null,
      checkedAt: new Date(),
    },
    include: qualityCheckInclude,
  });
  const saleStatus = input.status === QualityCheckStatus.PASSED
    ? SaleStatus.QA_APPROVED
    : input.status === QualityCheckStatus.FAILED
      ? SaleStatus.QA_REJECTED
      : SaleStatus.QA_PENDING;
  await tx.sale.update({
    where: { id: existing.saleId },
    data: { status: saleStatus },
  });
  await tx.auditLog.create({
    data: {
      userId: String(input.reviewerId),
      action: "QA_REVIEW",
      entity: "QualityCheck",
      entityId: String(input.id),
      details: {
        saleId: existing.saleId,
        result: input.status,
        notes: input.notes ?? null,
      },
      ipAddress: input.ipAddress ?? null,
    },
  });
  return check;
}

export async function createPolicyForSale(
  tx: Prisma.TransactionClient,
  input: {
    clientId: number;
    productId: number;
    saleId?: number | null;
    premiumAmount: number;
    policyNumber: string;
    actorId: number;
    ipAddress?: string | null;
  },
) {
  if (input.saleId != null) await lockSaleForLifecycle(tx, input.saleId);

  const [client, product] = await Promise.all([
    tx.client.findUnique({ where: { id: input.clientId }, select: { id: true } }),
    tx.product.findUnique({ where: { id: input.productId }, select: { id: true } }),
  ]);
  if (!client) throw new SaleLifecycleError(404, "Client not found.");
  if (!product) throw new SaleLifecycleError(404, "Product not found.");

  if (input.saleId != null) {
    const sale = await tx.sale.findUnique({
      where: { id: input.saleId },
      select: {
        clientId: true,
        productId: true,
        status: true,
        policy: { select: { id: true } },
        qualityChecks: {
          where: { status: QualityCheckStatus.PENDING },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!sale) throw new SaleLifecycleError(404, "Sale not found.");
    if (sale.policy) {
      throw new SaleLifecycleError(409, "This sale is already linked to a policy.");
    }
    if (sale.clientId !== input.clientId || sale.productId !== input.productId) {
      throw new SaleLifecycleError(
        400,
        "The policy client and product must match the linked sale.",
      );
    }
    if (sale.qualityChecks.length > 0) {
      throw new SaleLifecycleError(
        409,
        "A sale with a pending QA check cannot be linked to a new policy.",
      );
    }
    if (sale.status !== SaleStatus.QA_APPROVED) {
      throw new SaleLifecycleError(
        409,
        "Only a QA-approved sale can be linked to a new policy.",
      );
    }
  }

  const policy = await tx.policy.create({
    data: {
      clientId: input.clientId,
      productId: input.productId,
      saleId: input.saleId,
      policyNumber: input.policyNumber,
      premiumAmount: input.premiumAmount,
      startDate: new Date(),
      status: "PENDING",
    },
    include: {
      client: { select: { id: true, firstName: true, lastName: true } },
      product: { select: { id: true, name: true, code: true } },
    },
  });
  await tx.auditLog.create({
    data: {
      userId: String(input.actorId),
      action: "CREATE",
      entity: "Policy",
      entityId: String(policy.id),
      details: {
        policyNumber: policy.policyNumber,
        clientId: input.clientId,
        productId: input.productId,
        saleId: input.saleId ?? null,
      },
      ipAddress: input.ipAddress ?? null,
    },
  });
  return policy;
}