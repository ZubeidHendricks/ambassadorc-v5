---
name: Register AI boundaries
description: Provider choice, privacy and exact-answer requirements for register questions.
---

Use Replit-managed AI for register agents; do not silently substitute xAI or personal provider keys.

**Why:** The user declined an external-provider connection and explicitly requested Replit's AI keys.

**How to apply:** Missing managed credentials are a configuration blocker, not permission to invent credentials or present mocked answers as live AI results.

Keep identifiers local, compute totals across the actual matching dataset, and use source-row citations as samples rather than proof of an aggregate.

**Why:** Redaction can make different customer queries look identical, causing cache collisions. Spreadsheet text can also carry private data or instructions, including in object keys; source-sheet labels do not establish live policy state.

**How to apply:** Hash the unredacted local lookup identity for cache separation, send only allowlisted structured model context, and preserve exact server-calculated facts separately from generated wording.