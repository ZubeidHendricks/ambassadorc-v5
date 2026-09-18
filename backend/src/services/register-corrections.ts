import prisma from "../lib/prisma";
import { transitionLinkedPolicyStatus } from "./policy-activation";
import { lockSaleForLifecycle } from "./sale-lifecycle-lock";
import { HISTORICAL_REGISTER_OPERATION_LOCK_KEY } from "./register-promotion-lock";


type ConfirmedCorrection = {
  sourceRowId: number;
  registerType: "LIFESAVER_24" | "LEGAL";
  sourceSheet: "Active";
  sourceRowNumber: number;
  deductionType?: "PERSAL" | "NETCASH";
  salesAgent: string | null;
  identityType: "PASSPORT" | null;
  confirmedStatus: "ACTIVE" | "CANCELLED" | null;
  note: string;
};

// This bundle records only the six facts explicitly confirmed by the register
// owner. It is deliberately private so callers cannot turn this endpoint into
// an arbitrary historical-row editor.
const CONFIRMED: readonly ConfirmedCorrection[] = [
  { sourceRowId: 2558, registerType: "LIFESAVER_24", sourceSheet: "Active", sourceRowNumber: 2558, deductionType: "PERSAL", salesAgent: null, identityType: null, confirmedStatus: "ACTIVE", note: "Confirmed active on PERSAL; paired debit-order submission was cancelled." },
  { sourceRowId: 2559, registerType: "LIFESAVER_24", sourceSheet: "Active", sourceRowNumber: 2559, deductionType: "NETCASH", salesAgent: null, identityType: null, confirmedStatus: "CANCELLED", note: "Confirmed cancelled duplicate of register row 2558; PERSAL submission retained. Any promoted duplicate is cancelled operationally without activating collections or earnings." },
  { sourceRowId: 4863, registerType: "LEGAL", sourceSheet: "Active", sourceRowNumber: 183, salesAgent: "Marlene De Vos", identityType: null, confirmedStatus: null, note: "Sales agent confirmed by the register owner." },
  { sourceRowId: 5966, registerType: "LEGAL", sourceSheet: "Active", sourceRowNumber: 1286, salesAgent: "Johnathan Prinsloo", identityType: null, confirmedStatus: null, note: "Sales agent confirmed by the register owner." },
  { sourceRowId: 10069, registerType: "LEGAL", sourceSheet: "Active", sourceRowNumber: 5389, salesAgent: "Berenice Hartogh", identityType: null, confirmedStatus: null, note: "Sales agent confirmed by the register owner." },
  { sourceRowId: 5709, registerType: "LEGAL", sourceSheet: "Active", sourceRowNumber: 1029, salesAgent: null, identityType: "PASSPORT", confirmedStatus: null, note: "Document confirmed as a passport, not a South African ID number." },
];

type Db = typeof prisma | any;
let db: Db = prisma;
export function setRegisterCorrectionDbForTests(value?: Db) { db = value ?? prisma; }

function publicItem(item: ConfirmedCorrection, appliedIds: Set<number>) {
  return {
    sourceRowId: item.sourceRowId, registerType: item.registerType,
    sourceSheet: item.sourceSheet, sourceRowNumber: item.sourceRowNumber,
    salesAgent: item.salesAgent, identityType: item.identityType,
    confirmedStatus: item.confirmedStatus, note: item.note,
    applied: appliedIds.has(item.sourceRowId),
  };
}

export async function correctionStatus(database: Db = db) {
  const rows = await database.$queryRawUnsafe(
    `SELECT "sourceRowId" FROM "historical_register_corrections" WHERE "sourceRowId"=ANY($1::int[])`,
    CONFIRMED.map((item) => item.sourceRowId),
  );
  const applied = new Set<number>(rows.map((row: any) => Number(row.sourceRowId)));
  return {
    items: CONFIRMED.map((item) => publicItem(item, applied)),
    appliedCount: applied.size,
    pendingCount: CONFIRMED.length - applied.size,
  };
}

