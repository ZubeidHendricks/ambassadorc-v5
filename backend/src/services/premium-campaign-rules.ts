/** Pure rules shared by campaign approval and effective-date processing. */
export const historicalLegalIncrease = Object.freeze({
  name: "LifeSaver Legal — October 2025 historical reference",
  historical: true, executable: false,
  product: "LifeSaver Legal", oldAmountCents: 14900, newAmountCents: 15900,
  letterDate: "2025-10-31", effectiveDate: "2025-12-01",
  signatory: "Nicole Viljoen", signatoryTitle: "Head of Administration",
});

export type CampaignDraft = {
  productId: number;
  variant: "PSA" | "STANDARD";
  tierName: string;
  oldAmountCents: number;
  newAmountCents: number;
  letterDate: string;
  effectiveDate: string;
  noticeDays: number;
  signatory: string;
  signatoryTitle: string;
  excludedPolicyIds: number[];
  historical?: boolean;
};

export class CampaignRuleError extends Error {
  constructor(public fields: string[]) { super(fields.join("; ")); }
}

const dayMs = 86400000;
function dateValue(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : null;
}
export function southAfricanToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

export function validateCampaignDraft(input: CampaignDraft, now = new Date()): CampaignDraft {
  const errors: string[] = [];
  if (input.historical) errors.push("Historical reference campaigns are never executable");
  if (!Number.isSafeInteger(input.productId) || input.productId <= 0) errors.push("Select an exact product");
  if (!["PSA", "STANDARD"].includes(input.variant)) errors.push("Select PSA or standard Legal");
  if (typeof input.tierName !== "string" || !input.tierName.trim() || input.tierName.length > 100)
    errors.push("Select an exact plan; unmapped plans cannot be included");
  for (const [name, value] of [["Old premium", input.oldAmountCents], ["New premium", input.newAmountCents]] as const)
    if (!Number.isSafeInteger(value) || value <= 0 || value > 99999999) errors.push(`${name} must be positive whole cents`);
  if (input.newAmountCents <= input.oldAmountCents) errors.push("An increase must be higher than the old premium");
  const effective = dateValue(input.effectiveDate), letter = dateValue(input.letterDate);
  const today = dateValue(southAfricanToday(now))!;
  if (effective === null || effective <= today) errors.push("Effective date must be a valid future date");
  if (letter === null) errors.push("Letter date must be valid");
  if (!Number.isSafeInteger(input.noticeDays) || input.noticeDays < 1 || input.noticeDays > 365)
    errors.push("Notice period must be between 1 and 365 days");
  if (effective !== null && letter !== null &&
      effective - Math.max(letter, today) < input.noticeDays * dayMs)
    errors.push("The full notice period must remain from both the letter date and today");
  for (const [name, value] of [["Signatory", input.signatory], ["Signatory title", input.signatoryTitle]] as const)
    if (typeof value !== "string" || !value.trim() || value.length > 100 || /[<>«»{}\r\n]/.test(value))
      errors.push(`${name} is required without placeholders`);
  if (!Array.isArray(input.excludedPolicyIds) ||
      input.excludedPolicyIds.some(id => !Number.isSafeInteger(id) || id <= 0))
    errors.push("Excluded policies must be valid policy identifiers");
  if (errors.length) throw new CampaignRuleError(errors);
  return { ...input, tierName: input.tierName.trim(), excludedPolicyIds: [...new Set(input.excludedPolicyIds)] };
}

export type CandidatePolicy = {
  isTest?: boolean;
  id: number; status: string; productId: number; premiumAmountCents: number;
  tierName: string | null; variant: "PSA" | "STANDARD" | "UNMAPPED";
};
export function campaignEligibility(policy: CandidatePolicy, draft: CampaignDraft): string | null {
  if (policy.isTest) return "Test records are excluded";
  if (draft.historical) return "Historical reference only";
  if (policy.status !== "ACTIVE") return "Policy is not active";
  if (draft.excludedPolicyIds.includes(policy.id)) return "Explicitly excluded";
  if (policy.productId !== draft.productId) return "Different product";
  if (policy.variant === "UNMAPPED" || policy.tierName === null) return "Unmapped variant or plan";
  if (policy.variant !== draft.variant || policy.tierName !== draft.tierName) return "Different variant or plan";
  if (policy.premiumAmountCents !== draft.oldAmountCents) return "Current premium no longer matches";
  return null;
}
