---
name: Package firewall blocks
description: npm packages blocked by Replit's package security firewall in this project and how deployments fail because of them
---

# Package firewall blocks

Rule: `shell-quote` (every version tested: 1.7.4–1.8.3) is blocked by the Replit package security firewall ("Critical CVE" Socket policy). Any dependency that pulls it in breaks `npm install` during the deployment build with `403 Blocked by Security Policy`.

**Why:** The August 2026 publish failed at the install phase because root devDep `concurrently` depends on `shell-quote`. `concurrently` was removed; the root `dev` script now just points users to the workflows.

**How to apply:** Do not reintroduce `concurrently` (or other deps that need `shell-quote`). If a deployment build fails at "Installing packages" with a 403 from `package-firewall.replit.local`, check which dependency pulls the blocked package (`grep package-lock.json`) and remove/replace it — pinning other versions of the blocked package usually doesn't help.
