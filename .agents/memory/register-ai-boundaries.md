---
name: Register AI boundaries
description: Provider choice, privacy and exact-answer requirements for register questions.
---

The intended provider is Grok by xAI, not Groq. Preserve explicit provider selection; do not silently fall back to another provider.

**Why:** The user corrected their earlier “groq” wording to “grok ai.” The earlier Groq choice was a naming misunderstanding, not a lasting provider preference.

**How to apply:** Missing or rejected credentials are a connection blocker, not permission to switch providers or present mocked answers as live AI results. Groq and Grok/xAI are distinct services.

Keep identifiers local, compute totals across the actual matching dataset, and use source-row citations as samples rather than proof of an aggregate.

**Why:** Redaction can make different customer queries look identical, causing cache collisions. Spreadsheet text can also carry private data or instructions, including in object keys; source-sheet labels do not establish live policy state.

**How to apply:** Never share results based on redacted prompts: different local lookup identities must remain separate. Send only allowlisted structured model context and preserve exact server-calculated facts separately from generated wording.

Contextual follow-ups must preserve the complete approved scope unless the administrator explicitly changes it.

**Why:** A plausible answer is still incorrect if a follow-up silently switches register, filter, time period, or customer identity.

**How to apply:** Treat conversational continuations as changes to the approved scope, not fresh unscoped questions. Keep local customer identity separate from public/model context.