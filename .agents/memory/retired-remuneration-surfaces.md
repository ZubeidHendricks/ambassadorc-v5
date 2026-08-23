---
name: Retired remuneration surfaces
description: Rules for preserving legacy payout history without allowing it to compete with the activation ledger.
---

Legacy commission and member-signup payout records may remain available only as administrator-restricted, read-only audit history. They must never support new calculation, mutation, payment, workflow execution, or operational dashboard metrics. All active ambassador remuneration flows must use the activation ledger.

**Why:** Retaining a writable or broadly visible legacy surface creates an alternative payout path that bypasses policy attribution, recipient validation, reconciliation, payment auditing, and privacy controls.

**How to apply:** When touching remuneration, workflows, reports, dashboards, or payment operations, preserve historical rows without reactivating their logic. Route all new earnings and payments through policy-authoritative activation earnings, monthly bonuses, and activation-ledger payment records.