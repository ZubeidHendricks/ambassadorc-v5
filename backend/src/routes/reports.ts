import { Router, Request, Response } from "express";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { hasSyncTables } from "../lib/syncCheck";
import { nextSastPeriodMonth, sastPeriodMonth } from "../services/activation-remuneration";
import {
  FOXPRO_STATUS_CASE_SQL,
  FOXPRO_STATUS_DEFINITIONS,
  foxProStatusLabel,
} from "../lib/foxproStatus";
import { buildHistoricalGlobalBook, HistoricalGlobalBookReport } from "../services/historical-global-book";
import { requireFreshAdmin } from "../services/require-fresh-admin";

const router = Router();

router.use(authenticate);

function requireAdmin(req: Request, res: Response): boolean {
  const user = (req as any).ambassador;
  if (!user || user.role !== "ADMIN") {
    res.status(403).json({ success: false, error: "Admin access required" });
    return false;
  }
  return true;
}

const moneyFormat = '"R"#,##0.00;[Red]-"R"#,##0.00';
const integerFormat = '#,##0';

type NumericLike = number | string | null;
type DateLike = Date | string | null;

interface ReportPeriod {
  year: number;
  month?: number;
  label: string;
}

interface ExportStatusSummaryRow {
  productName: string;
  premiumAmount: NumericLike;
  statusGroup: string;
  count: number;
  estimatedPremium: NumericLike;
}

interface ExportStatusDetailRow {
  id: number;
  clientName: string;
  idNumber: string;
  cellphone: string;
  productName: string;
  premiumAmount: NumericLike;
  agentName: string;
  source?: string | null;
  imported?: boolean;
  rawStatus: string;
  subStatus: string;
  statusGroup: string;
  lastOutcome: string | null;
  lastUpdated: DateLike;
  dateLoaded: DateLike;
  syncedAt: DateLike;
}

interface MonthlyPremiumPreview {
  year: number;
  month: number | null;
  generatedAt: string;
  source: string;
  rows: Array<{ productName: string; premiumAmount: string | null; collectionMethod: string; capturedSales: number }>;
  unavailable: string;
}

// Native capture records contain a collection method and a quoted premium, but
// neither provider settlement nor verified banked/failed collection outcomes.
// Never turn QA, cancellation or policy activation into payment evidence.
async function buildMonthlyPremiumPreview(period: ReportPeriod): Promise<MonthlyPremiumPreview> {
  const start = new Date(Date.UTC(period.year, period.month ? period.month - 1 : 0, 1));
  const end = new Date(Date.UTC(period.year, period.month ?? 12, 1));
  const sales = await prisma.sale.findMany({
    where: {
      createdAt: { gte: start, lt: end },
      OR: [{ source: null }, { source: { not: { startsWith: "HISTORICAL_REGISTER:" } } }],
    },
    select: { source: true, premiumAmount: true, collectionMethod: true, product: { select: { name: true } } },
  });
  const grouped = new Map<string, MonthlyPremiumPreview["rows"][number]>();
  for (const sale of sales) {
    if (isHistoricalRegisterSource(sale.source)) continue;
    const productName = sale.product?.name ?? "Unknown product";
    const premiumAmount = sale.premiumAmount?.toString() ?? null;
    const collectionMethod = sale.collectionMethod === "DEBIT_ORDER" ? "Debit Order (provider unverified)"
      : sale.collectionMethod === "PERSAL" ? "PERSAL" : "Unspecified / other";
    const key = JSON.stringify([productName, premiumAmount, collectionMethod]);
    const row = grouped.get(key) ?? { productName, premiumAmount, collectionMethod, capturedSales: 0 };
    row.capturedSales++;
    grouped.set(key, row);
  }
  return {
    year: period.year, month: period.month ?? null, generatedAt: new Date().toISOString(),
    source: "Native sales capture (createdAt); excludes historical register promotions",
    rows: [...grouped.values()].sort((a, b) => a.productName.localeCompare(b.productName) || a.collectionMethod.localeCompare(b.collectionMethod)),
    unavailable: "Banked revenue, successful/failed collections and lost revenue are unavailable: native sales capture has no verified provider settlement mapping. Captured sales are not exported or collected sales.",
  };
}

interface GlobalBookRow {
  code: string;
  description: string;
  month: number;
  count: number;
  amount: NumericLike;
}

interface ProductBookRow {
  productName: string;
  month: number;
  count: number;
  amount: NumericLike;
}

const nativeSalesStatusToFoxProGroup: Record<string, string> = {
  NEW: "new",
  QA_PENDING: "qa_pending",
  QA_APPROVED: "qa_passed",
  ACTIVE: "qlink_uploaded",
  QA_REJECTED: "repair",
  CANCELLED: "cancelled",
};

let hasSyncSagepayTransactionsCache: boolean | null = null;

async function hasSyncSagepayTransactions(): Promise<boolean> {
  if (hasSyncSagepayTransactionsCache !== null) return hasSyncSagepayTransactionsCache;
  try {
    await prisma.$queryRaw`SELECT 1 FROM sync_sagepay_transactions LIMIT 1`;
    hasSyncSagepayTransactionsCache = true;
  } catch {
    hasSyncSagepayTransactionsCache = false;
  }
  return hasSyncSagepayTransactionsCache;
}

function dateStamp() {
  return new Date().toISOString().split("T")[0];
}

