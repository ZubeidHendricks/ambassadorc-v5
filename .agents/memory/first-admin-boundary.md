---
name: First administrator boundary
description: Why first-account setup is user-driven and closes for any existing account.
---

First-administrator setup is for an empty account database only, not a password recovery or elevation mechanism. The deployment owner completes it personally using a private setup key.

**Why:** Production was published without accounts, while previously quoted development defaults did not exist there. Reusing seeds risks resetting passwords; allowing setup whenever no active admin exists could elevate access in an established CRM.

**How to apply:** Never present development/test credentials as verified production credentials. Keep the zero-account check atomic, do not reopen setup when an admin is disabled, and do not bypass the agent's read-only production access to provision accounts.