async function assertSourceBundle(tx: Db) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT r."id",r."sourceSheet",r."sourceRowNumber",r."rowKind",r."salesAgent",
            r."deductionType",r."idNumber",i."registerType"
       FROM "historical_register_rows" r
       JOIN "historical_register_imports" i ON i."id"=r."importId"
      WHERE r."id"=ANY($1::int[]) ORDER BY r."id" FOR UPDATE`,
    CONFIRMED.map((item) => item.sourceRowId),
  );
  if (rows.length !== CONFIRMED.length) throw new Error("The confirmed register correction bundle does not match this archive.");
  const byId = new Map(rows.map((row: any) => [Number(row.id), row]));
  for (const expected of CONFIRMED) {
    const actual: any = byId.get(expected.sourceRowId);
    const agent = String(actual?.salesAgent ?? "").trim();
    if (!actual || actual.registerType !== expected.registerType || actual.sourceSheet !== expected.sourceSheet
      || Number(actual.sourceRowNumber) !== expected.sourceRowNumber || actual.rowKind !== "DATA"
      || (expected.deductionType && actual.deductionType !== expected.deductionType)
      || (expected.salesAgent && agent && agent !== expected.salesAgent)) {
      throw new Error("The confirmed register correction bundle does not match this archive.");
    }
  }
  const retained: any = byId.get(2558);
  const cancelled: any = byId.get(2559);
  if (!retained?.idNumber || retained.idNumber !== cancelled?.idNumber) {
    throw new Error("The confirmed duplicate pair does not have the same archived identity.");
  }
  const passport: any = byId.get(5709);
  if (!passport?.idNumber || String(passport.idNumber).length > 20 || /^\d{13}$/.test(String(passport.idNumber))) {
    throw new Error("The confirmed passport row no longer matches the archived document classification.");
  }
}

export async function applyConfirmedCorrections(adminId: number) {
  if (!Number.isSafeInteger(adminId) || adminId < 1) throw new Error("A valid importing administrator is required.");
  return db.$transaction(async (tx: Db) => {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      HISTORICAL_REGISTER_OPERATION_LOCK_KEY,
    );
    const owner = await tx.ambassador.findUnique({ where: { id: adminId }, select: { role: true, isActive: true } });
    if (!owner?.isActive || owner.role !== "ADMIN") throw new Error("A valid active importing administrator is required.");
    await assertSourceBundle(tx);
    for (const item of CONFIRMED) {
      await tx.$executeRawUnsafe(
        `INSERT INTO "historical_register_corrections"
          ("sourceRowId","salesAgent","identityType","confirmedStatus","note","verifiedBy","verifiedAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,NOW(),NOW())
         ON CONFLICT ("sourceRowId") DO NOTHING`,
        item.sourceRowId, item.salesAgent, item.identityType, item.confirmedStatus, item.note, adminId,
      );
      if (item.salesAgent) {
        await tx.sale.updateMany({
          where: { source: `HISTORICAL_REGISTER:${item.sourceRowId}` },
          data: { capturedBy: item.salesAgent },
        });
      }
    }
    const saved = await tx.$queryRawUnsafe(
      `SELECT "sourceRowId","salesAgent","identityType","confirmedStatus","note"
         FROM "historical_register_corrections" WHERE "sourceRowId"=ANY($1::int[])`,
      CONFIRMED.map((item) => item.sourceRowId),
    );
    const savedById = new Map(saved.map((item: any) => [Number(item.sourceRowId), item]));
    for (const expected of CONFIRMED) {
      const actual: any = savedById.get(expected.sourceRowId);
      if (!actual || actual.salesAgent !== expected.salesAgent || actual.identityType !== expected.identityType
        || actual.confirmedStatus !== expected.confirmedStatus || actual.note !== expected.note) {
        throw new Error("An existing verified correction conflicts with the confirmed register correction bundle.");
      }
    }
    // The duplicate correction is also projected into the native workflow, if
    // that historical row has already been promoted. Cancellation is the only
    // lifecycle projection here: the retained PERSAL row's ACTIVE confirmation
    // remains evidence and never starts cover, collections, or remuneration.
    const locatedDuplicate = await tx.sale.findFirst({
      where: { source: "HISTORICAL_REGISTER:2559" },
      select: { id: true },
    });
    if (locatedDuplicate) {
      // Serialize against QA and policy lifecycle operations, then re-read all
      // guarded state under that lock. The transition helper taking the same
      // row lock again in this transaction is safe and remains canonical.
      await lockSaleForLifecycle(tx, locatedDuplicate.id);
      const duplicateSale = await tx.sale.findUnique({
        where: { id: locatedDuplicate.id },
        select: {
          id: true, status: true, leadId: true, referralId: true,
          attributedAmbassadorId: true,
          policy: { select: { id: true, status: true } },
        },
      });
      if (!duplicateSale || duplicateSale.leadId || duplicateSale.referralId || duplicateSale.attributedAmbassadorId
        || !["NEW", "CANCELLED"].includes(duplicateSale.status)
        || !duplicateSale.policy || !["PENDING", "CANCELLED"].includes(duplicateSale.policy.status)) {
        throw new Error("The promoted debit-order duplicate has unexpected workflow state and requires review.");
      }
      if (duplicateSale.policy.status === "PENDING") {
        await transitionLinkedPolicyStatus(tx, duplicateSale.policy.id, "CANCELLED");
      }
      if (duplicateSale.status === "NEW") {
        await tx.sale.update({ where: { id: duplicateSale.id }, data: { status: "CANCELLED" } });
      }
    }
    await tx.auditLog.create({
      data: {
        userId: String(adminId), action: "APPLY_HISTORICAL_REGISTER_CORRECTIONS",
        entity: "HistoricalRegisterCorrection", entityId: "confirmed-bundle-v1",
        details: { correctionCount: CONFIRMED.length, agentCorrections: 3, identityClassifications: 1, statusConfirmations: 2 },
        ipAddress: null,
      },
    });
    return correctionStatus(tx);
  }, { maxWait: 15_000, timeout: 120_000 });
}