function parseReportPeriod(req: Request): ReportPeriod {
  const sastNow = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const year = Math.max(2000, Math.min(2100, parseInt(req.query.year as string) || sastNow.getUTCFullYear()));
  const requestedMonth = parseInt(req.query.month as string);
  const month = requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : undefined;
  const label = month
    ? `${new Date(year, month - 1, 1).toLocaleString("en-ZA", { month: "long" })} ${year}`
    : `Full year ${year}`;
  return { year, month, label };
}

function syncPeriodWhere(dateExpression: string, period: ReportPeriod) {
  const monthSql = period.month ? ` AND EXTRACT(MONTH FROM ${dateExpression}) = ${period.month}` : "";
  return `EXTRACT(YEAR FROM ${dateExpression}) = ${period.year}${monthSql}`;
}

function dateInReportPeriod(date: Date, period: ReportPeriod) {
  if (date.getFullYear() !== period.year) return false;
  return period.month ? date.getMonth() + 1 === period.month : true;
}

function sastReportBounds(period: ReportPeriod) {
  const start = sastPeriodMonth(new Date(Date.UTC(period.year, (period.month ?? 1) - 1, 15)));
  const end = period.month
    ? nextSastPeriodMonth(start)
    : sastPeriodMonth(new Date(Date.UTC(period.year + 1, 0, 15)));
  return { start, end };
}

function fullName(first?: string | null, last?: string | null) {
  return `${first ?? ""} ${last ?? ""}`.trim() || "Unknown";
}

function isHistoricalRegisterSource(source?: string | null) {
  return source?.startsWith("HISTORICAL_REGISTER:") ?? false;
}

function nativeSaleAgentName(sale: {
  source?: string | null;
  capturedBy?: string | null;
  agent?: { firstName?: string | null; lastName?: string | null } | null;
}) {
  return isHistoricalRegisterSource(sale.source)
    ? sale.capturedBy?.trim() || "Unassigned"
    : fullName(sale.agent?.firstName, sale.agent?.lastName);
}

function reportStatusLabel(group: string) {
  return group === "historical_import"
    ? "Historical import (unverified)"
    : foxProStatusLabel(group);
}

function productPremiumSql(alias = "s", includeSourceFallback = false) {
  const sourceFallback = includeSourceFallback
    ? `COALESCE((
      SELECT ABS(sp."Amount"::numeric)
      FROM sync_sagepay_transactions sp
      WHERE sp."IdNumber" = ${alias}."IDNumber"
        AND sp."Amount" ~ '^-?[0-9]+(\\.[0-9]+)?$'
      ORDER BY sp."Date" DESC NULLS LAST, sp._synced_at DESC
      LIMIT 1
    ), 0)`
    : "0";
  return `CASE
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%24%basic%' THEN 259
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%24%plus%' THEN 349
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%basic%' THEN 179
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%plus%' THEN 299
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%five-in-one%' OR COALESCE(${alias}."ProductName", '') ILIKE '%five in one%' THEN 199
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%life saver 24%' OR COALESCE(${alias}."ProductName", '') ILIKE '%lifesaver 24%' THEN 199
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%' THEN 129
    ELSE ${sourceFallback}
  END`;
}

function statusCaseSql(alias = "s") {
  return FOXPRO_STATUS_CASE_SQL
    .replaceAll('"Status"', `${alias}."Status"`)
    .replaceAll('"SubStatus"', `${alias}."SubStatus"`);
}

function prepareWorksheet(sheet: ExcelJS.Worksheet, headerColor = "FF1E40AF") {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columnCount },
  };
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: headerColor } };
  row.alignment = { vertical: "middle" };
}

function styleNumberColumns(sheet: ExcelJS.Worksheet, keys: string[], format = integerFormat) {
  for (const key of keys) {
    const column = sheet.getColumn(key);
    column.numFmt = format;
  }
}

function runReportQuery<T>(sql: string) {
  return prisma.$queryRaw<T>(Prisma.raw(sql));
}

async function sendWorkbook(res: Response, workbook: ExcelJS.Workbook, filename: string) {
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}_${dateStamp()}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}

async function getSyncExportStatusData(period: ReportPeriod): Promise<{ summaryRows: ExportStatusSummaryRow[]; detailRows: ExportStatusDetailRow[] }> {
  const groupSql = statusCaseSql("s");
  const premiumSql = productPremiumSql("s", await hasSyncSagepayTransactions());
  const activityDateSql = `COALESCE(s."LastUpdated", s."DateLoaded", s._synced_at)`;
  const periodWhere = syncPeriodWhere(activityDateSql, period);
  const [summaryRows, detailRows] = await Promise.all([
    runReportQuery<ExportStatusSummaryRow[]>(
      `SELECT COALESCE(s."ProductName", 'Unknown') as "productName",
              ${premiumSql}::numeric as "premiumAmount",
              ${groupSql} as "statusGroup",
              COUNT(*)::integer as count,
              SUM(${premiumSql})::numeric as "estimatedPremium"
       FROM sync_sales_data s
       WHERE ${periodWhere}
       GROUP BY COALESCE(s."ProductName", 'Unknown'), ${premiumSql}, ${groupSql}
       ORDER BY "productName", "statusGroup"`
    ),
    runReportQuery<ExportStatusDetailRow[]>(
      `SELECT s._sync_id::integer as id,
              CONCAT(COALESCE(s."FirstName", ''), ' ', COALESCE(s."LastName", '')) as "clientName",
              COALESCE(s."IDNumber", '') as "idNumber",
              COALESCE(s."CellPhone", '') as "cellphone",
              COALESCE(s."ProductName", 'Unknown') as "productName",
              ${premiumSql}::numeric as "premiumAmount",
              COALESCE(s."SalesAgentUserName", '') as "agentName",
              COALESCE(s."Status", 'Unknown') as "rawStatus",
              COALESCE(s."SubStatus", '') as "subStatus",
              ${groupSql} as "statusGroup",
              s."LastOutcome" as "lastOutcome",
              s."LastUpdated" as "lastUpdated",
              s."DateLoaded" as "dateLoaded",
              s._synced_at as "syncedAt"
       FROM sync_sales_data s
       WHERE ${periodWhere}
       ORDER BY s."LastUpdated" DESC NULLS LAST, s._synced_at DESC`
    ),
  ]);
  return { summaryRows, detailRows };
}

