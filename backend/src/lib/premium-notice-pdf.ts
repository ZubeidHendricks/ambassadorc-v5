import { sectionHeading, keyValueTable, paragraph, formatRand, formatDate, COMPANY } from "./pdf";

export function renderPremiumIncreasePdf(doc: PDFKit.PDFDocument, change: any) {
  const { policy } = change;
  const client = policy.client;
  const product = policy.product;
  const oldAmt = Number(change.oldAmount);
  const newAmt = Number(change.newAmount);
  const pct = oldAmt > 0 ? (((newAmt - oldAmt) / oldAmt) * 100).toFixed(1) : null;

  paragraph(doc, `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`);
  paragraph(
    doc,
    `We are writing to inform you of an adjustment to the monthly premium on your ${product.name} policy (${policy.policyNumber}), effective ${formatDate(change.effectiveDate)}.`
  );

  sectionHeading(doc, "Premium Change Details");
  keyValueTable(doc, [
    ["Policy number", policy.policyNumber],
    ["Product", product.name],
    ["Current monthly premium", formatRand(oldAmt)],
    ["New monthly premium", formatRand(newAmt)],
    ...(pct ? ([["Change", `${newAmt >= oldAmt ? "+" : ""}${pct}%`]] as [string, string][]) : []),
    ["Effective date", formatDate(change.effectiveDate)],
    ...(change.reason ? ([["Reason", change.reason]] as [string, string][]) : []),
  ]);

  sectionHeading(doc, "What This Means For You");
  paragraph(
    doc,
    `Your ${product.name} monthly premium adjustment is from ${formatRand(oldAmt)} to ${formatRand(newAmt)}, with the recorded effective date of ${formatDate(change.effectiveDate)}. This notice does not confirm that your debit order or PERSAL deduction has been updated; collection changes are processed separately. Please contact us if you need confirmation of your deduction amount.`
  );
  paragraph(
    doc,
    `For enquiries about this premium adjustment or your policy benefits, as underwritten by ${COMPANY.underwriter}, please contact our offices on ${COMPANY.phone} or ${COMPANY.email}.`
  );
  paragraph(doc, `Kind Regards,\n\n${COMPANY.signatory}\n${COMPANY.signatoryRole}`);
}