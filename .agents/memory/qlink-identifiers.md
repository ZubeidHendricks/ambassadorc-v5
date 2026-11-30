---
name: Q-Link identifiers
description: User-confirmed identifiers for the Cortex Q-Link PERSAL integration
---

Send `INST=3396` in every Q LINK XML header; `290`/`0290` is the PERSAL code, not the institution. Payroll is `PAY=1` (PERSAL).

**Why:** Kobus (Q LINK) confirmed on 27 Nov 2026. Sending INST 0290 returns ERR 1051 "IP address not registered" even from whitelisted IPs, which looks like an IP problem but isn't. With 3396 the TRX 6 test is accepted.

**How to apply:** Do not diagnose 1051 as IP whitelisting until INST is checked. The QA server returns SRC_IP/MSG inside HDR, not at the root as the manual shows. The XML user (3396TML…) differs from web enquiry users (3396T00x); web users are for the portal, not XML.

## Specification and retry safety

Use the user-supplied BUS-PAY-0009 XML Message Server Manual v7.8 as the XML contract.

**Why:** Section 6.2 explicitly says Q-Link does not use `KEY`; it merely echoes it. It is not provider-side duplicate protection. Section 7's resend suggestions do not satisfy the user's stricter no-duplicate requirement.

**How to apply:** Persist submission identity before sending. An uncertain outcome must remain blocked pending reconciliation or verified outcome; never blindly resend based on an unchanged `KEY`. TRX 6 replies contain root-level `SRC_IP` and `MSG`, unlike normal HDR/DATA replies. The maintenance examples conflict with the TRX definitions and require provider clarification before implementing live amend/stop.

## Commissioning boundary

No real deduction, upload, QADD or maintenance call is authorized until the user supplies an approved test client and explicitly says go. Netcash testing is live-environment; uploads must never auto-authorise, and release stays manual in its portal. Q-Link testing uses QA only.

**Why:** The user explicitly requires no real deductions during infrastructure development, even when credentials are later supplied.

**How to apply:** A true global switch and per-batch admin approval are necessary but not sufficient until commissioning is authorized. Keep mocked outcomes separate from actual policy payment records. Obtain the real SFTP layout instead of assuming the mock CSV is a provider format.

## Amendments (QUPD/QDEL) on QA

Kobus confirmed amendments go as TRX 5 with SEPDI fields (saved under attached_assets/qlink/). PERSAL test deductions use deduction type 0201 (Insurance: Legal), not 3396.

**Why:** Earlier code wrongly used 3396 as the deduction type, from the same 3396/0290 confusion.

**How to apply:** A TRX 1 enquiry by employee number alone returns birthdate and department but not name or ID; surname/initials are compulsory on TRX 5, so get them from Q LINK or the web portal rather than inventing them.

## QA test server checks (30 Nov 2026)

On 30 Nov 2026 the Q-Link QA server accepted QUPD and QDEL lines with placeholder names (TEST / T) and birthdate+0000000 IDs. QA therefore does not check names on maintenance lines. Do not treat QA acceptance as proof that real member identities are correct.

**Why:** Live PERSAL may be stricter.

## Live login

The user says 3396XML003 is the live Q-Link login. Q-Link's activation email (30 Nov 2026) called it a web user on gov.qlink.co.za. It is stored as separate live secrets; the QA user secrets are unchanged.

**Why:** Test and live credentials must never be mixed.

**How to apply:** Payroll runs have a Q-Link-only live lock (env QLINK_LIVE_SENDING_ENABLED), separate from the general provider lock that also covers Netcash. The user said "don't send", so leave it unset until they explicitly ask to switch live on. On 30 Nov 2026, with the user's explicit go-ahead, a single TRX 6 to https://gov.qlink.co.za/cgi-bin/XmlProc via Fixie was answered with "WELCOME TO THE QLINK XML TRANSACTION SERVER" (SRC_IP 54.217.142.99). Live replies echo USER and PSWD in HDR, so always redact them. Never probe live automatically; every live call needs the user's go-ahead.

## Inflation flag on premium increases

Procedure manual V2.8: a PERSAL/DOD/SASSA premium increase without INFL_UPD=Y counts as a product change that needs a new mandate. Inflation increases are capped at 15% of the premium or R10, whichever is higher.

**Why:** Nicole's QUPD files carry no inflation column and no current premium.

**How to apply:** Ask the team whether a batch is annual inflation increases before sending it. Never set the flag silently. The cap can only be checked when the current premium is known.

## Other payrolls (BMA, payroll 94)

Nicole's January 2027 QUPD workbook has one sheet per payroll (PERSAL_0001, PERSAL_BMA_94). Payroll 94 is BMA on Q-Link's non-government platform. It is not in the manual's payroll list, so Cortex holds payroll-94 runs as drafts until Kobus confirms the header values (PAY, INST, user).

**Why:** Sending with an unconfirmed payroll could post deductions to the wrong payroll.

**How to apply:** Add a payroll to the confirmed list only after Q-Link confirms it in writing. Nicole's files use Q-Link's own columns, and their Amount is in cents.

**How to apply (identities):** Payroll runs require real surname, initials and ID from the file or the register. Never default these to placeholders for live use.