async function getNativeExportStatusData(period: ReportPeriod): Promise<{ summaryRows: ExportStatusSummaryRow[]; detailRows: ExportStatusDetailRow[] }> {
  const sales = await prisma.sale.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      client: { select: { firstName: true, lastName: true, idNumber: true, cellphone: true } },
      product: { select: { name: true, premiumAmount: true } },
      agent: { select: { firstName: true, lastName: true } },
    },
  });
  const summary = new Map<string, ExportStatusSummaryRow>();
  const detailRows: ExportStatusDetailRow[] = sales.filter((sale) => dateInReportPeriod(sale.updatedAt ?? sale.createdAt, period)).map((sale) => {
    const productName = sale.product?.name ?? "Unknown";
    // Native captured premium is authoritative. Product-name defaults must not
    // manufacture a premium for promoted register rows whose amount is unknown.
    const premiumAmount = sale.premiumAmount === null ? null : Number(sale.premiumAmount);
    const imported = isHistoricalRegisterSource(sale.source);
    const statusGroup = imported
      ? "historical_import"
      : nativeSalesStatusToFoxProGroup[String(sale.status)] ?? "new";
    const key = `${productName}|${premiumAmount}|${statusGroup}`;
    const existing = summary.get(key) ?? {
      productName,
      premiumAmount,
      statusGroup,
      count: 0,
      estimatedPremium: premiumAmount === null ? null : 0,
    };
    existing.count += 1;
    if (premiumAmount !== null) {
      existing.estimatedPremium = Number(existing.estimatedPremium) + premiumAmount;
    }
    summary.set(key, existing);
    return {
      id: sale.id,
      clientName: fullName(sale.client?.firstName, sale.client?.lastName),
      idNumber: sale.client?.idNumber ?? "",
      cellphone: sale.client?.cellphone ?? "",
      productName,
      premiumAmount,
      agentName: nativeSaleAgentName(sale),
      source: sale.source,
      imported,
      rawStatus: String(sale.status),
      subStatus: "",
      statusGroup,
      lastOutcome: "",
      lastUpdated: sale.updatedAt,
      dateLoaded: sale.createdAt,
      syncedAt: sale.createdAt,
    };
  });
  return { summaryRows: [...summary.values()], detailRows };
}

async function getSyncGlobalBookRows(period: ReportPeriod): Promise<{ rows: GlobalBookRow[]; productRows: ProductBookRow[] }> {
  const groupSql = statusCaseSql("s");
  const premiumSql = productPremiumSql("s", await hasSyncSagepayTransactions());
  const activityDateSql = `COALESCE(s."LastUpdated", s."DateLoaded", s._synced_at)`;
  const periodWhere = syncPeriodWhere(activityDateSql, period);
  const rows = await runReportQuery<GlobalBookRow[]>(
    `WITH sales AS (
       SELECT COALESCE(s."ProductName", 'Unknown') as "productName",
              ${premiumSql}::numeric as "premiumAmount",
              ${groupSql} as "statusGroup",
              COALESCE(s."LastUpdated", s."DateLoaded", s._synced_at) as "activityDate"
       FROM sync_sales_data s
       WHERE ${periodWhere}
     )
     SELECT code,
            description,
            month,
            COUNT(*)::integer as count,
            SUM("premiumAmount")::numeric as amount
     FROM (
       SELECT CASE
                WHEN "statusGroup" IN ('qlink_uploaded', 'qa_passed', 'exported_awaiting_outcome') THEN 'QREC'
                WHEN "statusGroup" = 'cancelled' THEN 'QTOS'
                ELSE 'QNEW'
              END as code,
              CASE
                WHEN "statusGroup" IN ('qlink_uploaded', 'qa_passed', 'exported_awaiting_outcome') THEN 'Recurring Premium'
                WHEN "statusGroup" = 'cancelled' THEN 'Termination of service'
                ELSE 'New Deduction'
              END as description,
              EXTRACT(MONTH FROM "activityDate")::integer as month,
              "premiumAmount"
       FROM sales
     ) grouped
     GROUP BY code, description, month
     ORDER BY code, month`
  );
  const productRows = await runReportQuery<ProductBookRow[]>(
    `SELECT COALESCE(s."ProductName", 'Unknown') as "productName",
            EXTRACT(MONTH FROM COALESCE(s."LastUpdated", s."DateLoaded", s._synced_at))::integer as month,
            COUNT(*)::integer as count,
            SUM(${premiumSql})::numeric as amount
     FROM sync_sales_data s
     WHERE ${periodWhere}
     GROUP BY COALESCE(s."ProductName", 'Unknown'), month
     ORDER BY "productName", month`
  );
  return { rows, productRows };
}

