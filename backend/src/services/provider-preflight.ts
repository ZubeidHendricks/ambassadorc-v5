import { z } from "zod";

export const providerPreflightInput = z.object({
  netcashSaleId: z.number().int().positive().max(2147483647),
  qlinkSaleId: z.number().int().positive().max(2147483647),
}).strict().refine(v => v.netcashSaleId !== v.qlinkSaleId, {
  message: "Select two different sales.",
});

type SaleSummary = {
  id: number; status: string; collectionMethod: string | null;
  department: string | null; persalNumber: string | null;
  qualityChecks: { status: string }[];
};

// Read-only initial checks, not export eligibility or permission to collect.
export function assessProviderSale(provider: "NETCASH" | "QLINK", saleId: number,
  sale: SaleSummary | null, configurationStatus: string | null) {
  const blockers: string[] = [];
  if (!sale) blockers.push("Native sale not found.");
  else {
    if (sale.collectionMethod !== (provider === "NETCASH" ? "DEBIT_ORDER" : "PERSAL"))
      blockers.push("Sale collection method does not match this provider.");
    if (sale.status !== "QA_APPROVED" || !sale.qualityChecks.some(q => q.status === "PASSED"))
      blockers.push("Sale needs QA approval and a passed QA check.");
    if (provider === "QLINK" && (!sale.department?.trim() || !sale.persalNumber?.trim()))
      blockers.push("PERSAL department and employee number are required.");
  }
  return {
    provider, saleId, configurationStatus: configurationStatus ?? "NOT_CONFIGURED",
    initialSaleChecksPassed: blockers.length === 0, saleBlockers: blockers,
    submissionReady: false,
    submissionBlockers: [
      ...(configurationStatus !== "ACTIVE" ? ["Provider configuration is not active."] : []),
      "Approved provider request/file schema and feedback contract are not installed.",
      "Provider test access, transport (API/XML/SFTP) and intermediary requirements must be confirmed.",
      "An approved submission adapter is not connected to native sales exports.",
    ],
    uncheckedRequirements: [
      "Mandate, banking/payroll authorization and provider-specific validation.",
      "Duplicate exports, repair/re-export eligibility and policy/document readiness.",
    ],
  };
}