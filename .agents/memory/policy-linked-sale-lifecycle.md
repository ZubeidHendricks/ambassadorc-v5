---
name: Policy-linked sale lifecycle
description: The consistency rule for referral activation earnings, linked sales, and policy status.
---

Once a sale is linked to a policy, the policy lifecycle is the sole authority for activation, lapse, cancellation, and the associated ambassador remuneration. Export and QA states must never imply activation, and linked sales must not be changed independently.

**Why:** Independent sale, policy, export, QA, or debit-order updates can leave an active policy paired with a cancelled sale or leave invalid earnings payable after lapse. The policy transition must update the policy, sale, earning, bonus, and pending payment atomically.

**How to apply:** Any new manual or automated path that activates, lapses, cancels, repairs, or rechecks a policy-linked sale must use the shared policy lifecycle transaction rather than writing either status directly.

Ambassador-facing activation counts, earnings, bonuses, data fees, and payment history must come from the activation ledger. Historical referral/member-signup records remain readable but must not be recomputed or relabeled as activation remuneration.

**Why:** Reusing legacy lead counts or old batch formulas under new labels creates incorrect balances and payment disputes even when the payment generator itself is correct.

**How to apply:** New reports and dashboard changes must aggregate ledger earnings and monthly bonuses using SAST periods; use referral records only for referral-volume metrics.