async function getNativeGlobalBookRows(period: ReportPeriod): Promise<{ rows: GlobalBookRow[]; productRows: ProductBookRow[] }> {
  const policies = await prisma.policy.findMany({
    include: { product: { select: { name: true } } },
  });
  const summary = new Map<string, GlobalBookRow>();
  const products = new Map<string, ProductBookRow>();
  for (const policy of policies) {
    if (policy.policyNumber.startsWith("REGISTER-")) continue;
    const activityDate = policy.updatedAt ?? policy.createdAt;
    if (!dateInReportPeriod(activityDate, period)) continue;
    const month = activityDate.getMonth() + 1;
    const status = String(policy.status);
    const code = status === "ACTIVE" ? "QREC" : ["LAPSED", "CANCELLED"].includes(status) ? "QTOS" : "QNEW";
    const description = code === "QREC" ? "Recurring Premium" : code === "QTOS" ? "Termination of service" : "New Deduction";
    const amount = Number(policy.premiumAmount ?? 0);
    const summaryKey = `${code}|${month}`;
    const summaryRow = summary.get(summaryKey) ?? { code, description, month, count: 0, amount: 0 };
    summaryRow.count += 1;
    summaryRow.amount = Number(summaryRow.amount) + amount;
    summary.set(summaryKey, summaryRow);
    const productName = policy.product?.name ?? "Unknown";
    const productKey = `${productName}|${month}`;
    const productRow = products.get(productKey) ?? { productName, month, count: 0, amount: 0 };
    productRow.count += 1;
    productRow.amount = Number(productRow.amount) + amount;
    products.set(productKey, productRow);
  }
  return { rows: [...summary.values()], productRows: [...products.values()] };
}

function addDictionarySheet(workbook: ExcelJS.Workbook) {
  const sheet = workbook.addWorksheet("Status Dictionary");
  sheet.columns = [
    { header: "Group", key: "group", width: 26 },
    { header: "Label", key: "label", width: 32 },
    { header: "Stage", key: "stage", width: 24 },
    { header: "Action", key: "action", width: 42 },
    { header: "Examples", key: "examples", width: 60 },
    { header: "Description", key: "description", width: 70 },
  ];
  for (const item of FOXPRO_STATUS_DEFINITIONS) {
    sheet.addRow({ ...item, examples: item.examples.join(", ") });
  }
  prepareWorksheet(sheet, "FF334155");
}

function addMetadataSheet(workbook: ExcelJS.Workbook, reportName: string, dataSource: "Synced FoxPro tables" | "Native fallback tables", period?: ReportPeriod) {
  const sheet = workbook.addWorksheet("Report Metadata");
  sheet.columns = [
    { header: "Field", key: "field", width: 28 },
    { header: "Value", key: "value", width: 80 },
  ];
  sheet.addRows([
    { field: "Report", value: reportName },
    ...(period ? [{ field: "Reporting Period", value: period.label }] : []),
    { field: "Generated At", value: new Date().toISOString() },
    { field: "Data Source", value: dataSource },
    { field: "Fallback Note", value: dataSource === "Native fallback tables" ? "Synced FoxPro tables were unavailable, so this workbook uses native application records with reduced FoxPro granularity." : "Workbook uses synced FoxPro operational records." },
  ]);
  prepareWorksheet(sheet, "FF475569");
}

// ─── GET /api/reports/ambassador-earnings — activation-ledger audit workbook ─

