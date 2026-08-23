export const FNB_RECIPIENT_HEADER = [
  "SEQUENCE", "PAY WALLET NAME", "TITLE", "INITIALS", "FIRST NAME", "MIDDLE NAME(S)", "SURNAME",
  "TYPE OF ID", "ID NUMBER / PASSPORT NUMBER", "COUNTRY OF ISSUE", "NATIONALITY", "DATE OF BIRTH",
  "HOME TELEPHONE NUMBER (CODE)", "HOME TELEPHONE NUMBER (NUMBER)", "CELLPHONE NUMBER (CODE)",
  "CELLPHONE NUMBER (NUMBER)", "C/O BUILDING", "STREET ADDRESS / P.O BOX", "SUBURB", "AREA CODE",
  "COUNTRY", "ETHNIC GROUP", "GENDER", "DOCUMENTATION STATUS", "ACCESS PAY WALLET VIA CELLPHONE",
  "ACCESS PAY WALLET VIA CARD AND PIN", "CELLPHONE NUMBER (CODE)", "CELLPHONE NUMBER (NUMBER)",
  "PIN NUMBER", "CARD NUMBER", "PIN MAILER NUMBER", "RESIDENCY STATUS", "PERMIT START DATE", "PERMIT END DATE",
] as const;

export function csvValue(value: unknown): string {
  const text = value == null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export function normalizeSaMobile(value: string): { code: "27"; number: string } | null {
  const digits = value.replace(/\D/g, "");
  const national = digits.startsWith("27") ? digits.slice(2) : digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[6-8]\d{8}$/.test(national) ? { code: "27", number: national } : null;
}

export type RecipientExportInput = {
  firstName: string; lastName: string; mobileNo: string;
  recipientProfile: Record<string, any> | null;
};

const requiredProfileFields = [
  "payWalletName", "title", "initials", "idType", "idNumber", "countryOfIssue", "nationality",
  "dateOfBirth", "streetAddress", "suburb", "areaCode", "country", "ethnicGroup", "gender",
  "documentationStatus", "accessViaCellphone", "accessViaCardAndPin", "residencyStatus",
] as const;

export function validateRecipient(row: RecipientExportInput): string[] {
  const errors: string[] = [];
  if (!row.firstName.trim()) errors.push("firstName is required");
  if (!row.lastName.trim()) errors.push("lastName is required");
  if (!row.recipientProfile) return [...errors, "recipient profile is missing"];
  for (const field of requiredProfileFields) {
    if (row.recipientProfile[field] == null || String(row.recipientProfile[field]).trim() === "") errors.push(`${field} is required`);
  }
  if (!normalizeSaMobile(row.mobileNo)) errors.push("mobileNo must be a valid South African mobile number");
  if (row.recipientProfile.accessViaCellphone !== "YES") errors.push("accessViaCellphone must be YES for cellphone eWallet recipients");
  if (row.recipientProfile.accessViaCardAndPin !== "NO") errors.push("accessViaCardAndPin must be NO because card and PIN credentials are not stored");
  if (row.recipientProfile.idType !== "SOUTH AFRICAN ID" && (!row.recipientProfile.permitStartDate || !row.recipientProfile.permitEndDate)) {
    errors.push("permitStartDate and permitEndDate are required for non-SA ID recipients");
  }
  return errors;
}

function dateValue(value: unknown): string {
  if (!value) return "";
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

export function buildFnbRecipientsCsv(rows: RecipientExportInput[]): string {
  const invalid = rows.map((row, index) => ({ sequence: index + 1, errors: validateRecipient(row) })).filter((x) => x.errors.length);
  if (invalid.length) {
    throw new Error(`FNB recipient validation failed: ${invalid.map((x) => `row ${x.sequence}: ${x.errors.join(", ")}`).join("; ")}`);
  }
  const output: unknown[][] = [
    ["EWALLET PRO IMPORT FILE", ...Array(33).fill("")],
    ["Ver 1.1", ...Array(33).fill("")],
    [...FNB_RECIPIENT_HEADER],
  ];
  rows.forEach((row, index) => {
    const p = row.recipientProfile!;
    const mobile = normalizeSaMobile(row.mobileNo)!;
    output.push([
      index + 1, p.payWalletName, p.title, p.initials, row.firstName, p.middleNames, row.lastName,
      p.idType, p.idNumber, p.countryOfIssue, p.nationality, dateValue(p.dateOfBirth),
      p.homeTelephoneCode, p.homeTelephoneNumber, mobile.code, mobile.number, p.careOfBuilding,
      p.streetAddress, p.suburb, p.areaCode, p.country, p.ethnicGroup, p.gender, p.documentationStatus,
      p.accessViaCellphone, p.accessViaCardAndPin, mobile.code, mobile.number, "", "",
      "", p.residencyStatus, dateValue(p.permitStartDate), dateValue(p.permitEndDate),
    ]);
  });
  const preamble = output.slice(0, 3).map((row) => row.map((value) => value == null ? "" : String(value)).join(","));
  const data = output.slice(3).map((row) => row.map(csvValue).join(","));
  return [...preamble, ...data].join("\r\n");
}