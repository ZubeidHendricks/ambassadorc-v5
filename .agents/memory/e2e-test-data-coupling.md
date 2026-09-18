---
name: Playwright smoke tests vs live DB
description: Why e2e smoke tests go stale here and how to keep them robust
---

The dev servers share the user's development database, not an isolated fixture database. Tests can see changing user data; do not assume a freshly seeded dataset. See the database-wiring memory for environment details.

**Rule:** smoke assertions must target stable UI structure and permanent fixtures (e.g. the `System Admin` account), never volatile production values (specific person names, exact rand amounts) or a previous UI shape.

**Why:** tests broke without the app being broken — some hard-coded an ambassador name + exact earnings that were later removed from the DB (the ambassador/agent table holds only the `System Admin` fixture; the 85K records are clients, not agents), others asserted an old layout after a FoxPro-operations UI redesign.

**Caveat:** pages with hard-coded fallback content (e.g. Premium Changes worksheet rows) can render even if their backend fetch fails, so a render-only smoke check there does NOT prove the API works — needs route interception to verify data flow.

**How to apply:** anchor waits on static headings/fixtures, then assert structure; if real data legitimately appears missing, raise it with the user rather than silently relaxing the test.

## URL-driven tab history
Keep focus movement separate from activation for URL-driven tabs; test browser Back/Forward against settled URL and selected-tab state, not only click navigation.

**Why:** premium workspace testing initially showed history failing to restore selection. Manual activation passed a focused recheck with instrumented history events; automatic focus activation and stale bundles were possible contributors, not a conclusively isolated root cause.

**How to apply:** when changing URL-controlled tabs, verify POP navigation does not create a new pushState, and check keyboard focus separately from Enter activation. Confirm the browser loaded the latest bundle before diagnosing.
