import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  creditActiveSale,
  remunerationForActivations,
  reverseActiveSaleCredit,
  sastPeriodLabel,
  sastPeriodMonth,
} from "../src/services/activation-remuneration";
import { transitionLinkedPolicyStatus } from "../src/services/policy-activation";
import { buildFnbRecipientsCsv, FNB_RECIPIENT_HEADER, normalizeSaMobile, validateRecipient } from "../src/services/fnb-recipients";

assert.deepEqual(remunerationForActivations(3), {
  activations: 3, activationEarnings: 300, bonus: 0, totalPayment: 300, dataFee: 15,
});
assert.equal(remunerationForActivations(10).bonus, 0);
assert.equal(remunerationForActivations(11).bonus, 1000);
assert.equal(remunerationForActivations(11).totalPayment, 2100);
assert.equal(sastPeriodLabel(sastPeriodMonth(new Date("2026-03-31T22:30:00Z"))), "2026-04");

// The database idempotency contract is backed by these unique keys and upserts.
const schema = fs.readFileSync(path.resolve("prisma/schema.prisma"), "utf8");
assert.match(schema, /saleId\s+Int\s+@unique/);
assert.match(schema, /@@unique\(\[ambassadorId, periodMonth\]\)/);
assert.equal(remunerationForActivations(11).totalPayment, remunerationForActivations(11).totalPayment);

type FakeSale = {
  id: number;
  status: "QA_APPROVED" | "ACTIVE" | "CANCELLED";
  referralId: number;
  leadId: number;
  attributedAmbassadorId: number;
  updatedAt: Date;
  policy: { status: "PENDING" | "ACTIVE" | "LAPSED" | "CANCELLED" };
  referral: { ambassadorId: number };
};
type FakeEarning = {
  id: number; saleId: number; referralId: number; leadId: number; ambassadorId: number;
  amount: number; dataFee: number; activatedAt: Date; periodMonth: Date; paymentId: number | null;
};
type FakeBonus = { id: number; ambassadorId: number; periodMonth: Date; amount: number; paymentId: number | null };

function makeFakeDb(sales: FakeSale[]) {
  const saleRows = new Map(sales.map((sale) => [sale.id, sale]));
  const policyRows = new Map(sales.map((sale) => [
    sale.id,
    { id: sale.id, saleId: sale.id, status: sale.policy.status, endDate: null as Date | null },
  ]));
  const earnings: FakeEarning[] = [];
  const bonuses: FakeBonus[] = [];
  const payments = new Map<number, { id: number; status: "PENDING" | "PAID" | "CANCELLED"; amount: number }>();
  const sameDate = (a: Date, b: Date) => a.getTime() === b.getTime();
  let earningId = 1;
  let bonusId = 1;

  const db = {
    sale: {
      findUnique: async ({ where }: any) => saleRows.get(where.id) ?? null,
      update: async ({ where, data }: any) => {
        const sale = saleRows.get(where.id)!;
        Object.assign(sale, data);
        return sale;
      },
    },
    policy: {
      findUnique: async ({ where }: any) => policyRows.get(where.id) ?? null,
      update: async ({ where, data }: any) => {
        const policy = { ...policyRows.get(where.id)!, ...data };
        policyRows.set(where.id, policy);
        const sale = saleRows.get(policy.saleId)!;
        sale.policy.status = policy.status as FakeSale["policy"]["status"];
        return policy;
      },
    },
    activationEarning: {
      upsert: async ({ where, create }: any) => {
        const existing = earnings.find((row) => row.saleId === where.saleId);
        if (existing) return existing;
        const row = { id: earningId++, ...create, paymentId: null } as FakeEarning;
        earnings.push(row);
        return row;
      },
      findUnique: async ({ where }: any) => {
        const row = earnings.find((item) => item.saleId === where.saleId) ?? null;
        return row ? { ...row, payment: row.paymentId ? payments.get(row.paymentId) ?? null : null } : null;
      },
      count: async ({ where }: any) => earnings.filter((row) =>
        row.ambassadorId === where.ambassadorId &&
        sameDate(row.periodMonth, where.periodMonth) &&
        (where.id?.not == null || row.id !== where.id.not)
      ).length,
      delete: async ({ where }: any) => {
        const index = earnings.findIndex((row) => row.id === where.id);
        return earnings.splice(index, 1)[0];
      },
      aggregate: async ({ where }: any) => ({
        _sum: { amount: earnings.filter((row) => row.paymentId === where.paymentId).reduce((sum, row) => sum + row.amount, 0) },
      }),
    },
    activationMonthlyBonus: {
      upsert: async ({ where, create }: any) => {
        const key = where.ambassadorId_periodMonth;
        const existing = bonuses.find((row) => row.ambassadorId === key.ambassadorId && sameDate(row.periodMonth, key.periodMonth));
        if (existing) return existing;
        const row = { id: bonusId++, ...create, paymentId: null } as FakeBonus;
        bonuses.push(row);
        return row;
      },
      findUnique: async ({ where }: any) => {
        const key = where.ambassadorId_periodMonth;
        const row = bonuses.find((item) => item.ambassadorId === key.ambassadorId && sameDate(item.periodMonth, key.periodMonth)) ?? null;
        return row ? { ...row, payment: row.paymentId ? payments.get(row.paymentId) ?? null : null } : null;
      },
      delete: async ({ where }: any) => {
        const index = bonuses.findIndex((row) => row.id === where.id);
        return bonuses.splice(index, 1)[0];
      },
      aggregate: async ({ where }: any) => ({
        _sum: { amount: bonuses.filter((row) => row.paymentId === where.paymentId).reduce((sum, row) => sum + row.amount, 0) },
      }),
    },
    ambassadorPayment: {
      updateMany: async ({ where, data }: any) => {
        const payment = payments.get(where.id)!;
        if (!payment || payment.status !== where.status) return { count: 0 };
        Object.assign(payment, data);
        return { count: 1 };
      },
    },
  };
  return { db: db as any, earnings, bonuses, payments, saleRows, policyRows };
}

