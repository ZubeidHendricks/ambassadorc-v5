import { Prisma } from "@prisma/client";

export class SaleLifecycleError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "SaleLifecycleError";
  }
}

function isLockNotAvailable(error: unknown): boolean {
  const candidate = error as {
    code?: string;
    meta?: { code?: string | number };
  };
  return candidate?.code === "P2010" && String(candidate.meta?.code) === "55P03";
}

export async function lockSaleForLifecycle(
  tx: Prisma.TransactionClient,
  saleId: number,
): Promise<void> {
  try {
    const rows = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id FROM sales WHERE id = ${saleId} FOR UPDATE NOWAIT
    `;
    if (rows.length === 0) {
      throw new SaleLifecycleError(404, "Sale not found.");
    }
  } catch (error) {
    if (isLockNotAvailable(error)) {
      throw new SaleLifecycleError(
        409,
        "This sale is busy. Reload the latest data and retry.",
      );
    }
    throw error;
  }
}