router.get("/ambassador-earnings", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;

  try {
    const period = parseReportPeriod(req);
    const { start, end } = sastReportBounds(period);
    const ambassadors = await prisma.ambassador.findMany({
      where: {
        OR: [
          { referrals: { some: { createdAt: { gte: start, lt: end } } } },
          { activationEarnings: { some: { periodMonth: { gte: start, lt: end } } } },
          { activationBonuses: { some: { periodMonth: { gte: start, lt: end } } } },
          {
            ambassadorPayments: {
              some: {
                type: "ACTIVATION_LEDGER",
                activationPeriodMonth: { gte: start, lt: end },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        mobileNo: true,
        province: true,
        department: true,
        isActive: true,
        role: true,
        referrals: {
          where: { createdAt: { gte: start, lt: end } },
          select: { id: true },
        },
        activationEarnings: {
          where: { periodMonth: { gte: start, lt: end } },
          select: {
            id: true,
            saleId: true,
            referralId: true,
            amount: true,
            dataFee: true,
            activatedAt: true,
            status: true,
            reversedAt: true,
            reversalReason: true,
            payment: { select: { status: true, reference: true } },
          },
        },
        activationBonuses: {
          where: { periodMonth: { gte: start, lt: end } },
          select: {
            id: true,
            amount: true,
            periodMonth: true,
            status: true,
            reversedAt: true,
            reversalReason: true,
            payment: { select: { status: true, reference: true } },
          },
        },
        ambassadorPayments: {
          where: {
            type: "ACTIVATION_LEDGER",
            activationPeriodMonth: { gte: start, lt: end },
          },
          select: { amount: true, paidAt: true, status: true, reference: true },
        },
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "AmbassadorC v5";
    workbook.created = new Date();

    const summarySheet = workbook.addWorksheet("Activation Ledger");
    summarySheet.columns = [
      { header: "Ambassador Name",        key: "name",               width: 25 },
      { header: "Mobile Number",          key: "mobile",             width: 15 },
      { header: "Province",               key: "province",           width: 15 },
      { header: "Department",             key: "department",         width: 20 },
      { header: "Account Active",         key: "accountActive",      width: 16 },
      { header: "Current Role",           key: "currentRole",        width: 18 },
      { header: "Referrals Submitted",    key: "referrals",          width: 20 },
      { header: "Successful Activations", key: "activations",        width: 22 },
      { header: "Reversed Activations",   key: "reversedActivations",width: 20 },
      { header: "Activation Earnings (R)",key: "activationEarnings", width: 22 },
      { header: "Monthly Bonus (R)",      key: "monthlyBonus",       width: 18 },
      { header: "Total Earned (R)",       key: "totalEarned",        width: 18 },
      { header: "Ledger Paid (R)",        key: "ledgerPaid",         width: 18 },
      { header: "Ledger Pending (R)",     key: "ledgerPending",      width: 18 },
      { header: "Data Fees (R)",          key: "dataFees",           width: 16 },
    ];

    // Header row styling
    summarySheet.getRow(1).font = { bold: true, size: 11 };
    summarySheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E40AF" },
    };
    summarySheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };

    let grandTotal = 0;
    let grandPaid = 0;
    let grandPending = 0;
    let grandDataFees = 0;

    for (const amb of ambassadors) {
      const totalReferrals = amb.referrals.length;
      const activeEarnings = amb.activationEarnings.filter((row) => row.status === "EARNED");
      const activeBonuses = amb.activationBonuses.filter((row) => row.status === "EARNED");
      const reversedActivations = amb.activationEarnings.filter((row) => row.status === "REVERSED").length;
      const activationEarnings = activeEarnings.reduce((sum, row) => sum + Number(row.amount), 0);
      const monthlyBonus = activeBonuses.reduce((sum, row) => sum + Number(row.amount), 0);
      const dataFees = activeEarnings.reduce((sum, row) => sum + Number(row.dataFee), 0);
      const totalEarned = activationEarnings + monthlyBonus;
      const ledgerPaid = amb.ambassadorPayments
        .filter((payment) => payment.status === "PAID")
        .reduce((sum, payment) => sum + Number(payment.amount), 0);
      const ledgerPending = amb.ambassadorPayments
        .filter((payment) => payment.status === "PENDING")
        .reduce((sum, payment) => sum + Number(payment.amount), 0);

      grandTotal += totalEarned;
      grandPaid += ledgerPaid;
      grandPending += ledgerPending;
      grandDataFees += dataFees;

      const row = summarySheet.addRow({
        name: `${amb.firstName} ${amb.lastName}`,
        mobile: amb.mobileNo,
        province: amb.province.replace(/_/g, " "),
        department: amb.department,
        accountActive: amb.isActive ? "YES" : "NO",
        currentRole: amb.role,
        referrals: totalReferrals,
        activations: activeEarnings.length,
        reversedActivations,
        activationEarnings,
        monthlyBonus,
        totalEarned,
        ledgerPaid,
        ledgerPending,
        dataFees,
      });
      row.getCell("totalEarned").font = { bold: true, color: { argb: "FF166534" } };
    }

    // Totals row
    const totalRow = summarySheet.addRow({
      name: "TOTAL",
      mobile: "",
      province: "",
      department: "",
      accountActive: "",
      currentRole: "",
      referrals: ambassadors.reduce((s, a) => s + a.referrals.length, 0),
      activations: ambassadors.reduce(
        (s, a) => s + a.activationEarnings.filter((row) => row.status === "EARNED").length,
        0
      ),
      reversedActivations: ambassadors.reduce(
        (s, a) => s + a.activationEarnings.filter((row) => row.status === "REVERSED").length,
        0
      ),
      activationEarnings: ambassadors.reduce(
        (s, a) => s + a.activationEarnings
          .filter((row) => row.status === "EARNED")
          .reduce((sum, row) => sum + Number(row.amount), 0),
        0
      ),
      monthlyBonus: ambassadors.reduce(
        (s, a) => s + a.activationBonuses
          .filter((row) => row.status === "EARNED")
          .reduce((sum, row) => sum + Number(row.amount), 0),
        0
      ),
      totalEarned: grandTotal,
      ledgerPaid: grandPaid,
      ledgerPending: grandPending,
      dataFees: grandDataFees,
    });
    totalRow.font = { bold: true, size: 11 };
    totalRow.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFEF9C3" },
    };

    const activationSheet = workbook.addWorksheet("Policy Activations");
    activationSheet.columns = [
      { header: "Ambassador",   key: "ambassador", width: 25 },
      { header: "Mobile",       key: "mobile",     width: 15 },
      { header: "Sale ID",      key: "saleId",     width: 12 },
      { header: "Referral ID",  key: "referralId", width: 14 },
      { header: "Activated At", key: "activatedAt",width: 18 },
      { header: "Earning (R)",  key: "earning",    width: 14 },
      { header: "Data Fee (R)", key: "dataFee",    width: 14 },
      { header: "Ledger Status", key: "ledgerStatus", width: 16 },
      { header: "Reversed At", key: "reversedAt", width: 18 },
      { header: "Reversal Reason", key: "reversalReason", width: 42 },
      { header: "Payment Status", key: "paymentStatus", width: 18 },
      { header: "Payment Reference", key: "paymentReference", width: 28 },
    ];
    activationSheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF7C3AED" },
    };
    activationSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };

    for (const amb of ambassadors) {
      for (const earning of amb.activationEarnings) {
        activationSheet.addRow({
          ambassador: `${amb.firstName} ${amb.lastName}`,
          mobile: amb.mobileNo,
          saleId: earning.saleId,
          referralId: earning.referralId,
          activatedAt: earning.activatedAt.toLocaleDateString("en-ZA"),
          earning: Number(earning.amount),
          dataFee: Number(earning.dataFee),
          ledgerStatus: earning.status,
          reversedAt: earning.reversedAt?.toLocaleString("en-ZA") ?? "",
          reversalReason: earning.reversalReason ?? "",
          paymentStatus: earning.payment?.status ?? "UNASSIGNED",
          paymentReference: earning.payment?.reference ?? "",
        });
      }
    }

    const bonusSheet = workbook.addWorksheet("Monthly Bonuses");
    bonusSheet.columns = [
      { header: "Ambassador",       key: "ambassador",       width: 25 },
      { header: "Mobile",           key: "mobile",           width: 15 },
      { header: "Period",           key: "period",           width: 16 },
      { header: "Bonus (R)",        key: "bonus",            width: 16 },
      { header: "Ledger Status",    key: "ledgerStatus",     width: 16 },
      { header: "Reversed At",      key: "reversedAt",       width: 18 },
      { header: "Reversal Reason",  key: "reversalReason",   width: 42 },
      { header: "Payment Status",   key: "paymentStatus",    width: 18 },
      { header: "Payment Reference",key: "paymentReference", width: 28 },
    ];
    bonusSheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF0369A1" },
    };
    bonusSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };

    for (const amb of ambassadors) {
      for (const bonus of amb.activationBonuses) {
        bonusSheet.addRow({
          ambassador: `${amb.firstName} ${amb.lastName}`,
          mobile: amb.mobileNo,
          period: bonus.periodMonth.toISOString().slice(0, 7),
          bonus: Number(bonus.amount),
          ledgerStatus: bonus.status,
          reversedAt: bonus.reversedAt?.toLocaleString("en-ZA") ?? "",
          reversalReason: bonus.reversalReason ?? "",
          paymentStatus: bonus.payment?.status ?? "UNASSIGNED",
          paymentReference: bonus.payment?.reference ?? "",
        });
      }
    }

    // Stream workbook as xlsx response
    const date = new Date().toISOString().split("T")[0];
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Activation_Ledger_${period.year}${period.month ? `_${String(period.month).padStart(2, "0")}` : ""}_${date}.xlsx"`
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error("Report generation error:", error);
    res.status(500).json({ success: false, error: "Failed to generate report." });
  }
});

