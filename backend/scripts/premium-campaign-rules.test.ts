import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateCampaignDraft, historicalLegalIncrease, campaignEligibility,
  southAfricanToday, type CampaignDraft, type CandidatePolicy,
} from "../src/services/premium-campaign-rules";

// Fictional future inputs test validation; they are not approved campaign instructions.
const now = new Date("2030-01-01T12:00:00Z");
const draft: CampaignDraft = { productId: 1, variant: "PSA", tierName: "Family",
  oldAmountCents: 14900, newAmountCents: 15900, letterDate: "2030-01-01",
  effectiveDate: "2030-02-01", noticeDays: 30, signatory: "Nicole Viljoen",
  signatoryTitle: "Head of Administration", excludedPolicyIds: [] };
test("historical facts remain immutable and cannot enable execution", () => {
  assert.equal(historicalLegalIncrease.executable, false);
  assert.equal(historicalLegalIncrease.effectiveDate, "2025-12-01");
  assert.equal(historicalLegalIncrease.oldAmountCents, 14900);
  assert.equal(historicalLegalIncrease.newAmountCents, 15900);
  assert(Object.isFrozen(historicalLegalIncrease));
  assert.throws(() => validateCampaignDraft({ ...draft, historical: true }, now), /never executable/);
});
test("future increase and real calendar dates are mandatory", () => {
  assert.deepEqual(validateCampaignDraft(draft, now), draft);
  for (const effectiveDate of ["2025-12-01", "2030-01-01", "2030-02-30"])
    assert.throws(() => validateCampaignDraft({ ...draft, effectiveDate }, now), /future date/);
  for (const newAmountCents of [14900, 14899, 15900.5, NaN])
    assert.throws(() => validateCampaignDraft({ ...draft, newAmountCents }, now));
});
test("backdated letters cannot bypass notice and local midnight is respected", () => {
  assert.throws(() => validateCampaignDraft({ ...draft, letterDate: "2029-01-01",
    effectiveDate: "2030-01-05" }, now), /notice period/);
  assert.equal(southAfricanToday(new Date("2030-01-01T22:30:00Z")), "2030-01-02");
  assert.throws(() => validateCampaignDraft({ ...draft, noticeDays: 0 }, now), /Notice period/);
});
test("eligibility requires exact active product, mapped variant, plan, old amount and no exclusion", () => {
  const policy: CandidatePolicy = { id: 2, status: "ACTIVE", productId: 1, variant: "PSA",
    tierName: "Family", premiumAmountCents: 14900 };
  assert.equal(campaignEligibility(policy, draft), null);
  for (const change of [{ status: "LAPSED" }, { productId: 2 }, { variant: "STANDARD" as const },
    { variant: "UNMAPPED" as const }, { tierName: null }, { tierName: "Family Plus" },
    { premiumAmountCents: 15900 }])
    assert.notEqual(campaignEligibility({ ...policy, ...change }, draft), null);
  assert.match(campaignEligibility(policy, { ...draft, excludedPolicyIds: [2] })!, /excluded/);
  assert.match(campaignEligibility(policy, { ...draft, historical: true })!, /Historical/);
});
