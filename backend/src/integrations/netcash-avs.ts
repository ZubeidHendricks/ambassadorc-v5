import { z } from "zod";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../lib/prisma";
import { requiredSecret } from "../providers/config";
import { tags, xmlLeaves } from "../providers/xml";

// Netcash's real-time AVS documentation, checked against NIWS_NIF singleWsdl.
export const AVS_SOURCE = "https://api.netcash.co.za/value-added-services/avs-real-time/";
export const AVS_BANKS = ["ABSA", "African Bank", "Capitec Bank", "Discovery Bank",
  "First National Bank", "Investec Bank", "Nedbank", "Sasfin Bank", "Standard Bank"] as const;
const confirmed = z.literal(true);
export const avsInput = z.object({
  bank: z.enum(AVS_BANKS),
  accountNumber: z.string().regex(/^\d{4,11}$/),
  branchCode: z.string().regex(/^\d{6}$/),
  accountType: z.enum(["Current", "Savings", "Transmission"]),
  enquiryName: z.string().trim().min(3).max(100).regex(/^[\x20-\x7e]+$/),
  idNumber: z.string().regex(/^\d{13}$/),
  accountReference: z.string().regex(/^[A-Za-z0-9-]{1,58}$/),
  serviceEnabledConfirmed: confirmed,
  bankSupportConfirmed: confirmed,
  consentConfirmed: confirmed,
  chargeAccepted: confirmed,
  chargeZar: z.number().finite().min(0).max(10000),
  confirmationReference: z.string().trim().min(3).max(120).regex(/^[\x20-\x7e]+$/),
}).strict().superRefine((v, ctx) => {
  if (v.bank === "Standard Bank" && v.accountNumber.length === 11 && v.branchCode !== "051001")
    ctx.addIssue({ code: "custom", message: "Standard Bank 11-digit accounts require branch 051001." });
  if (v.bank === "Capitec Bank" && v.accountType !== "Savings")
    ctx.addIssue({ code: "custom", message: "Capitec requires Savings." });
});