router.get("/operations/export-status", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;

  try {
    const period = parseReportPeriod(req);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "AmbassadorC v5";
    workbook.created = new Date();

    const syncAvailable = await hasSyncTables();
    const { summaryRows, detailRows } = syncAvailable
      ? await getSyncExportStatusData(period)
      : await getNativeExportStatusData(period);

    const summarySheet = workbook.addWorksheet("EXPORT STATUS PAGE");
    summarySheet.columns = [
      { header: "Product", key: "productName", width: 28 },
      { header: "Premium", key: "premiumAmount", width: 14 },
      { header: "Status Group", key: "label", width: 30 },
      { header: "FoxPro Group", key: "statusGroup", width: 24 },
      { header: "Count", key: "count", width: 12 },
      { header: "Estimated Premium", key: "estimatedPremium", width: 20 },
      { header: "Next Action", key: "action", width: 44 },
    ];
    for (const row of summaryRows) {
      const definition = FOXPRO_STATUS_DEFINITIONS.find((item) => item.group === row.statusGroup);
      summarySheet.addRow({
        ...row,
        label: reportStatusLabel(row.statusGroup),
        estimatedPremium: row.estimatedPremium === null ? null : Number(row.estimatedPremium),
        premiumAmount: row.premiumAmount === null ? null : Number(row.premiumAmount),
        action: definition?.action ?? "",
      });
    }
    prepareWorksheet(summarySheet, "FF0F766E");
    styleNumberColumns(summarySheet, ["count"]);
    styleNumberColumns(summarySheet, ["premiumAmount", "estimatedPremium"], moneyFormat);

    const detailSheet = workbook.addWorksheet("Export Status Detail");
    detailSheet.columns = [
      { header: "Record ID", key: "id", width: 12 },
      { header: "Client", key: "clientName", width: 28 },
      { header: "ID Number", key: "idNumber", width: 18 },
      { header: "Cellphone", key: "cellphone", width: 16 },
      { header: "Product", key: "productName", width: 28 },
      { header: "Premium", key: "premiumAmount", width: 14 },
      { header: "Agent", key: "agentName", width: 24 },
      { header: "Source", key: "source", width: 30 },
      { header: "Status", key: "label", width: 30 },
      { header: "Raw FoxPro Status", key: "rawStatus", width: 36 },
      { header: "Sub Status", key: "subStatus", width: 30 },
      { header: "Last Outcome", key: "lastOutcome", width: 36 },
      { header: "Date Loaded", key: "dateLoaded", width: 18 },
      { header: "Last Updated", key: "lastUpdated", width: 18 },
    ];
    for (const row of detailRows) {
      detailSheet.addRow({
        ...row,
        label: reportStatusLabel(row.statusGroup),
        premiumAmount: row.premiumAmount === null ? null : Number(row.premiumAmount),
      });
    }
    prepareWorksheet(detailSheet, "FF0369A1");
    styleNumberColumns(detailSheet, ["premiumAmount"], moneyFormat);

    addDictionarySheet(workbook);
    addMetadataSheet(workbook, "Export Status", syncAvailable ? "Synced FoxPro tables" : "Native fallback tables", period);
    await sendWorkbook(res, workbook, period.month ? `Export_Status_Report_${period.year}_${String(period.month).padStart(2, "0")}` : `Export_Status_Report_${period.year}`);
  } catch (error) {
    console.error("Export status report error:", error);
    res.status(500).json({ success: false, error: "Failed to generate export status report." });
  }
});

