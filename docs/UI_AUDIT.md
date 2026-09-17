# Playwright UI/UX audit

## Scope

Tested the local application with Chromium at 1440 × 900 and 390 × 844.
The audit covers 38 authenticated entry routes at both sizes, using an existing
admin account. It checks rendered content, expected redirects, browser console
errors, failed API responses, horizontal overflow, and computed table separators.
Selected page screenshots and populated-table screenshots are attached to the
Playwright HTML report.

The interaction checks cover keyboard sorting, pagination, search, empty states,
modal opening/closing and focus restoration, command search/navigation, mobile
menu access, and sign-out. Populated client-table checks intercept browser requests
with 25 synthetic clients; they do not create database records. Other route checks
use the running API and its existing data. Authenticated browser requests other
than GET/HEAD/OPTIONS are blocked by this suite.

## Fixes

- **Table row lines:** supplied shared 1px gray-300 cell separators between body
  rows, including custom tables that had no row borders. Header separators have
  a default too, while existing explicit header styles remain overridable. Shared
  data tables now have a white surface instead of blending into the gray page.
- **Table accessibility:** sortable headings are native keyboard-operable buttons;
  search has an accessible name and pagination identifies the current page.
  Pagination controls can wrap on narrow screens.
- **Mobile overflow:** corrected intrinsic grid widths and campaign/leaderboard
  layouts on Agents; allowed document action buttons to wrap; contained messaging
  tabs and pipeline stages in their own horizontal scrollers.
- **Unexpected document scrolling:** positioned tables so absolutely positioned
  screen-reader labels remain inside table scrollers. This affected export/master
  records and historical registers on mobile.
- **Modal focus:** closing shared modals restores focus to the opener when it
  still exists.
- **Landmarks:** removed the nested main landmark on Ask Registers; the application
  layout already provides one.

## Verification

- `npm run test:ui`: 88 checks (38 routes + 6 interaction scenarios, at two sizes).
- `SMOKE_BASE_URL=http://localhost:5000 npm run test:e2e`: existing 23-check smoke suite.
- `npx playwright test --project=auth-tests --reporter=list`: login form, invalid
  credentials, and successful login.
- `npm --prefix frontend run smoke:admin-pages`: static admin page/navigation checks.
- Frontend TypeScript and production build checks.

The operations-export scenario opens Monthly Premium and Global Book rather than
checking only the default tab. It checks that each wide table scrolls inside an
accessible, focusable region, so outer-layout clipping cannot disguise overflow.

The sales-navigation scenario switches all three Sales tabs, uses the sidebar
and browser history, and checks that the unsaved capture draft and referral
attribution survive without submitting a sale.

The production build reports the existing large-bundle warning (roughly 2 MB of
JavaScript before gzip). Route-level code splitting is a worthwhile performance
follow-up; these changes do not address it.

## Boundaries and remaining observations

This is a read-only browser regression audit, **not certification that every
business workflow works**. Several operational tables currently contain no
records; their empty states and headers were checked, not complete live-data
lifecycles. The synthetic table test specifically addresses populated-table UX.

- No live messages, payments, sales changes, assignments, imports, provider
  submissions, sync jobs, or SQL queries were executed.
- The Messaging Center displays **UltraMsg not connected** in this environment.
  Page loading does not establish that external delivery/integrations work.
- The header notification bell currently has no action handler. It should not be
  treated as a functioning notification feature.
- Admin credentials were used throughout the route audit; separate ambassador,
  agent, and QA-account authorization tests were not performed.
- Detail routes requiring existing record IDs, every tab/dialog, Firefox, Safari,
  real mobile devices, and a full screen-reader/WCAG audit remain outside this pass.
- Some forms still use visual labels without explicit input associations; a
  broader form-accessibility review is recommended.

## Repeat the audit

Install project dependencies and prepare the normal development database/account.
Run from the repository root:

```sh
npm run test:ui
```

The UI audit defaults to the compiled application on port 3001—the same build
served by the normal preview—not the separate Vite source server on port 5000.
After frontend edits, run `npm --prefix frontend run build` to rebuild and copy
the UI into `backend/public` before auditing. Set `SMOKE_BASE_URL` to audit another
development URL explicitly. A passing audit against port 5000 alone does not
verify the build visible in the normal preview or on the published site.

The configuration reuses the local servers on ports 3001 and 5000, or starts them
using the existing Playwright web-server configuration. It uses the existing test
admin defaults; override `SMOKE_ADMIN_MOBILE` and `SMOKE_ADMIN_PASSWORD` for a
different local account. It does not seed or migrate the database.

Chromium is resolved from `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, then the system
`chromium` command, then Playwright's managed browser. If needed, install the
managed browser with `npx playwright install chromium`.

Open results with `npx playwright show-report`. Screenshots and failure traces are
local ignored artifacts; they can contain application data and should not be
published without review. Run browser suites sequentially because they share the
report and results directories.