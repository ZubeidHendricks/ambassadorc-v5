/**
 * Read-only Netcash SOAP integration. Collection submissions remain disabled.
 * WSDLs: niws_partner.svc?singleWsdl and niws_validation.svc?singleWsdl.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../lib/prisma.js";
import { accountTypeCode, CONTRACT, element, parseXml, soapCall } from "./netcash-soap.js";
import { blockLegacyProvider } from "../providers/config";

type Credentials = {
  accountNumber: string;
  accountServiceKey: string;
  debitOrderServiceKey?: string;
  riskReportsServiceKey?: string;
  softwareVendorKey: string;
};
export interface Bank { code: string; name: string; universalBranchCode: string }

export interface Bank { code: string; name: string; universalBranchCode: string }

export interface Bank { code: string; name: string; universalBranchCode: string }

export interface Bank { code: string; name: string; universalBranchCode: string }
const KEY_FIELDS = ["accountServiceKey", "debitOrderServiceKey", "riskReportsServiceKey"] as const;
const SERVICE_IDS = ["5", "1", "3"];
const DEFAULT_SVK = "24ade73c-98cf-47b3-99be-cc7b867b3080"; // Public Netcash non-ISV key, not a secret.
const array = (value: any): any[] => value == null ? [] : Array.isArray(value) ? value : [value];
const object = (v: any): Record<string, any> => v && typeof v === "object" && !Array.isArray(v) ? v : {};

export function parseCredentials(input: unknown): Credentials {
  const c = object(input);
  if (!/^5\d{10}$/.test(c.accountNumber ?? "")) throw new Error("Netcash merchant account must be 11 digits starting with 5.");
  if (!c.accountServiceKey) throw new Error("An Account service key is required; the legacy serviceKey field is not assumed to be an Account key.");
  for (const field of [...KEY_FIELDS, "softwareVendorKey"]) {
    if (c[field] && (typeof c[field] !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(c[field])))
      throw new Error(`Netcash ${field} must be a valid GUID.`);
  }
  return { accountNumber: c.accountNumber, accountServiceKey: c.accountServiceKey,
    debitOrderServiceKey: c.debitOrderServiceKey || undefined, riskReportsServiceKey: c.riskReportsServiceKey || undefined,
    softwareVendorKey: c.softwareVendorKey || DEFAULT_SVK };
}
export function serviceKeyRequest(c: Credentials): string {
  const services = KEY_FIELDS.flatMap((field, i) => c[field]
    ? [`<d:ServiceInfo>${element("d:ServiceId", SERVICE_IDS[i])}${element("d:ServiceKey", c[field]!)}</d:ServiceInfo>`] : []).join("");
  return `<request xmlns:d="${CONTRACT}">${element("d:MerchantAccount", c.accountNumber)}<d:ServiceInfoList>${services}</d:ServiceInfoList>${element("d:SoftwareVendorKey", c.softwareVendorKey)}</request>`;
}
export function keysAccepted(result: any, c: Credentials): boolean {
  const services = array(result?.ServiceInfo?.ServiceInfoResponse);
  return result?.AccountStatus === "001" && KEY_FIELDS.every((field, i) =>
    !c[field] || services.some(s => s.ServiceId === SERVICE_IDS[i] && s.ServiceStatus === "001" && s.ServiceKey === c[field]));
}

export class NetcashService {
  async getConfig() {
    blockLegacyProvider();
    const row = await prisma.integrationConfig.findUnique({ where: { name: "NETCASH" } });
    if (!row) throw new Error("Netcash is not configured.");
    return row;
  }

  /**
   * Persistent compare-and-swap guard shared across instances and restarts.
   * Reserve eleven minutes BEFORE a credential-bearing request. Any rejected or
   * uncertain response retains the reservation, preventing automatic retry storms.
   */
  async validateKeys(input?: unknown, force = false): Promise<void> {
    const row = await this.getConfig();
    const c = parseCredentials(input ?? row.credentials);
    const fingerprint = createHash("sha256").update(JSON.stringify(c)).digest("hex");
    const settings = object(row.settings);
    const previous = object(settings.netcashValidation);
    const now = Date.now();
    if (Number(previous.blockedUntil) > now)
      throw new Error("Netcash validation is paused to prevent account lockout. Wait eleven minutes after the last attempt and check the keys before trying again.");
    if (!force && previous.fingerprint === fingerprint && now - Number(previous.validatedAt) < 24 * 60 * 60 * 1000) return;
    const reserved = { ...settings, netcashValidation: { blockedUntil: now + 11 * 60 * 1000 } };
    const claim = await prisma.integrationConfig.updateMany({
      where: { id: row.id, settings: { equals: row.settings ?? Prisma.DbNull } },
      data: { settings: reserved },
    });
    if (claim.count !== 1) throw new Error("Netcash validation is already running or configuration changed. Try again later.");
    const result = await soapCall("ValidateServiceKey", serviceKeyRequest(c));
    if (!keysAccepted(result, c))
      throw new Error("Netcash did not validate the merchant and every supplied service key (001 required). Keys were not saved; automatic retries are blocked.");
    await prisma.integrationConfig.updateMany({
      where: { id: row.id, settings: { equals: reserved } },
      data: { settings: { ...settings, netcashValidation: { fingerprint, validatedAt: Date.now(), blockedUntil: 0 } } },
    });
  }

  async testConnection() {
    try {
      await this.validateKeys(undefined, true);
      return { success: true, message: "Merchant and configured service keys validated by Netcash. Read-only checks only; collections remain disabled." };
    } catch (error: any) {
      return { success: false, message: error.message };
    }
  }

  private async validationCall(operation: string, fields: Record<string, string>) {
    const row = await this.getConfig();
    if (row.status !== "ACTIVE") throw new Error("Netcash is inactive. Configure and validate the Account service key first.");
    const c = parseCredentials(row.credentials);
    await this.validateKeys();
    const current = await this.getConfig();
    const settings = object(current.settings);
    if (Number(settings.netcashValidation?.blockedUntil) > Date.now())
      throw new Error("Another Netcash request is in progress or validation is paused.");
    const reserved = { ...settings, netcashValidation: { ...object(settings.netcashValidation), blockedUntil: Date.now() + 11 * 60 * 1000 } };
    const claim = await prisma.integrationConfig.updateMany({
      where: { id: current.id, settings: { equals: current.settings ?? Prisma.DbNull } },
      data: { settings: reserved },
    });
    if (claim.count !== 1) throw new Error("Another Netcash request is in progress. Try again later.");
    const result = await soapCall(operation, element("ServiceKey", c.accountServiceKey) +
      Object.entries(fields).map(([key, value]) => element(key, value)).join(""));
    if (result === "100") {
      throw new Error("Netcash rejected authentication. Further validation is paused for eleven minutes.");
    }
    if (result === "200") throw new Error("Netcash reported a service error. No automatic retry was made.");
    await prisma.integrationConfig.updateMany({
      where: { id: current.id, settings: { equals: reserved } }, data: { settings },
    });
    return result;
  }

  async validateBankAccount(accountNumber: string, branchCode: string, accountType: string) {
    if (typeof accountNumber !== "string" || !/^\d{4,11}$/.test(accountNumber)) throw new Error("Bank account must contain 4–11 digits.");
    if (typeof branchCode !== "string" || !/^\d{1,6}$/.test(branchCode)) throw new Error("Branch code must contain up to six digits.");
    const branch = branchCode.padStart(6, "0");
    const type = accountTypeCode(accountType);
    if (["470010", "460005", "678910"].includes(branch) && type !== "2")
      throw new Error("Capitec, Postbank and TymeBank require Savings (type 2).");
    if (branch === "198765" && ((accountNumber.startsWith("2") && type !== "2") || (accountNumber.startsWith("1") && type !== "1")))
      throw new Error("Nedbank account type does not match its account-number prefix.");
    const code = await this.validationCall("ValidateBankAccount", { AccountNumber: accountNumber, BranchCode: branch, AccountType: type });
    const messages: Record<string,string> = { "0": "Bank format/check-digit validation passed. Account existence, status and ownership have NOT been verified (AVS required).",
      "1": "Invalid branch code.", "2": "Account number failed check-digit validation.", "3": "Invalid account type.", "4": "Invalid input data." };
    if (typeof code !== "string" || !(code in messages)) throw new Error("Unexpected Netcash bank-validation result.");
    return { valid: code === "0", verificationType: "CDV", accountExists: null, accountOpen: null, idMatch: null,
      responseCode: code, responseMessage: messages[code] };
  }

  async validateIdNumber(idNumber: string) {
    if (typeof idNumber !== "string" || !/^\d{13}$/.test(idNumber)) throw new Error("ID number must contain exactly 13 digits.");
    // WSDL spelling is ValidateId, not ValidateID.
    const code = await this.validationCall("ValidateId", { IdNumber: idNumber });
    if (!["0", "1", "2", "3"].includes(code)) throw new Error("Unexpected Netcash ID-validation result.");
    return { valid: code === "0", responseCode: code, verificationType: "STRUCTURE_ONLY",
      responseMessage: code === "0" ? "ID structure is valid; identity and ownership have not been verified." : "ID structure validation failed." };
  }

  async getBankList(): Promise<Bank[]> {
    const result = await this.validationCall("GetBankListWithDefaultBranchCode", {});
    if (typeof result !== "string") throw new Error("Unexpected Netcash bank-list response.");
    const parsed = parseXml(result);
    const rows: any[] = [];
    const visit = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (node.BankName !== undefined && node.BranchCode !== undefined) rows.push(node);
      else Object.values(node).forEach(v => array(v).forEach(visit));
    };
    visit(parsed);
    if (!rows.length) throw new Error("Netcash returned no recognised bank records; check its response schema.");
    return rows.map(r => ({ code: String(r.BranchCode).padStart(6, "0"), name: String(r.BankName),
      universalBranchCode: String(r.BranchCode).padStart(6, "0") }));
  }
}
export const netcashService = new NetcashService();
