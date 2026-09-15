import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import express from "express";

type Account = {
  id: number;
  firstName: string;
  lastName: string;
  mobileNo: string;
  passwordHash: string;
  email?: string;
  province: string;
  department: string;
  acceptTerms: boolean;
  isActive: boolean;
  role: string;
  createdAt: Date;
};

/**
 * An isolated in-memory Prisma-shaped fixture. It has no database connection
 * and therefore cannot read, write, or delete development/production users.
 * $transaction serializes callbacks to model the advisory-lock critical path.
 */
class SyntheticSetupDatabase {
  accounts: Account[] = [];
  audits: Array<Record<string, unknown>> = [];
  private nextId = 1;
  private transactionTail: Promise<void> = Promise.resolve();

  ambassador = {
    count: async () => this.accounts.length,
    findUnique: async ({ where }: { where: { mobileNo?: string; id?: number } }) =>
      this.accounts.find((account) =>
        where.mobileNo ? account.mobileNo === where.mobileNo : account.id === where.id
      ) ?? null,
    create: async ({ data, select }: { data: Omit<Account, "id" | "createdAt">; select?: Record<string, boolean> }) => {
      const account: Account = { ...data, id: this.nextId++, createdAt: new Date() };
      this.accounts.push(account);
      if (!select) return account;
      return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, (account as any)[key]]));
    },
  };

  auditLog = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      this.audits.push(data);
      return data;
    },
  };

  async $transaction<T>(callback: (tx: this) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.transactionTail;
    this.transactionTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await callback(this);
    } finally {
      release();
    }
  }

  async $queryRaw(_strings: TemplateStringsArray, ..._values: unknown[]): Promise<unknown[]> {
    return [];
  }

  reset() {
    this.accounts = [];
    this.audits = [];
    this.nextId = 1;
  }
}

const database = new SyntheticSetupDatabase();
const originalSetupKey = process.env.FIRST_ADMIN_SETUP_KEY;
const originalJwtSecret = process.env.JWT_SECRET;

async function main() {
  (globalThis as any).prisma = database;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("base64url");
  const { default: authRoutes } = await import("../src/routes/auth");

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api/auth`;
  let requestNumber = 1;

  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${requestNumber++}`,
        ...(init.headers ?? {}),
      },
    });
    return { response, body: await response.json() as any };
  }

  const validPayload = {
    setupKey: crypto.randomBytes(32).toString("base64url"),
    firstName: "First",
    lastName: "Administrator",
    mobileNo: "0712345678",
    password: "SyntheticPassphrase!42",
    email: "first.admin@example.test",
  };

  try {
  // Disabled when the deployment owner has not configured the secret.
  delete process.env.FIRST_ADMIN_SETUP_KEY;
  database.reset();
  let result = await request("/setup-admin");
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data, { available: false, status: "NOT_CONFIGURED" });
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) });
  assert.equal(result.response.status, 403);
  assert.equal(database.accounts.length, 0);

  // A too-short configured secret is treated as disabled by both the
  // availability endpoint and the setup POST.
  process.env.FIRST_ADMIN_SETUP_KEY = "too-short";
  result = await request("/setup-admin");
  assert.deepEqual(result.body.data, { available: false, status: "NOT_CONFIGURED" });
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) });
  assert.equal(result.response.status, 403);

  process.env.FIRST_ADMIN_SETUP_KEY = validPayload.setupKey;

  // Invalid credentials and malformed bootstrap fields cannot create an account.
  database.reset();
  const wrongSetupKey = `${validPayload.setupKey.startsWith("a") ? "b" : "a"}${validPayload.setupKey.slice(1)}`;
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, setupKey: wrongSetupKey }) });
  assert.equal(result.response.status, 401);
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, setupKey: "short" }) });
  assert.equal(result.response.status, 400);
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, mobileNo: "712345678" }) });
  assert.equal(result.response.status, 400);
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, password: "short" }) });
  assert.equal(result.response.status, 400);
  assert.equal(database.accounts.length, 0);

  // A successful account is active ADMIN, audited without credentials, and
  // can use the existing normal login endpoint.
  database.reset();
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) });
  assert.equal(result.response.status, 201);
  assert.equal(database.accounts.length, 1);
  assert.equal(database.accounts[0].role, "ADMIN");
  assert.equal(database.accounts[0].isActive, true);
  assert.equal(await bcrypt.compare(validPayload.password, database.accounts[0].passwordHash), true);
  assert.deepEqual(database.audits[0].details, { role: "ADMIN", source: "FIRST_ADMIN_SETUP" });
  const auditJson = JSON.stringify(database.audits[0]);
  assert.doesNotMatch(auditJson, /SyntheticPassphrase|0712345678/);
  assert.equal(auditJson.includes(validPayload.setupKey), false);
  result = await request("/login", {
    method: "POST",
    body: JSON.stringify({ mobileNo: validPayload.mobileNo, password: validPayload.password }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.ambassador.role, "ADMIN");
  assert.ok(result.body.data.token);

  // Concurrent valid requests serialize: exactly one obtains the one-time role.
  database.reset();
  const concurrent = await Promise.all([
    request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) }),
    request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, mobileNo: "0723456789" }) }),
  ]);
  assert.deepEqual(concurrent.map(({ response }) => response.status).sort(), [201, 409]);
  assert.equal(database.accounts.length, 1);

  // An existing non-admin closes the path and a completed setup cannot repeat.
  database.reset();
  await database.ambassador.create({
    data: {
      firstName: "Existing",
      lastName: "Ambassador",
      mobileNo: "0734567890",
      passwordHash: await bcrypt.hash("ExistingPassphrase!42", 12),
      province: "GAUTENG",
      department: "Existing",
      acceptTerms: true,
      isActive: true,
      role: "AMBASSADOR",
    },
  });
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) });
  assert.equal(result.response.status, 409);
  assert.equal(database.accounts[0].role, "AMBASSADOR");

  database.reset();
  await request("/setup-admin", { method: "POST", body: JSON.stringify(validPayload) });
  result = await request("/setup-admin", { method: "POST", body: JSON.stringify({ ...validPayload, mobileNo: "0745678901" }) });
  assert.equal(result.response.status, 409);
  assert.equal(database.accounts.length, 1);

  console.log("First-admin setup synthetic integration tests passed.");
  } finally {
    if (originalSetupKey === undefined) delete process.env.FIRST_ADMIN_SETUP_KEY;
    else process.env.FIRST_ADMIN_SETUP_KEY = originalSetupKey;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});