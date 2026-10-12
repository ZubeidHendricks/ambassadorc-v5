---
name: Provider feedback boundaries
description: Normalized operational CSVs and encryption assumptions for the spreadsheet-defined process.
---

The supplied Book2 spreadsheet specifies an operational process, not Netcash or Q-Link vendor file layouts or upload APIs. Treat generated files and normalized imported feedback as internal exchange formats until actual provider specifications are supplied and verified. File generation is not transmission or provider acceptance.

**Why:** Claiming provider compatibility from a process diagram would hide an unimplemented integration and create misleading operational status.

**How to apply:** Preserve explicit preview/confirmation, provenance and duplicate/stale protections. Label files as generated, not sent. Provider success updates operational records only; the policy lifecycle remains the activation/earnings authority.

In Book2, Guardrisk names the feedback source for the Q-Link branch, not a third export path.

**Why:** The workbook explicitly places “Success feedback file (Guardrisk)” after “Q-Link Success.” Treating it as another provider would disconnect feedback from the exported sale.

**How to apply:** Label that feedback choice “Guardrisk (Q-Link)” while retaining QLINK matching. Keep the feedback-updated operational master distinct from immutable historical workbook imports.

Bank data uses a dedicated stable encryption key, not the JWT/session secret. Keep encrypted data decryptable when authentication keys rotate; do not replace the encryption key without a planned data re-encryption process.

**Why:** Authentication secret rotation must not silently destroy access to saved bank repairs and retained sensitive export files.

**How to apply:** Require secure encryption configuration before saving bank data or exporting corrected details. Never log plaintext bank fields, put them in list/audit responses, or silently fall back to plaintext storage.

Failed provider feedback creates a call-back task, not permission to change collection method. The user approved a flow requiring client contact, recorded debit-order authorization evidence, and QA approval before Netcash re-export.

**Why:** Agents must call the client to obtain banking details; a saved account number or consent checkbox alone does not complete operational review.

**How to apply:** Keep no-answer/callback, declined and wrong-number outcomes out of exports. Submit contacted, authorized repairs to QA; only approval may switch collection to debit order and mark a repair ready. A return to the agent or a new provider failure invalidates prior readiness.

Historical master-register imports preserve source records separately from operational policy activation. Retain ambiguous, duplicated or incomplete rows rather than discarding them or inventing policy/payment meanings.

**Why:** The user requires all source data retained, but a sheet labelled Active and a monthly Paid cell are not sufficient authorization to create new sales, payment transactions or retrospective earnings.

**How to apply:** Keep original source values and provenance accessible. Any later conversion into operational clients, policies or payment events needs explicit mapping and reconciliation; never silently activate archived records.

The CORTEX naming request applies to workspace branding, not the insurer's legal identity or an assertion of statutory-notice compliance. A native policy premium update is not confirmation of a changed bank/PERSAL deduction.

Visible platform branding should use CORTEX and Document archive workspace, not inherited FoxPro/FoxBill/AmbassadorC names. Document delivery is part of CORTEX, not a separate branded system. Keep historical provenance truthful using neutral source terminology rather than implying CORTEX originated archived records.

**Why:** The interface notes combined branding, policy changes and statutory communications, but supplied no legal notice-period rules or authorization to change collection-provider instructions.

**How to apply:** Preserve legal issuer/underwriter details, avoid promising automatic deduction changes in PDFs, and keep catalogue rates, policy premiums, gateway acceptance and recipient delivery distinct. Require explicit approval before policy changes and message attempts; uncertain gateway outcomes must be reconciled rather than blindly retried.

Do not replace the confirmed Q-Link XML/SFTP approach with REST solely because documentation lists collection endpoints and a QA environment.

**Why:** The documentation reviewed on 2026-10-12 labels collection instructions SOCPEN (87) while also mentioning PERSAL rules in field descriptions. A documented QA URL does not establish PERSAL enablement, account access, or isolation from real deductions.

**How to apply:** Obtain provider confirmation of PERSAL REST eligibility and safe test onboarding first. Documentation login credentials are not transaction credentials; immediate instruction acceptance is not proof of collection.