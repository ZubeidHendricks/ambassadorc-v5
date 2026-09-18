---
name: Historical reporting meaning
description: Business boundaries for connecting historical LifeSaver registers to Global Book.
---

Global Book should report the imported historical registers, not illustrative figures or a silent switch to operational FoxPro/CRM records. Archiving and reporting alone must leave operational records unchanged; operational promotion is a separate, explicitly authorized action.

**Why:** The user explicitly chose historical data and CRM matching only, then asked to connect Global Book to the real Excel data after discovering its sample figures were unrelated to the archive.

**How to apply:** Preserve source statuses and label source-row counts separately from unique customers or active policies. A repeated customer ID can represent multiple products. Missing or blank monthly evidence is not proof of zero active policies.

Do not translate historical monthly text into Q-Link result codes, collected payment amounts, or activation status without a verified business mapping.

**Why:** The workbooks contain textual monthly history and listed premiums, not a verified payment ledger. The old illustrative Global Book layout is not a mapping specification.

**How to apply:** Show original statuses, keep PREMIUM and GR PREMIUM distinct, and identify premium sums as listed source premiums rather than collections.

## Register-backed operational showcase

The user explicitly authorized promoting the existing registers into operational records on 2026-09-18 and explicitly rejected connecting to the legacy system.

**Why:** They want to demonstrate the usable data already held by this application, not wait for the old database or present empty operational pages.

**How to apply:** Preserve the archive and use a traceable, duplicate-safe promotion. Historical entries remain unverified; source premiums are not collections, internal references are not insurer-issued policy numbers, and the importing administrator is a record owner rather than the original salesperson. Never fabricate activation, payment, referral attribution or earnings to fill a screen. Do not restore legacy connections without a new explicit request.

## Owner-confirmed corrections

Keep owner-confirmed corrections alongside the retained source. A current confirmation of active/cancelled status is not permission to rewrite historical monthly evidence.

**Why:** The owner supplied verified corrections without a historical effective date. Backdating them would invent when a policy changed; treating an active-source confirmation as a new activation could start unintended collections or remuneration.

**How to apply:** Show confirmed register evidence separately from native workflow status. Suppress confirmed duplicates operationally, but do not initiate cover or billing for a retained record solely from its source-status confirmation. Preserve passport values without converting them into South African ID numbers.