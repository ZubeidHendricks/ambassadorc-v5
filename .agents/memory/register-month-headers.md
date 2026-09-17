---
name: Register month headers
description: Source-format constraint for verifying historical register monthly views.
---

Monthly-register regression fixtures must include Excel date-typed headings, not only strings such as “January”.

**Why:** Inspection of retained LifeSaver source headers confirmed January–December headings are serialized datetime objects with full ISO timestamps. Text-only fixtures can pass while real month headings fail display recognition. Header presence alone does not establish that every monthly value is populated.

**How to apply:** Check both the archive detail display and analytical month extraction with typed date headers, text headers and blank monthly cells. Distinguish missing columns, blank values and a report's selected date range before concluding data was lost.