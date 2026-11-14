---
name: Q-Link identifiers
description: User-confirmed identifiers for the Cortex Q-Link PERSAL integration
---

PERSAL code is `3396`, institution code is `0290`, and payroll is `PAY=1` (PERSAL).

**Why:** The user explicitly supplied and confirmed these identifiers.

**How to apply:** Preserve institution code `0290` as text, including its leading zero. These identifiers are not credentials or authorization to submit deductions.

## Specification and retry safety

Use the user-supplied BUS-PAY-0009 XML Message Server Manual v7.8 as the XML contract.

**Why:** Section 6.2 explicitly says Q-Link does not use `KEY`; it merely echoes it. It is not provider-side duplicate protection. Section 7's resend suggestions do not satisfy the user's stricter no-duplicate requirement.

**How to apply:** Persist submission identity before sending. An uncertain outcome must remain blocked pending reconciliation or verified outcome; never blindly resend based on an unchanged `KEY`. TRX 6 replies contain root-level `SRC_IP` and `MSG`, unlike normal HDR/DATA replies. The maintenance examples conflict with the TRX definitions and require provider clarification before implementing live amend/stop.

## Commissioning boundary

No real deduction, upload, QADD or maintenance call is authorized until the user supplies an approved test client and explicitly says go. Netcash testing is live-environment; uploads must never auto-authorise, and release stays manual in its portal. Q-Link testing uses QA only.

**Why:** The user explicitly requires no real deductions during infrastructure development, even when credentials are later supplied.

**How to apply:** A true global switch and per-batch admin approval are necessary but not sufficient until commissioning is authorized. Keep mocked outcomes separate from actual policy payment records. Obtain the real SFTP layout instead of assuming the mock CSV is a provider format.