router.get("/operations/monthly-premium/preview", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    res.json({ success: true, data: await buildMonthlyPremiumPreview(parseReportPeriod(req)) });
  } catch (error) {
    console.error("Monthly premium preview error:", error);
    res.status(500).json({ success: false, error: "Monthly premium native capture preview is unavailable." });
  }
});

router.get("/operations/monthly-premium", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;

  try {
    const period = parseReportPeriod(req);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "AmbassadorC v5";
    workbook.created = new Date();
    const preview = await buildMonthlyPremiumPreview(period);

    const sheet = workbook.addWorksheet("MONTHLY PREMIUM");
    sheet.columns = [
      { header: "Product (native capture)", key: "productName", width: 30 },
      { header: "Quoted premium (R)", key: "premiumAmount", width: 22 },
      { header: "Collection method (captured)", key: "collectionMethod", width: 30 },
      { header: "Captured sales", key: "capturedSales", width: 18 },
    ];
    for (const row of preview.rows) {
      const added = sheet.addRow({ ...row, premiumAmount: row.premiumAmount === null ? null : Number(row.premiumAmount) });
      added.getCell("collectionMethod").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: row.collectionMethod === "PERSAL" ? "FFDDD6FE" : row.collectionMethod.startsWith("Debit Order") ? "FFCCFBF1" : "FFF1F5F9" },
      };
    }
    const totalRow = sheet.addRow({ productName: "TOTAL CAPTURED", capturedSales: preview.rows.reduce((sum, row) => sum + row.capturedSales, 0) });
    totalRow.font = { bold: true };
    totalRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF9C3" } };
    prepareWorksheet(sheet, "FF7C3AED");
    styleNumberColumns(sheet, ["capturedSales"]);
    styleNumberColumns(sheet, ["premiumAmount"], moneyFormat);
    const notes = workbook.addWorksheet("Source and limitations");
    notes.columns = [{ header: "Field", key: "field", width: 28 }, { header: "Value", key: "value", width: 120 }];
    notes.addRows([{ field: "Period", value: period.label }, { field: "Source", value: preview.source }, { field: "Unavailable", value: preview.unavailable }]);
    prepareWorksheet(notes, "FF475569");
    await sendWorkbook(res, workbook, period.month ? `Monthly_Premium_Report_${period.year}_${String(period.month).padStart(2, "0")}` : `Monthly_Premium_Report_${period.year}`);
  } catch (error) {
    console.error("Monthly premium report error:", error);
    res.status(500).json({ success: false, error: "Failed to generate monthly premium report." });
  }
});

function historicalGlobalBookPeriod(req: Request): { year: number; month: number | null } {
  const now = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const yearText = req.query.year === undefined ? String(now.getUTCFullYear()) : String(req.query.year);
  const monthText = req.query.month === undefined || req.query.month === "" ? null : String(req.query.month);
  if (!/^\d{4}$/.test(yearText) || Number(yearText) < 2000 || Number(yearText) > 2100) throw new Error("year must be an integer between 2000 and 2100.");
  if (monthText !== null && (!/^(?:[1-9]|1[0-2])$/.test(monthText))) throw new Error("month must be an integer between 1 and 12.");
  return { year: Number(yearText), month: monthText === null ? null : Number(monthText) };
}

function historicalGlobalBookError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  // Only return bounded, deliberately authored archive errors. Database/client
  // errors can contain SQL and infrastructure details and must not cross the API.
  return /^(?:Historical |Report |month must|year must)/.test(message) ? message : fallback;
}

