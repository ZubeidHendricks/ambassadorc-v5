import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import { prepareWelcomePack, prepareDailyWelcomePacks, WelcomePackAlreadyExists } from "../src/lib/welcome-pack-preparation";
import { claimWelcomePackSend, finishWelcomePackSend } from "../src/lib/welcome-pack-delivery";
import { sendConfirmedDocument } from "../src/lib/welcome-pack-gateway";

async function main() {
  const audits: { action: string; details?: any }[] = [];
  const packs: { id: number; policyId: number; status: string; sentAt: Date | null }[] = [];
  const policies = [{ id: 17, clientId: 9, policyNumber: "POL-17", product: { name: "Legal", type: "LEGAL" } }];
  // Single-connection mock: transaction callback runs in a serial queue, like
  // the policy-scoped database advisory lock in production.
  let queue = Promise.resolve();
  const db: any = {
    $transaction: (callback: (tx: any) => Promise<any>) => {
      const result = queue.then(() => callback(db));
      queue = result.then(() => {}, () => {});
      return result;
    },
    $queryRaw: async () => [],
    policy: { findMany: async ({ take }: any) => policies.slice(0, take) },
    welcomePack: {
      findFirst: async ({ where }: any) => packs.find((p) => p.policyId === where.policyId) ?? null,
      create: async ({ data }: any) => {
        const pack = { id: packs.length + 1, ...data, sentAt: null };
        packs.push(pack);
        return pack;
      },
      updateMany: async ({ where, data }: any) => {
        const pack = packs.find((p) => p.id === where.id && p.status === where.status &&
          (!("sentAt" in where) || p.sentAt === where.sentAt));
        if (!pack) return { count: 0 };
        Object.assign(pack, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: any) => { audits.push(data); } },
  };
  const mock = db as PrismaClient;
  const [first, second] = await Promise.allSettled([
    prepareWelcomePack(17, 9, "legal", "PDF", "operator", null, mock),
    prepareWelcomePack(17, 9, "legal", "PDF", "operator", null, mock),
  ]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  if (second.status === "rejected") assert.ok(second.reason instanceof WelcomePackAlreadyExists);
  assert.equal(packs.length, 1);
  assert.equal(packs[0].status, "GENERATED");
  assert.equal(packs[0].sentAt, null);
  assert.deepEqual(audits.map((a) => a.action), ["WELCOME_PACK_GENERATED"]);
  const daily = await prepareDailyWelcomePacks(50, mock);
  assert.deepEqual({ generated: daily.generated, alreadyExists: daily.alreadyExists }, { generated: 0, alreadyExists: 1 });

  const claims = await Promise.all([claimWelcomePackSend(1, "operator", mock), claimWelcomePackSend(1, "operator", mock)]);
  assert.deepEqual(claims, [true, false]);
  assert.equal(packs[0].status, "QUEUED");
  await finishWelcomePackSend(1, "operator", 9, "0123456789", { sent: false, error: "Gateway declined" }, mock);
  assert.equal(packs[0].status, "FAILED");
  assert.equal(packs[0].sentAt, null);
  assert.equal(await claimWelcomePackSend(1, "operator", mock), false);
  assert.equal(audits.at(-1)?.details?.error, "Gateway declined");

  packs.push({ id: 2, policyId: 18, status: "QUEUED", sentAt: null });
  await finishWelcomePackSend(2, "operator", 9, "0123456789", { sent: true }, mock);
  assert.equal(packs[1].status, "SENT");
  assert.ok(packs[1].sentAt instanceof Date);
  assert.equal(audits.at(-1)?.action, "WHATSAPP_SEND_SUCCESS");

  const oldId = process.env.ULTRAMSG_INSTANCE_ID;
  const oldToken = process.env.ULTRAMSG_TOKEN;
  try {
    process.env.ULTRAMSG_INSTANCE_ID = "test-instance";
    process.env.ULTRAMSG_TOKEN = "test-token";
    const gateway = (body: unknown) => (async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
    const args = ["0123456789", "pack.pdf", Buffer.from("test"), "Welcome"] as const;
    assert.equal((await sendConfirmedDocument(...args, gateway({}))).sent, false);
    assert.equal((await sendConfirmedDocument(...args, gateway({ sent: "false" }))).sent, false);
    assert.equal((await sendConfirmedDocument(...args, gateway({ sent: "true" }))).sent, true);
  } finally {
    if (oldId === undefined) delete process.env.ULTRAMSG_INSTANCE_ID;
    else process.env.ULTRAMSG_INSTANCE_ID = oldId;
    if (oldToken === undefined) delete process.env.ULTRAMSG_TOKEN;
    else process.env.ULTRAMSG_TOKEN = oldToken;
  }
  console.log("Welcome pack lifecycle tests passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });