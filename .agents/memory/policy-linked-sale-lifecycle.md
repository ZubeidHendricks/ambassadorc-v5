---
name: Policy-linked sale lifecycle
description: The consistency rule for referral activation earnings, linked sales, and policy status.
---

Once a sale is linked to a policy, the policy lifecycle is the sole authority for activation, lapse, cancellation, and the associated ambassador remuneration. Export and QA states must never imply activation, and linked sales must not be changed independently.

**Why:** Independent sale, policy, export, QA, or debit-order updates can leave an active policy paired with a cancelled sale or leave invalid earnings payable after lapse. The policy transition must update the policy, sale, earning, bonus, and pending payment atomically.

**How to apply:** Any new manual or automated path that activates, lapses, cancels, repairs, or rechecks a policy-linked sale must use the shared policy lifecycle transaction rather than writing either status directly.

Overlapping QA/policy edits should reject the conflicting request rather than automatically replaying it on the winner's new state. A later, deliberate QA-pass-to-policy-setup sequence remains valid.

**Why:** The concurrency requirement is one winner, with no partial loser data. Transparently queuing or retrying a policy request after a concurrent QA pass could make both operations succeed without the operator reviewing the changed state.

**How to apply:** Keep busy conflicts explicit and require a reload/review before retry. Preserve valid sequential transitions rather than permanently forbidding policy setup after QA.

Ambassador-facing activation counts, earnings, bonuses, data fees, and payment history must come from the activation ledger. Historical referral/member-signup records remain readable but must not be recomputed or relabeled as activation remuneration.

**Why:** Reusing legacy lead counts or old batch formulas under new labels creates incorrect balances and payment disputes even when the payment generator itself is correct.

**How to apply:** New reports and dashboard changes must aggregate ledger earnings and monthly bonuses using SAST periods; use referral records only for referral-volume metrics.

Reversal is a ledger state transition, never a deletion. Reversed earnings and bonuses remain available to audit reports with the reversal timestamp and reason, while all operational totals, bonus thresholds, payment generation, and payment approval count only earned rows. A lapsed policy may reactivate the same unique ledger rows; a referral remains historically `CONVERTED` after lapse or cancellation.

**Why:** Deleting a reversal erases the audit trail, creating a duplicate on reactivation breaks idempotency, and resetting the referral loses the fact that it produced a policy.

**How to apply:** Any ledger reader must explicitly choose operational earned-only data or inclusive audit data. Reactivation restores the existing row rather than inserting another one, without silently detaching already-earned rows from pending payments.

Before an activation-ledger payment is marked paid, its amount must equal the sum of its linked earned rows and no unassigned earned rows may exist for that ambassador and period.

**Why:** An activation can arrive after payment generation; approving the stale payment would underpay the ambassador or leave eligible rows detached.

**How to apply:** Regenerate a pending payment after late activations. Keep the eligibility checks and the status update in one transaction.