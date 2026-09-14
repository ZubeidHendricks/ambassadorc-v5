---
name: Provider feedback boundaries
description: Normalized operational CSVs and encryption assumptions for the spreadsheet-defined process.
---

The supplied Book2 spreadsheet specifies an operational process, not Netcash or Q-Link vendor file layouts or upload APIs. Treat generated files and normalized imported feedback as internal exchange formats until actual provider specifications are supplied and verified. File generation is not transmission or provider acceptance.

**Why:** Claiming provider compatibility from a process diagram would hide an unimplemented integration and create misleading operational status.

**How to apply:** Preserve explicit preview/confirmation, provenance and duplicate/stale protections. Label files as generated, not sent. Provider success updates operational records only; the policy lifecycle remains the activation/earnings authority.

Bank data uses a dedicated stable encryption key, not the JWT/session secret. Keep encrypted data decryptable when authentication keys rotate; do not replace the encryption key without a planned data re-encryption process.

**Why:** Authentication secret rotation must not silently destroy access to saved bank repairs and retained sensitive export files.

**How to apply:** Require secure encryption configuration before saving bank data or exporting corrected details. Never log plaintext bank fields, put them in list/audit responses, or silently fall back to plaintext storage.

Failed provider feedback creates a call-back task, not permission to change collection method. The user approved a flow requiring client contact, recorded debit-order authorization evidence, and QA approval before Netcash re-export.

**Why:** Agents must call the client to obtain banking details; a saved account number or consent checkbox alone does not complete operational review.

**How to apply:** Keep no-answer/callback, declined and wrong-number outcomes out of exports. Submit contacted, authorized repairs to QA; only approval may switch collection to debit order and mark a repair ready. A return to the agent or a new provider failure invalidates prior readiness.