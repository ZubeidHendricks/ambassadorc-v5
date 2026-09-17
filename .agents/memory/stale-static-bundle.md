---
name: Stale static bundle on default domain
description: Backend serves a committed static build on external port 80; browser tests can hit old code even while Vite dev is current.
---

The backend serves `backend/public` (a committed production build) and `.replit` maps external port 80 → backend port 3001. So the default dev domain can serve a **stale bundle** while the Vite dev server on port 5000 has the latest code.

**Why:** Frontend fixes appeared "not working" during browser testing — the tester was hitting the old bundle on port 80, not the Vite server.

**How to apply:** After frontend changes, rebuild and sync (`npm --prefix frontend run build`). Compare the JS/CSS asset references returned by the normal preview with `backend/public/index.html`, then verify that served UI in the browser. A passing audit against Vite on port 5000 alone does not prove the user's visible build is current. Suspect this first whenever a verified frontend fix "doesn't take effect."
