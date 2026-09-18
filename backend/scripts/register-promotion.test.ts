import assert from "node:assert/strict";
import {
  HISTORICAL_UNVERIFIED_FOX_STATUS,
  mapHistoricalPromotionRow,
  parseHistoricalInceptionDate,
  promoteRegisters,
  previewPromotion,
  setRegisterPromotionDependenciesForTests,
} from "../src/services/register-promotion";

const base = {
  id: 42, title: "Mr", firstName: "Thabo", initials: "T", surname: "Mokoena",
  idNumber: "800101 5009 087", cellNo: "+27 82 123 4567", email: "t@example.test",
  productType: "LifeSaver24", salesAgent: "Source Agent", deductionType: "PERSAL",
  persalNumber: "P1", inceptionDateText: null,
};
const payload = {
  headers: [
    { column: 1, value: "GR PREMIUM" },
    { column: 2, value: "PREMIUM" },
    { column: 3, value: "INCEPTION DATE" },
  ],
  cells: [
    { column: 1, value: "999.00", cachedValue: "999.00", dataType: "n" },
    { column: 2, value: "=A1", cachedValue: "123.45", dataType: "f" },
    {
      column: 3,
      value: "=DATE(2020,2,29)",
      cachedValue: { kind: "datetime", iso: "2020-02-29T00:00:00" },
      dataType: "f",
    },
  ],
};

const mapped = mapHistoricalPromotionRow(base, payload);
assert(mapped);
assert.equal(mapped.premiumAmount, "123.45", "must use exact PREMIUM cached value, never GR PREMIUM");
assert.equal(mapped.inceptionDate?.toISOString(), "2020-02-29T00:00:00.000Z");
assert.equal(mapped.source, "HISTORICAL_REGISTER:42");
assert.equal(mapped.policyNumber, "REGISTER-42");
assert.equal(mapped.client.idNumber, "8001015009087");
assert.equal(mapped.client.cellphone, "0821234567");
assert.equal(mapped.product.code, "REG-LS24");
assert.equal(mapped.review, false);

const missing = mapHistoricalPromotionRow({ ...base, id: 43 }, {
  ...payload,
  cells: [
    { column: 1, value: "700.00", dataType: "n" },
    { column: 2, value: "=A1", cachedValue: null, dataType: "f" },
    { column: 3, value: "31/02/2020", dataType: "s" },
  ],
});
assert(missing);
assert.equal(missing.premiumAmount, null);
assert.equal(missing.inceptionDate, null);
assert.equal(missing.review, true);

assert.equal(parseHistoricalInceptionDate("2024-13-01"), null);
assert.equal(parseHistoricalInceptionDate("01/03/2024")?.toISOString(), "2024-03-01T00:00:00.000Z");
assert.equal(mapHistoricalPromotionRow({ ...base, idNumber: "not-an-id" }, payload), null);
assert.equal(mapHistoricalPromotionRow({ ...base, cellNo: null }, payload), null);
assert.equal(mapHistoricalPromotionRow({ ...base, productType: "Unknown" }, payload), null);
assert.equal(HISTORICAL_UNVERIFIED_FOX_STATUS.length <= 10, true);
assert.equal(mapHistoricalPromotionRow({ ...base, cellNo: "821234567" }, payload)?.client.cellphone, "0821234567");
assert.equal(mapHistoricalPromotionRow({ ...base, cellNo: "+27 82 123 4567" }, payload)?.client.cellphone, "0821234567");
assert.equal(mapHistoricalPromotionRow({ ...base, cellNo: "0101234567" }, payload)?.client.cellphone, "0101234567");
assert.equal(mapHistoricalPromotionRow({ ...base, cellNo: "123456789" }, payload), null, "must not pad arbitrary nine-digit numbers");

for (const [name, code, type] of [
  ["LifeSaver24", "REG-LS24", "SOS"],
  ["PSA LIFESAVER LEGAL", "REG-PSALEGAL", "LEGAL"],
  ["LEGALNET", "REG-LEGALNET", "LEGAL"],
  ["LIFESAVER LEGAL", "REG-LSLEGAL", "LEGAL"],
] as const) {
  const row = mapHistoricalPromotionRow({ ...base, productType: name }, payload);
  assert.equal(row?.product.code, code);
  assert.equal(row?.product.type, type);
}