export type AvsInput = z.infer<typeof avsInput>;
export function avsEnvelope(input: AvsInput, key: string) {
  // Sequence and enum names (not numeric account types) are defined by the WSDL.
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><AVSRealtimeQuery xmlns="http://tempuri.org/">${tags({
    ServiceKey: key, AccountReference: input.accountReference, Extra1: "", Extra2: "", Extra3: "",
    BankAccountNumber: input.accountNumber, BranchCode: input.branchCode, BankAccountType: input.accountType,
    EnquiryName: input.enquiryName, Initials: "", IdNumber: input.idNumber, IsIdNumber: "true",
    PhoneNumber: "", Email: "",
  })}</AVSRealtimeQuery></s:Body></s:Envelope>`;
}
export function parseAvsResponse(xml: string) {
  const leaves = xmlLeaves(xml);
  const prefix = "ENVELOPE.BODY.AVSREALTIMEQUERYRESPONSE.AVSREALTIMEQUERYRESULT.";
  if (Object.keys(leaves).some(k => k.startsWith("ENVELOPE.BODY.FAULT")))
    throw new Error("Netcash returned a SOAP fault; result unavailable. Do not automatically retry.");
  const code = leaves[prefix + "ERRORCODE"];
  if (!["000", "100", "200", "203"].includes(code))
    throw new Error("Unrecognised AVS response; result unavailable. No automatic retry.");
  const offline = leaves[prefix + "OFFLINEREQUEST"] !== "false";
  const field = (name: string): "confirmed" | "not_confirmed" | "unavailable" =>
    code !== "000" || offline ? "unavailable" :
      leaves[prefix + name] === "Valid" ? "confirmed" :
        leaves[prefix + name] === "Invalid" ? "not_confirmed" : "unavailable";
  const checks = {
    accountExists: field("BANKACCOUNTNUMBERVALID"), accountActive: field("ACCOUNTACTIVE"),
    ownershipIdMatch: field("IDNUMBERMATCH"), surnameMatch: field("LASTNAMEMATCH"),
    acceptsDebits: field("ACCEPTSDEBITS"), acceptsCredits: field("ACCEPTSCREDITS"),
  };
  return { verificationType: "AVS" as const, responseCode: code, checks,
    ownershipVerified: checks.accountExists === "confirmed" && checks.accountActive === "confirmed" &&
      checks.ownershipIdMatch === "confirmed" && checks.surnameMatch === "confirmed",
    message: code === "000" ? "Enquiry returned. Review each bank result; unavailable is not approval."
      : code === "203" ? "Netcash rejected the enquiry inputs. Ownership is not verified."
        : "Netcash authentication or service failure. Results unavailable.",
    collectionsEnabled: false };
}

const obj = (v: unknown): Record<string, any> => v && typeof v === "object" && !Array.isArray(v) ? v as any : {};
export class NetcashAvsService {
  constructor(private db = prisma, private transport: typeof fetch = fetch) {}

  async preflight() {
    const row = await this.db.integrationConfig.findUnique({ where: { name: "NETCASH" } });
    return { configured: !!row, credentialConfigured: !!process.env.NETCASH_RISK_REPORTS_SERVICE_KEY?.trim(),
      supportedBanks: AVS_BANKS, source: AVS_SOURCE,
      blockedUntil: Number(obj(row?.settings).netcashAvsGuard?.blockedUntil) || 0,
      serviceEnablement: "Requires confirmation from your Netcash merchant portal or representative.",
      charges: "Contract-specific; confirm the per-enquiry charge with Netcash, including unsuccessful enquiries.",
      collectionsEnabled: false };
  }

  async verify(raw: unknown, userId: string) {
    const input = avsInput.parse(raw); // All confirmations checked before any provider call.
    const key = requiredSecret("NETCASH_RISK_REPORTS_SERVICE_KEY").trim();
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key))
      throw new Error("Risk Reports service key must be a valid GUID.");
    const row = await this.db.integrationConfig.findUnique({ where: { name: "NETCASH" } });
    if (!row) throw new Error("Netcash integration configuration is missing.");
    const settings = obj(row.settings);
    if (Number(settings.netcashAvsGuard?.blockedUntil) > Date.now() ||
        Number(settings.netcashValidation?.blockedUntil) > Date.now())
      throw new Error("Netcash is paused. Wait eleven minutes after the previous attempt; check its outcome before retrying.");
    // Persistent CAS prevents concurrent/double-click requests across instances.
    // Keep the reservation even on success: prevents duplicate charges and lockout.
    const reserved = { ...settings, netcashAvsGuard: { blockedUntil: Date.now() + 11 * 60_000 } };
    const claim = await this.db.integrationConfig.updateMany({
      where: { id: row.id, settings: { equals: row.settings ?? Prisma.DbNull } },
      data: { settings: reserved },
    });
    if (claim.count !== 1) throw new Error("Netcash configuration changed or another enquiry started. Refresh before continuing.");
    const audit = (action: string, details: object) => this.db.auditLog.create({ data: {
      userId, action, entity: "NetcashAVS", entityId: String(row.id),
      details: details as Prisma.InputJsonObject,
    } });
    // Never log SOAP, credentials, names, IDs or account numbers.
    await audit("NETCASH_AVS_AUTHORISED", { bank: input.bank, chargeZar: input.chargeZar,
      confirmationReferenceHash: createHash("sha256").update(input.confirmationReference).digest("hex"),
      serviceEnabledConfirmed: true, bankSupportConfirmed: true, consentConfirmed: true, chargeAccepted: true });
    try {
      const response = await this.transport("https://ws.netcash.co.za/NIWS/niws_nif.svc", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { "Content-Type": "text/xml; charset=utf-8",
          SOAPAction: '"http://tempuri.org/INIWS_NIF/AVSRealtimeQuery"' },
        body: avsEnvelope(input, key),
      });
      if (!response.ok) throw new Error("Provider HTTP failure");
      const result = parseAvsResponse(await response.text());
      await audit("NETCASH_AVS_RESULT", result);
      return result;
    } catch {
      await audit("NETCASH_AVS_UNAVAILABLE", { outcome: "unknown", automaticRetry: false });
      throw new Error("AVS result unavailable. The enquiry may have been charged. No automatic retry was made; check Netcash before retrying.");
    }
  }
}
export const netcashAvsService = new NetcashAvsService();