export function historicalGlobalBookWorkbook(report: HistoricalGlobalBookReport) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "AmbassadorC v5";
  workbook.created = new Date(report.generatedAt);
  const monthColumns = report.months.map((item) => ({ header: item.key, key: item.key, width: 14 }));

  const statusSheet = workbook.addWorksheet("Monthly Statuses");
  statusSheet.columns = [
    { header: "Collection Method (source)", key: "collectionMethod", width: 30 },
    { header: "Raw Status (source)", key: "status", width: 40 },
    ...monthColumns,
  ];
  report.statusRows.forEach((item) => statusSheet.addRow({ ...item, ...item.counts }));
  prepareWorksheet(statusSheet, "FF92400E");
  styleNumberColumns(statusSheet, report.months.map((item) => item.key));

  const productSheet = workbook.addWorksheet("Products and Premiums");
  productSheet.columns = [
    { header: "Register Type", key: "registerType", width: 18 },
    { header: "Product (source)", key: "product", width: 32 },
    ...report.months.flatMap((item) => [
      { header: `${item.key} source rows`, key: `${item.key}:count`, width: 18 },
      { header: `${item.key} PREMIUM source total`, key: `${item.key}:premium`, width: 24 },
      { header: `${item.key} GR PREMIUM source total`, key: `${item.key}:grPremium`, width: 27 },
    ]),
  ];
  report.productRows.forEach((item) => {
    const row: Record<string, unknown> = { registerType: item.registerType, product: item.product };
    report.months.forEach(({ key }) => {
      row[`${key}:count`] = item.counts[key] ?? 0;
      // Retain deterministic decimal strings. These are source-listed premium
      // sums, deliberately not Excel floating-point revenue calculations.
      row[`${key}:premium`] = item.premiumTotals[key];
      row[`${key}:grPremium`] = item.grPremiumTotals[key];
    });
    productSheet.addRow(row);
  });
  prepareWorksheet(productSheet, "FF166534");
  styleNumberColumns(productSheet, report.months.map((item) => `${item.key}:count`));

  const coverageSheet = workbook.addWorksheet("Coverage");
  coverageSheet.columns = [
    { header: "Month", key: "month", width: 14 },
    { header: "Recorded status rows", key: "recordedRows", width: 22 },
    { header: "Blank status rows", key: "blankRows", width: 20 },
    { header: "Missing month column rows", key: "missingColumnRows", width: 27 },
    { header: "PREMIUM usable", key: "premiumUsableRows", width: 18 },
    { header: "PREMIUM missing", key: "premiumMissingRows", width: 18 },
    { header: "PREMIUM invalid", key: "premiumInvalidRows", width: 18 },
    { header: "GR PREMIUM usable", key: "grPremiumUsableRows", width: 21 },
    { header: "GR PREMIUM missing", key: "grPremiumMissingRows", width: 21 },
    { header: "GR PREMIUM invalid", key: "grPremiumInvalidRows", width: 21 },
  ];
  report.monthly.forEach((item) => coverageSheet.addRow({ ...item, ...report.premiumCoverage.find((premium) => premium.month === item.month) }));
  prepareWorksheet(coverageSheet, "FF1D4ED8");
  styleNumberColumns(coverageSheet, coverageSheet.columns.slice(1).map((column) => String(column.key)));

  const sourceSheet = workbook.addWorksheet("Source Archive");
  sourceSheet.columns = [
    { header: "Import ID", key: "id", width: 12 },
    { header: "Register Type", key: "registerType", width: 18 },
    { header: "Source Name", key: "sourceName", width: 40 },
    { header: "DATA rows", key: "dataRows", width: 14 },
  ];
  report.imports.forEach((item) => sourceSheet.addRow(item));
  prepareWorksheet(sourceSheet, "FF475569");
  styleNumberColumns(sourceSheet, ["id", "dataRows"]);

  const metadata = workbook.addWorksheet("Report Notes");
  metadata.columns = [{ header: "Field", key: "field", width: 30 }, { header: "Value", key: "value", width: 110 }];
  metadata.addRows([
    { field: "Source", value: report.sourceArchive },
    { field: "Generated at", value: report.generatedAt },
    { field: "Selected year", value: report.year },
    { field: "Selected month", value: report.month ?? "All months" },
    { field: "Imported workbook count", value: report.imports.length },
    { field: "Scanned DATA source rows", value: report.dataRows },
    ...report.sourceSheets.map((item) => ({ field: `Import ${item.importId} / sheet`, value: `${item.sheet}: ${item.dataRows} DATA source rows` })),
    ...report.warnings.map((warning, index) => ({ field: `Warning ${index + 1}`, value: warning })),
  ]);
  prepareWorksheet(metadata, "FF7C2D12");
  metadata.getColumn("value").alignment = { wrapText: true, vertical: "top" };
  return workbook;
}

router.get("/operations/global-book/preview", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res, "Only administrators may access the historical Global Book report."))) return;
    const period = historicalGlobalBookPeriod(req);
    res.json({ success: true, data: await buildHistoricalGlobalBook(period.year, period.month) });
  } catch (error) {
    const message = historicalGlobalBookError(error, "Failed to generate historical Global Book preview.");
    res.status(/^(year|month) must/.test(message) ? 400 : 500).json({ success: false, error: message });
  }
});

router.get("/operations/global-book", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res, "Only administrators may download the historical Global Book report."))) return;
    const period = historicalGlobalBookPeriod(req);
    const report = await buildHistoricalGlobalBook(period.year, period.month);
    const workbook = historicalGlobalBookWorkbook(report);
    await sendWorkbook(res, workbook, period.month ? `Global_Book_Report_${period.year}_${String(period.month).padStart(2, "0")}` : `Global_Book_Report_${period.year}`);
  } catch (error) {
    const message = historicalGlobalBookError(error, "Failed to generate historical Global Book report.");
    res.status(/^(year|month) must/.test(message) ? 400 : 500).json({ success: false, error: message });
  }
});

export default router;