const persisted = {
  clients: [] as any[], products: [] as any[], sales: [] as any[], policies: [] as any[], audits: [] as any[],
};
let transactionTail = Promise.resolve();
const archiveRow = {
  ...base,
  rawPayloadCiphertext: JSON.stringify(payload),
};
const fakeDb: any = {
  ambassador: { findUnique: async () => ({ id: 7, role: "ADMIN", isActive: true }) },
  $queryRawUnsafe: async (sql: string, ...values: any[]) => {
    if (sql.includes(`FROM "historical_register_imports"`)) {
      return [{ id: 1, contentHash: "a".repeat(64), dataRows: 1, correctionState }];
    }
    if (sql.includes(`COUNT(*)::int`) && sql.includes(`historical_register_rows`)) return [{ count: 1 }];
    if (sql.includes(`FROM "historical_register_rows"`)) return Number(values[0]) < 42 ? [archiveRow] : [];
    if (sql.includes(`FROM "clients"`)) {
      const wanted = new Set(values[0]);
      return persisted.clients.filter((item) => wanted.has(item.idNumber));
    }
    throw new Error(`Unexpected fake query: ${sql}`);
  },
  $executeRawUnsafe: async () => [],
  $transaction: async (callback: (tx: any) => Promise<unknown>) => {
    const previous = transactionTail;
    let release!: () => void;
    transactionTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await callback(fakeDb); }
    finally { release(); }
  },
  sale: {
    findMany: async ({ where, select }: any) => persisted.sales
      .filter((item) => where.source.in.includes(item.source))
      .map((item) => select?.id ? { id: item.id, source: item.source } : { source: item.source }),
    createMany: async ({ data }: any) => {
      for (const item of data) persisted.sales.push({ id: persisted.sales.length + 1, ...item });
      return { count: data.length };
    },
    create: async ({ data }: any) => {
      const item = { id: persisted.sales.length + 1, ...data };
      persisted.sales.push(item);
      return { id: item.id };
    },
  },
  policy: {
    findMany: async ({ where }: any) => persisted.policies
      .filter((item) => where.policyNumber.in.includes(item.policyNumber))
      .map(({ policyNumber }) => ({ policyNumber })),
    create: async ({ data }: any) => {
      persisted.policies.push({ id: persisted.policies.length + 1, ...data });
      return data;
    },
    createMany: async ({ data }: any) => {
      for (const item of data) persisted.policies.push({ id: persisted.policies.length + 1, ...item });
      return { count: data.length };
    },
  },
  client: {
    findMany: async () => persisted.clients,
    createMany: async ({ data }: any) => {
      for (const item of data) persisted.clients.push({ id: persisted.clients.length + 1, ...item });
      return { count: data.length };
    },
  },
  product: {
    findMany: async ({ where }: any) => persisted.products
      .filter((item) => where.code.in.includes(item.code)),
    createMany: async ({ data }: any) => {
      for (const item of data) persisted.products.push({ id: persisted.products.length + 1, ...item });
      return { count: data.length };
    },
  },
  auditLog: { create: async ({ data }: any) => { persisted.audits.push(data); return data; } },
};
let correctionState = "";
setRegisterPromotionDependenciesForTests({
  db: fakeDb,
  key: () => Buffer.alloc(32),
  decrypt: (value) => value,
});
async function testIdempotentPromotion() {
  const [parallelA, parallelB] = await Promise.all([promoteRegisters(7), promoteRegisters(7)]);
  const created = {
    clients: parallelA.clientsCreated + parallelB.clientsCreated,
    products: parallelA.productsCreated + parallelB.productsCreated,
    sales: parallelA.salesCreated + parallelB.salesCreated,
    policies: parallelA.policiesCreated + parallelB.policiesCreated,
  };
  assert.deepEqual(
    created,
    { clients: 1, products: 1, sales: 1, policies: 1 },
    "parallel promotions must create each operational record exactly once",
  );
  assert.equal(persisted.sales.length, 1);
  assert.equal(persisted.policies.length, 1);
  const retry = await promoteRegisters(7);
  assert.equal(retry.salesCreated, 0, "re-running must not duplicate a promoted sale");
  assert.equal(retry.policiesCreated, 0, "re-running must not duplicate a promoted policy");
  assert.equal(retry.alreadyImported, 1);
  assert.equal(persisted.products[0].isActive, false);
  assert.equal(persisted.products[0].premiumAmount, "0.00");
  assert.equal(persisted.sales[0].status, "NEW");
  assert.equal(persisted.sales[0].agentId, 7);
  assert.equal(persisted.sales[0].leadId, undefined);
  assert.equal(persisted.sales[0].referralId, undefined);
  assert.equal(persisted.sales[0].attributedAmbassadorId, undefined);
  assert.equal(persisted.policies[0].status, "PENDING");
  assert.equal(persisted.audits.reduce((sum, item) => sum + item.details.salesCreated, 0), 1);
  assert.equal(JSON.stringify(persisted.audits).includes("8001015009087"), false, "audit must be count-only");
  const stalePreview = await previewPromotion();
  correctionState = "verified-correction-changed";
  await assert.rejects(
    promoteRegisters(7, stalePreview.fingerprint),
    /changed after preview/,
    "a verified correction must invalidate an older promotion preview",
  );
  setRegisterPromotionDependenciesForTests();
  console.log("register promotion mapping and idempotency regression tests passed");
}

testIdempotentPromotion().catch((error) => {
  setRegisterPromotionDependenciesForTests();
  console.error(error);
  process.exitCode = 1;
});