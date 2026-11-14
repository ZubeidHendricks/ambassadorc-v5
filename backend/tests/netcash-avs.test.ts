import { test } from "node:test";
import assert from "node:assert/strict";
import { avsInput, avsEnvelope, parseAvsResponse, NetcashAvsService } from "../src/integrations/netcash-avs";

const input = {
  bank: "Standard Bank", accountNumber: "12345678901", branchCode: "051001", accountType: "Savings",
  enquiryName: "Test & Example", idNumber: "0000000000000", accountReference: "TEST-AVS",
  serviceEnabledConfirmed: true, bankSupportConfirmed: true, consentConfirmed: true, chargeAccepted: true,
  chargeZar: 2.50, confirmationReference: "TEST-TARIFF",
};
const xml = (fields = "", code = "000", offline = "false") =>
  `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><AVSRealtimeQueryResponse><AVSRealtimeQueryResult><ErrorCode>${code}</ErrorCode><OfflineRequest>${offline}</OfflineRequest>${fields}</AVSRealtimeQueryResult></AVSRealtimeQueryResponse></s:Body></s:Envelope>`;
const confirmed = ["BankAccountNumberValid", "AccountActive", "IdNumberMatch", "LastNameMatch"]
  .map(k => `<${k}>Valid</${k}>`).join("");

test("all explicit permissions and supported banks required before a provider request", () => {
  assert(avsInput.safeParse(input).success);
  for (const key of ["serviceEnabledConfirmed", "bankSupportConfirmed", "consentConfirmed", "chargeAccepted"])
    assert(!avsInput.safeParse({ ...input, [key]: false }).success);
  for (const bank of ["Postbank", "Bank of Athens", "Mercantile Bank", "Bidvest Bank"])
    assert(!avsInput.safeParse({ ...input, bank }).success);
  assert(!avsInput.safeParse({ ...input, branchCode: "123456" }).success);
  assert(!avsInput.safeParse({ ...input, chargeZar: undefined }).success);
  assert(!avsInput.safeParse({ ...input, chargeZar: -1 }).success);
});

test("SOAP uses Risk Reports key, WSDL sequence, enums and escaping", () => {
  const body = avsEnvelope(avsInput.parse(input), "test-risk-key");
  assert.match(body, /<ServiceKey>test-risk-key<\/ServiceKey>/);
  assert.match(body, /<BankAccountType>Savings<\/BankAccountType>/);
  assert.match(body, /<EnquiryName>Test &amp; Example<\/EnquiryName>/);
  assert.match(body, /<IdNumber>0000000000000<\/IdNumber><IsIdNumber>true/);
  assert(body.indexOf("<Extra1>") < body.indexOf("<BankAccountNumber>"));
});

test("AVS success alone never establishes ownership; checks remain separate", () => {
  const result = parseAvsResponse(xml());
  assert.equal(result.ownershipVerified, false);
  assert.equal(result.checks.accountExists, "unavailable");
  assert.equal(parseAvsResponse(xml(confirmed)).ownershipVerified, true);
  const mismatch = parseAvsResponse(xml(confirmed.replace("<IdNumberMatch>Valid", "<IdNumberMatch>Invalid")));
  assert.equal(mismatch.checks.accountActive, "confirmed");
  assert.equal(mismatch.checks.ownershipIdMatch, "not_confirmed");
  assert.equal(mismatch.ownershipVerified, false);
});

test("nil, not applicable, offline, provider errors and unexpected fields cannot approve", () => {
  for (const value of ["", "NotApplicable", "Unknown"])
    assert.equal(parseAvsResponse(xml(`<IdNumberMatch>${value}</IdNumberMatch>`)).checks.ownershipIdMatch, "unavailable");
  for (const code of ["100", "200", "203"])
    assert.equal(parseAvsResponse(xml(confirmed, code)).checks.accountExists, "unavailable");
  for (const offline of ["true", "", "unknown"])
    assert.equal(parseAvsResponse(xml(confirmed, "000", offline)).ownershipVerified, false);
  assert.throws(() => parseAvsResponse(xml(confirmed, "999")));
  assert.throws(() => parseAvsResponse(xml("<IdNumberMatch>Valid</IdNumberMatch><IdNumberMatch>Invalid</IdNumberMatch>")));
  assert.throws(() => parseAvsResponse('<!DOCTYPE a [<!ENTITY b "x">]><a/>'));
  assert.throws(() => parseAvsResponse("<Envelope><Body><Fault><x>secret</x></Fault></Body></Envelope>"));
});

test("persistent reservation prevents double charges; failures retain cooldown; audits omit PII", async () => {
  // Isolated in-memory DB and injected HTTP transport: never contact Netcash.
  const old = process.env.NETCASH_RISK_REPORTS_SERVICE_KEY;
  process.env.NETCASH_RISK_REPORTS_SERVICE_KEY = "00000000-0000-0000-0000-000000000000";
  try {
    let row: any = { id: 1, settings: {} };
    const audits: any[] = [];
    let calls = 0;
    const db: any = {
      integrationConfig: {
        findUnique: async () => structuredClone(row),
        updateMany: async ({ where, data }: any) => {
          if (JSON.stringify(where.settings.equals) !== JSON.stringify(row.settings)) return { count: 0 };
          row.settings = data.settings;
          return { count: 1 };
        },
      },
      auditLog: { create: async ({ data }: any) => { audits.push(data); return data; } },
    };
    const transport: typeof fetch = async (_url, init) => {
      calls++;
      assert.match(String(init?.body), /<ServiceKey>00000000/);
      return new Response(xml(confirmed));
    };
    const service = new NetcashAvsService(db, transport);
    await service.preflight(); assert.equal(calls, 0);
    await assert.rejects(() => service.verify({ ...input, consentConfirmed: false }, "test-admin"));
    assert.equal(calls, 0);
    const results = await Promise.allSettled([service.verify(input, "test-admin"), service.verify(input, "test-admin")]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(calls, 1);
    await assert.rejects(() => new NetcashAvsService(db, transport).verify(input, "test-admin"), /paused/);
    assert(!JSON.stringify(audits).includes(input.accountNumber));
    assert(!JSON.stringify(audits).includes(input.idNumber));
    assert(!JSON.stringify(audits).includes(input.enquiryName));
    row.settings = {};
    const failing = new NetcashAvsService(db, async () => { calls++; throw new Error("secret provider failure"); });
    await assert.rejects(() => failing.verify(input, "test-admin"), /may have been charged/);
    await assert.rejects(() => failing.verify(input, "test-admin"), /paused/);
    assert.equal(calls, 2);
    assert.equal(audits.at(-1).action, "NETCASH_AVS_UNAVAILABLE");
  } finally {
    if (old === undefined) delete process.env.NETCASH_RISK_REPORTS_SERVICE_KEY;
    else process.env.NETCASH_RISK_REPORTS_SERVICE_KEY = old;
  }
});
