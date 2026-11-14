export interface ReconciliationRow { reference: string; amountCents: number; status: "collected"|"unpaid"|"reversed"; errorCode: string }
// Canonical fixture format only: deliberately not presented as a Q-Link SFTP vendor layout.
export function parseReconciliation(content: string, mode: "mock"|"live" = "mock"): ReconciliationRow[] {
  if (mode !== "mock") throw new Error("Q-Link SFTP production layout and connection are not configured");
  if (content.length > 100_000) throw new Error("Reconciliation file too large");
  const lines = content.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (lines.shift() !== "reference,amountCents,status,errorCode") throw new Error("Expected canonical mock reconciliation CSV header");
  if (!lines.length) throw new Error("Reconciliation contains no records");
  const seen = new Set<string>();
  return lines.map(line => {
    const fields = line.split(",");
    const [reference, amount, status, errorCode] = fields;
    if (fields.length !== 4 || !/^[A-Z0-9]{1,40}$/.test(reference) || !/^[1-9]\d*$/.test(amount) ||
        !Number.isSafeInteger(Number(amount)) || !["collected","unpaid","reversed"].includes(status) ||
        !/^[A-Z0-9_ -]{0,80}$/.test(errorCode)) throw new Error("Invalid reconciliation row");
    if (seen.has(reference)) throw new Error("Duplicate reconciliation reference");
    seen.add(reference);
    return { reference, amountCents: Number(amount), status: status as ReconciliationRow["status"], errorCode };
  });
}
