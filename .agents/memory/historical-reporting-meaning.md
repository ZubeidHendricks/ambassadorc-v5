---
name: Historical reporting meaning
description: Business boundaries for connecting historical LifeSaver registers to Global Book.
---

Global Book should report the imported historical registers, not illustrative figures or a silent switch to operational FoxPro/CRM records. Importing and reporting must leave operational customers, policies, sales, payments and earnings unchanged.

**Why:** The user explicitly chose historical data and CRM matching only, then asked to connect Global Book to the real Excel data after discovering its sample figures were unrelated to the archive.

**How to apply:** Preserve source statuses and label source-row counts separately from unique customers or active policies. A repeated customer ID can represent multiple products. Missing or blank monthly evidence is not proof of zero active policies.

Do not translate historical monthly text into Q-Link result codes, collected payment amounts, or activation status without a verified business mapping.

**Why:** The workbooks contain textual monthly history and listed premiums, not a verified payment ledger. The old illustrative Global Book layout is not a mapping specification.

**How to apply:** Show original statuses, keep PREMIUM and GR PREMIUM distinct, and identify premium sums as listed source premiums rather than collections.