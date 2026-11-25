import { requiredSecret, assertLiveAllowed } from "./config";
import { buildQlink, parseQlink, QLINK_QA_URL } from "./qlink-xml";
import { escapeXml, xmlLeaves } from "./xml";
import { parseBankValidation, parseUploadToken, parseLoadReport, buildNetcashFile, DebitRecord } from "./netcash-file";
import { parseNetcashStatement } from "./netcash-statement";
import { buildNetcashMandateFile, parseBatchStatus, MandateRecord } from "./netcash-mandate";
import { redact } from "./redact";
import { qlinkTransport } from "./qlink-transport";

type Audit = (kind: string, payload: unknown) => Promise<unknown>;
export type Transport = typeof fetch;
// No automatic retry: a transport timeout does not prove the provider did not act.
async function post(url: string, body: string, headers: Record<string,string>, audit: Audit, transport: Transport) {
  await audit("provider_request",redact({url,body}));
  try {
    const response = await transport(url,{method:"POST",headers,body,signal:AbortSignal.timeout(15_000),redirect:"error"});
    const text = await response.text();
    await audit("provider_response",redact({status:response.status,body:text}));
    if (!response.ok) throw new Error(`Provider HTTP ${response.status}`);
    if (text.length > 1_000_000) throw new Error("Provider response exceeds size limit");
    return text;
  } catch {
    await audit("provider_transport_failure",{outcome:"unknown",retry:false});
    throw new Error("Provider request failed; outcome unknown. Check audit and reconcile before retrying.");
  }
}
export class QlinkXmlClient {
  constructor(private audit: Audit, private transport: Transport = qlinkTransport()) {}
  async communicationTest(key: string, month: string) {
    const xml = buildQlink({trx:6,user:requiredSecret("QLINK_XML_USER"),password:requiredSecret("QLINK_XML_PASSWORD"),key,month});
    const response = parseQlink(await post(QLINK_QA_URL,xml,{"Content-Type":"text/xml; charset=us-ascii"},this.audit,this.transport));
    if (response.status !== "accepted") throw new Error(`Q-Link blocked: source IP ${response.sourceIp ?? "not returned"} is not whitelisted`);
    return response;
  }
  async employeeEnquiry() {
    throw new Error("Employee enquiry disabled until an approved test client and explicit go-ahead are supplied");
  }
  async submitDeduction(approved: boolean) {
    assertLiveAllowed(approved);
  }
  buildEnquiry(key: string, month: string, employeeNumber: string, idNumber = "", reference = "") {
    return buildQlink({trx:1,user:requiredSecret("QLINK_XML_USER"),password:requiredSecret("QLINK_XML_PASSWORD"),
      key,month,data:{EMPL_NO:employeeNumber,IDNO:idNumber,REFERENCE_NO:reference}});
  }
  buildDeduction(key: string, month: string, data: Record<string,string>) {
    return buildQlink({trx:5,user:requiredSecret("QLINK_XML_USER"),password:requiredSecret("QLINK_XML_PASSWORD"),key,month,data});
  }
  async maintainDeduction(approved: boolean) {
    assertLiveAllowed(approved);
  }
}
export class NetcashNiwsClient {
  constructor(private audit: Audit, private transport: Transport = fetch) {}
  buildBatch(records: DebitRecord[], name: string, actionDate: string) {
    return buildNetcashFile(records,name,actionDate,requiredSecret("NETCASH_DEBIT_ORDER_KEY"),
      process.env.NETCASH_SOFTWARE_VENDOR_KEY?.trim() || undefined);
  }
  // eMandate request file (instruction "Mandates"). Building sends nothing; upload it with the
  // existing gated BatchFileUpload method, which still requires live approval.
  buildMandates(records: MandateRecord[], name: string, date: string) {
    return buildNetcashMandateFile(records,name,date,requiredSecret("NETCASH_DEBIT_ORDER_KEY"),
      process.env.NETCASH_SOFTWARE_VENDOR_KEY?.trim() || undefined);
  }
  // Read-only: last 10 debit order batches and their authorisation status.
  async retrieveBatchStatus() {
    return parseBatchStatus(await this.call("niws_nif","RetrieveBatchStatus",{
      ServiceKey:requiredSecret("NETCASH_DEBIT_ORDER_KEY") }));
  }
  private async call(service: "niws_nif"|"niws_validation", method: string, args: Record<string,string>) {
    const interfaceName = service === "niws_nif" ? "INIWS_NIF" : "INIWS_Validation";
    const body = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><${method} xmlns="http://tempuri.org/">${Object.entries(args).map(([k,v])=>`<${k}>${escapeXml(v)}</${k}>`).join("")}</${method}></s:Body></s:Envelope>`;
    const reply = await post(`https://ws.netcash.co.za/NIWS/${service}.svc`,body,
      {"Content-Type":"text/xml; charset=utf-8",SOAPAction:`"http://tempuri.org/${interfaceName}/${method}"`},this.audit,this.transport);
    const leaves = xmlLeaves(reply);
    const entry = Object.entries(leaves).find(([k])=>k.endsWith(`.${method.toUpperCase()}RESULT`));
    if (!entry) throw new Error("Netcash response missing result or SOAP fault");
    return entry[1];
  }
  async validateBankAccount(account: string, branch: string, type: string) {
    if (!/^\d{4,11}$/.test(account) || !/^\d{6}$/.test(branch) || !/^[12]$/.test(type)) throw new Error("Invalid bank-format input");
    return parseBankValidation(await this.call("niws_validation","ValidateBankAccount",{
      ServiceKey:requiredSecret("NETCASH_ACCOUNT_SERVICE_KEY"),AccountNumber:account,BranchCode:branch,AccountType:type }));
  }
  async uploadBatch(_file: string, approved: boolean) {
    assertLiveAllowed(approved);
    // No authorise/release method exists in this client. Portal release remains manual.
    return parseUploadToken(await this.call("niws_nif","BatchFileUpload",{
      ServiceKey:requiredSecret("NETCASH_DEBIT_ORDER_KEY"),File:_file }));
  }
  async uploadReport(token: string) {
    if (!/^\d+\.\d+\.\d+\.\d+\.\d+$/.test(token)) throw new Error("Invalid file token");
    return parseLoadReport(await this.call("niws_nif","RequestFileUploadReport",{
      ServiceKey:requiredSecret("NETCASH_DEBIT_ORDER_KEY"),FileToken:token }));
  }
  async requestStatement(date: string) {
    if (!/^\d{8}$/.test(date) || date >= new Date().toISOString().slice(0,10).replace(/-/g,"")) throw new Error("Statement date must be in the past, CCYYMMDD");
    const result = await this.call("niws_nif","RequestMerchantStatement",{
      ServiceKey:requiredSecret("NETCASH_ACCOUNT_SERVICE_KEY"),FromActionDate:date });
    if (["100","101","102","200"].includes(result) || !/^\d{6,}$/.test(result)) throw new Error("Netcash rejected statement request");
    return {pollingId:result};
  }
  async retrieveStatement(pollingId: string) {
    if (!/^\d{6,}$/.test(pollingId)) throw new Error("Invalid statement polling ID");
    const result = await this.call("niws_nif","RetrieveMerchantStatement",{
      ServiceKey:requiredSecret("NETCASH_ACCOUNT_SERVICE_KEY"),PollingId:pollingId });
    if (["100","200"].includes(result)) throw new Error("Netcash rejected statement retrieval");
    if(result === "FILE NOT READY" || result === "NO CHANGE") return {status:"pending",rows:[]};
    return {status:"received",rows:parseNetcashStatement(result)};
  }
}
