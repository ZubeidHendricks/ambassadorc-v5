import assert from "node:assert/strict";
import { accountTypeCode, element, parseXml, soapCall } from "../src/integrations/netcash-soap";
import { keysAccepted, NetcashService, parseCredentials, serviceKeyRequest } from "../src/integrations/netcash";
import prisma from "../src/lib/prisma";

const key = "11111111-1111-1111-1111-111111111111";
const credentials = parseCredentials({ accountNumber: "50000000000", accountServiceKey: key });
const accepted = { AccountStatus: "001", ServiceInfo: { ServiceInfoResponse: { ServiceId: "5", ServiceKey: key, ServiceStatus: "001" } } };
function envelope(method: string, result: string) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><${method}Response><${method}Result>${result}</${method}Result></${method}Response></s:Body></s:Envelope>`;
}

async function main() {
  assert.equal(accountTypeCode("savings"), "2");
  assert.equal(accountTypeCode("current"), "1");
  assert.equal(accountTypeCode("cheque"), "1");
  assert.throws(() => accountTypeCode("unknown"));
  assert.throws(() => parseCredentials({ accountNumber: "50000000000", serviceKey: key }));
  assert.throws(() => parseCredentials({ accountNumber: "123", accountServiceKey: key }));
  assert.equal(element("X", '<&"'), "<X>&lt;&amp;&quot;</X>");
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY a "x">]><x>&a;</x>'));
  assert.equal(keysAccepted(accepted, credentials), true);
  assert.equal(keysAccepted({ ...accepted, AccountStatus: "201" }, credentials), false);
  assert.equal(keysAccepted({ ...accepted, ServiceInfo: {} }, credentials), false);
  assert.equal(keysAccepted(accepted, { ...credentials, debitOrderServiceKey: key }), false);
  assert.match(serviceKeyRequest(credentials), /<d:ServiceId>5<\/d:ServiceId>/);
  assert.ok(serviceKeyRequest(credentials).indexOf("MerchantAccount") < serviceKeyRequest(credentials).indexOf("ServiceInfoList"));

  let calls = 0;
  const mock = async (url: any, options: any) => {
    calls++;
    assert.equal(url, "https://ws.netcash.co.za/NIWS/niws_validation.svc");
    assert.match(options.headers.SOAPAction, /INIWS_Validation\/ValidateId/);
    assert.match(options.body, /<IdNumber>1234567890123<\/IdNumber>/);
    return new Response(envelope("ValidateId", "0"));
  };
  assert.equal(await soapCall("ValidateId", element("IdNumber", "1234567890123"), mock as typeof fetch), "0");
  await assert.rejects(soapCall("BatchFileUpload", "", mock as typeof fetch), /not enabled/);
  assert.equal(calls, 1);
  await assert.rejects(soapCall("ValidateId", "", async () => new Response("<html>bad</html>")), /missing/);
  await assert.rejects(soapCall("ValidateId", "", async () => new Response("<Envelope><Body><Fault>secret</Fault></Body></Envelope>")), /SOAP\/HTTP/);
  await assert.rejects(soapCall("ValidateId", "", async () => { throw new Error("secret"); }), /connection failed/);

  // In-memory persistence double: no DB or provider credentials are used.
  const row: any = { id: 1, name: "NETCASH", status: "ACTIVE", credentials, settings: {} };
  const originalFind = prisma.integrationConfig.findUnique;
  const originalUpdate = prisma.integrationConfig.updateMany;
  const originalFetch = globalThis.fetch;
  (prisma.integrationConfig as any).findUnique = async () => structuredClone(row);
  (prisma.integrationConfig as any).updateMany = async ({ where, data }: any) => {
    if (JSON.stringify(where.settings.equals) !== JSON.stringify(row.settings)) return { count: 0 };
    row.settings = structuredClone(data.settings);
    return { count: 1 };
  };
  const service = new NetcashService();
  try {
    let remoteCalls = 0;
    globalThis.fetch = async (_url: any, options: any) => {
      remoteCalls++;
      assert.match(options.headers["Content-Type"], /application\/soap\+xml/);
      assert.match(options.body, /2005\/08\/addressing/);
      return new Response(envelope("ValidateServiceKey",
        `<AccountStatus>001</AccountStatus><ServiceInfo><ServiceInfoResponse><ServiceId>5</ServiceId><ServiceKey>${key}</ServiceKey><ServiceStatus>001</ServiceStatus></ServiceInfoResponse></ServiceInfo>`));
    };
    await service.validateKeys();
    await service.validateKeys();
    assert.equal(remoteCalls, 1, "successful validation cached");
    globalThis.fetch = async () => { remoteCalls++; return new Response(envelope("ValidateServiceKey", "<AccountStatus>106</AccountStatus>")); };
    await assert.rejects(service.validateKeys(undefined, true), /not validate/);
    await assert.rejects(service.validateKeys(undefined, true), /paused/);
    assert.equal(remoteCalls, 2, "failed key not retried");
    await assert.rejects(new NetcashService().validateKeys(), /paused/, "guard survives service restart");

    row.settings = {};
    let resolveFetch!: () => void;
    globalThis.fetch = async () => { remoteCalls++; await new Promise<void>(r => { resolveFetch = r; }); return new Response(envelope("ValidateServiceKey", "<AccountStatus>201</AccountStatus>")); };
    const pending = service.validateKeys();
    await new Promise(r => setImmediate(r));
    await assert.rejects(service.validateKeys(), /paused/);
    resolveFetch();
    await assert.rejects(pending, /not validate/);

    row.settings = {};
    globalThis.fetch = async (_url: any, options: any) => options.body.includes("<ValidateServiceKey ")
      ? new Response(envelope("ValidateServiceKey", `<AccountStatus>001</AccountStatus><ServiceInfo><ServiceInfoResponse><ServiceId>5</ServiceId><ServiceKey>${key}</ServiceKey><ServiceStatus>001</ServiceStatus></ServiceInfoResponse></ServiceInfo>`))
      : new Response(envelope("ValidateBankAccount", "0"));
    const bank = await service.validateBankAccount("123456789", "51001", "current");
    assert.equal(bank.valid, true);
    assert.equal(bank.accountExists, null);
    assert.match(bank.responseMessage, /NOT been verified/);
    await assert.rejects(service.validateBankAccount("123456789", "470010", "current"), /Savings/);
    await assert.rejects(service.validateBankAccount("123456789", "1234567", "current"), /Branch/);
    console.log("Netcash SOAP tests passed: protocols, key validation, persistent cooldown, concurrency, CDV semantics and submission denylist.");
  } finally {
    prisma.integrationConfig.findUnique = originalFind;
    prisma.integrationConfig.updateMany = originalUpdate;
    globalThis.fetch = originalFetch;
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