async function assertLedgerBehavior() {
  const activatedAt = new Date("2026-04-10T10:00:00Z");
  const sales = Array.from({ length: 11 }, (_, index): FakeSale => ({
    id: index + 1,
    status: "ACTIVE",
    referralId: 100 + index,
    leadId: 200 + index,
    attributedAmbassadorId: 9,
    updatedAt: activatedAt,
    policy: { status: "ACTIVE" },
    referral: { ambassadorId: 9 },
  }));
  const fake = makeFakeDb(sales);

  await creditActiveSale(fake.db, 1, activatedAt);
  await creditActiveSale(fake.db, 1, activatedAt);
  assert.equal(fake.earnings.length, 1, "crediting the same sale twice must create one earning");

  for (let saleId = 2; saleId <= 11; saleId++) await creditActiveSale(fake.db, saleId, activatedAt);
  assert.equal(fake.earnings.length, 11);
  assert.equal(fake.bonuses.length, 1, "11 unique activations must create exactly one monthly bonus");

  fake.payments.set(8, { id: 8, status: "PENDING", amount: 1100 });
  fake.earnings[10].paymentId = 8;
  fake.bonuses[0].paymentId = 8;
  const lapsed = await transitionLinkedPolicyStatus(fake.db, 11, "LAPSED");
  assert.equal(lapsed.policy.status, "LAPSED");
  assert.equal(fake.saleRows.get(11)?.status, "CANCELLED");
  assert.equal(fake.earnings.length, 10);
  assert.equal(fake.bonuses.length, 0, "falling from 11 to 10 unpaid activations must retract the bonus");
  assert.deepEqual(fake.payments.get(8), {
    id: 8,
    status: "CANCELLED",
    amount: 0,
    notes: "Cancelled automatically because no eligible attributed activations remain.",
  });

  fake.payments.set(7, { id: 7, status: "PAID", amount: 100 });
  fake.earnings[0].paymentId = 7;
  await assert.rejects(
    () => reverseActiveSaleCredit(fake.db, 1),
    /paid ambassador payment; manual reversal is required/,
  );
  assert.equal(fake.earnings.length, 10, "a paid earning must remain untouched");
}

const template = fs.readFileSync(path.resolve("../attached_assets/eWallet_Pro_Recipients_CSV_Import_Template_SA.csv"), "utf8");
const templateHeader = template.split(/\r?\n/)[2].split(",");
assert.equal(FNB_RECIPIENT_HEADER.length, 34);
assert.deepEqual([...FNB_RECIPIENT_HEADER], templateHeader);
assert.deepEqual(normalizeSaMobile("082 123 4567"), { code: "27", number: "821234567" });
assert.deepEqual(normalizeSaMobile("+27 82 123 4567"), { code: "27", number: "821234567" });

const valid = {
  firstName: 'Ada, "A"', lastName: "Lovelace", mobileNo: "0821234567",
  recipientProfile: {
    payWalletName: "Ada Wallet", title: "MS", initials: "A", middleNames: null,
    idType: "SOUTH AFRICAN ID", idNumber: "9001010000085", countryOfIssue: "SOUTH AFRICA",
    nationality: "SOUTH AFRICAN", dateOfBirth: new Date("1990-01-01"), homeTelephoneCode: null,
    homeTelephoneNumber: null, careOfBuilding: null, streetAddress: "1 Main Road", suburb: "Central",
    areaCode: "2000", country: "SOUTH AFRICA", ethnicGroup: "NOT DISCLOSED", gender: "FEMALE",
    documentationStatus: "VERIFIED", accessViaCellphone: "YES", accessViaCardAndPin: "NO",
    pinNumber: null, cardNumber: null, pinMailerNumber: null, residencyStatus: "CITIZEN",
    permitStartDate: null, permitEndDate: null,
  },
};
assert.deepEqual(validateRecipient(valid), []);
const csv = buildFnbRecipientsCsv([valid]);
const lines = csv.split("\r\n");
assert.equal(lines[0].split(",").length, 34);
assert.equal(lines[1].split(",").length, 34);
assert.equal(lines[0], `EWALLET PRO IMPORT FILE${",".repeat(33)}`);
assert.equal(lines[1], `Ver 1.1${",".repeat(33)}`);
assert.equal(lines[2], FNB_RECIPIENT_HEADER.join(","));
assert.match(lines[3], /"Ada, ""A"""/);
assert.throws(() => buildFnbRecipientsCsv([{ ...valid, recipientProfile: null }]), /recipient profile is missing/);

assertLedgerBehavior()
  .then(() => console.log("Referral remuneration and FNB recipient contract tests passed."))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });