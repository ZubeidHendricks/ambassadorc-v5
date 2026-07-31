# AmbassadorC v5 — C4 Architecture

South African insurance ambassador platform: government employees ("ambassadors") refer colleagues, agents dial and convert leads into policy sales, QA reviews every sale before activation, commissions and ambassador payouts are tracked, and premiums are collected via Persal payroll deduction (Q-Link) or debit order (Netcash/SagePay). A legacy FoxPro/SQL-Server system is synchronised nightly.

| | |
|---|---|
| **Scope** | The full repl: `frontend/` (React SPA), `backend/` (Express API), `backend/prisma/schema.prisma` (single schema), plus deployment scripts `build.sh` / `start.sh`. |
| **Status** | As-built. Every count and file reference below was derived from source — see §0. |
| **Generator** | This file is the source (Markdown + Mermaid). Rebuild the PDF with `node scripts/build-architecture-pdf.mjs docs/ARCHITECTURE.md docs/AmbassadorC-v5-C4-Architecture.pdf`. |
| **Database** | Replit-managed PostgreSQL — a **helium** dev instance and a separate **neon** production instance. Schema changes reach production via the Publish flow, never `prisma db push` (it would drop the `sync_*` FoxPro tables). |
| **Companion docs** | `replit.md` (setup notes) · `diagrams/` (standalone C4/UML/DFD renders) |

**Contents** 0. Derivation · 1. Principles · 2. L1 Context · 3. L2 Containers · 4. L3 Components · 5. L4 Code · 6. Dynamic views · 7. State machines · 8. Data model · 9. Deployment · 10. Cross-cutting · 11. Documented vs built · 12. Where to make a change

## 0. How this document was derived

Numbers in architecture documents rot. Every count here is reproducible — run these from the repl root:

| Fact | Value | Command |
|---|---|---|
| Route modules | 24 | `ls backend/src/routes/*.ts \| wc -l` |
| HTTP handlers | 158 | `grep -rhoE 'router\.(get\|post\|put\|patch\|delete)\(' backend/src/routes \| wc -l` |
| Prisma models | 35 | `grep -c '^model ' backend/prisma/schema.prisma` |
| Prisma enums | 28 | `grep -c '^enum ' backend/prisma/schema.prisma` |
| Frontend page modules | 38 | `ls frontend/src/pages/*.tsx frontend/src/pages/admin/*.tsx \| wc -l` |
| Shared UI components | 19 | `ls frontend/src/components/**/*.tsx frontend/src/components/*.tsx \| wc -l` |
| AI agents | 6 | `ls backend/src/agents/*.ts \| grep -v index \| wc -l` |
| Integration adapters | 8 | `ls backend/src/integrations/*.ts \| grep -v index \| wc -l` |
| Zod validator schemas | 20+ | `grep -c 'export const' backend/src/lib/validators.ts` |

Handler counts per route module (same command, scoped): the largest are `admin`, `sales`, `leads`, `integrations`, `sync`; the smallest is `leaderboard`.

## 1. Architecture principles

| Principle | What it means here | Where it is enforced |
|---|---|---|
| **Single schema owner** | One Prisma schema defines every table; the API is the only writer. `build.sh` copies it to the repo root for deploy-time generation but never pushes it. | `backend/prisma/schema.prisma` · `build.sh:5` |
| **Everything behind `/api`, one token** | Every route module mounts under `/api/*`; all except `/api/auth` and `/api/webhooks` sit behind the same Bearer-JWT middleware. | `backend/src/index.ts:124-147` · `backend/src/middleware/auth.ts` |
| **Roles checked in the handler, not the router** | There is no central `requireRole` middleware. Each privileged handler loads the caller and checks `role` inline (e.g. `ambassador?.role === "ADMIN"`). | `backend/src/routes/admin.ts:21` · `routes/leads.ts:39` · `routes/integrations.ts:41` |
| **Fail-loud validation** | Request bodies are parsed with strict Zod schemas that mirror Prisma enums (`Province`, `LeadStatus`, …) and literal requirements (`acceptTerms: z.literal(true)`). A label like `"Gauteng"` is rejected; only `"GAUTENG"` passes. | `backend/src/lib/validators.ts` |
| **Automation is an agent, business rules are workflows** | Recurring jobs (lead scoring, auto-QA, SMS dispatch, commission calc, debit-order reconciliation, welcome packs) are registered with a single orchestrator; multi-step business processes are DB-persisted workflow templates fired by triggers. | `backend/src/agents/index.ts` · `backend/src/workflows/engine.ts:249` |
| **Pluggable externals with redacted credentials** | Q-Link, Netcash, SagePay, Guardrisk, SMS Portal, UltraMsg, ViciDialer and Zapier-WhatsApp sit behind `IntegrationConfig` rows; non-admins see `***REDACTED***` credentials; seeding never overwrites live credentials. | `backend/src/integrations/index.ts:90,122` |
| **FoxPro is legacy, isolated and read-mostly** | The nightly sync reads the FoxPro SQL Server Express with `NOLOCK` into dedicated `sync_*` tables; writes back only through a dedicated module. | `backend/src/sync/engine.ts` · `sync/foxpro-writeback.ts` |
| **Deploy as one** | Production runs a single Node process: the compiled API also serves the built SPA from `backend/public`. Development runs two processes (Vite :5000, API :3001). | `backend/src/index.ts:155` · `build.sh` · `start.sh` |

## 2. L1 — System context

```plantuml
@startuml
!include <C4/C4_Context>
Person(amb, "Ambassador", "Gov employee; refers colleagues, tracks leads & payouts")
Person(staff, "Admin / Agent / QA Officer", "Pipeline, dialler, sales capture, QA, commissions, reports")
Person(client, "Client / Referred colleague", "Buys the policy")

System(sys, "AmbassadorC v5", "Referrals, lead pipeline, sales, QA, commissions, payouts, premium collection")

System_Ext(qlink, "Q-Link (Persal)", "Government payroll deduction batches")
System_Ext(netcash, "Netcash / SagePay", "Debit orders & card payments")
System_Ext(smsp, "SMS Portal / UltraMsg / Zapier-WhatsApp", "SMS & WhatsApp messaging")
System_Ext(vici, "ViciDialer", "Outbound call centre dialler")
System_Ext(gr, "Guardrisk", "Underwriter")
System_Ext(fox, "Legacy FoxPro / SQL Server Express", "System of record being replaced")

Rel(amb, sys, "registers, submits referrals & leads", "HTTPS")
Rel(staff, sys, "manages pipeline, sales, QA, payouts", "HTTPS")
Rel(sys, client, "SMS / WhatsApp")
Rel(sys, qlink, "deduction batch files", "22:00 UTC")
Rel(sys, netcash, "debit order batches & transactions")
Rel(sys, smsp, "messages")
Rel(sys, vici, "lead lists")
Rel(sys, gr, "policy data")
Rel(fox, sys, "nightly sync 02:00 UTC", "MSSQL / NOLOCK")
@enduml
```

## 3. L2 — Containers

```plantuml
@startuml
!include <C4/C4_Container>
Person(amb, "Ambassador")
Person(staff, "Admin / Agent / QA")

System_Boundary(sys, "AmbassadorC v5") {
  Container(spa, "Single-Page App", "React 19 · Vite · TypeScript", "8 ambassador pages + 30 admin pages; AuthContext + JWT in localStorage; typed API client (frontend/src/lib/api.ts)")
  Container(api, "REST API", "Node.js · Express · TypeScript", "24 route modules · 158 handlers under /api/*; helmet, CORS, rate limits, Zod, JWT; + 6 scheduled AI agents + workflow engine")
  ContainerDb(db, "PostgreSQL", "Replit-managed · Prisma ORM", "35 models · 28 enums + sync_* FoxPro mirror tables")
}

System_Ext(qlink, "Q-Link")
System_Ext(netcash, "Netcash / SagePay")
System_Ext(smsp, "SMS / WhatsApp gateways")
System_Ext(fox, "FoxPro SQL Server")

Rel(amb, spa, "Uses", "HTTPS")
Rel(staff, spa, "Uses", "HTTPS")
Rel(spa, api, "JSON/REST · Bearer JWT", "/api/*")
Rel(api, db, "Prisma Client", "SQL")
Rel(api, qlink, "midnight export", "22:00 UTC")
Rel(api, netcash, "debit order batches")
Rel(api, smsp, "send + delivery status")
Rel(fox, api, "daily sync", "02:00 UTC")
@enduml
```

**Dev vs prod topology.** In development two workflows run: Vite on :5000 (the preview) and the API on :3001. In production one container runs `node dist/index.js`; `backend/src/index.ts:155` serves the built SPA from `backend/public` and external port 80 maps to :3001. Consequence: the default domain serves whatever bundle was last committed to `backend/public` — rebuild it whenever the frontend changes (see §11).

## 4. L3 — Components (REST API)

```plantuml
@startuml
!include <C4/C4_Component>
Container(spa, "React SPA")
ContainerDb(db, "PostgreSQL")

Container_Boundary(api, "Express API - backend/src/") {
  Component(mw, "Middleware stack", "index.ts:64-107", "helmet, CORS, rate limits, 10kb body caps")
  Component(auth, "auth routes", "/api/auth", "bcrypt + JWT issue")
  Component(portal, "Ambassador portal", "6 modules", "ambassadors, referrals, leads, dashboard, leaderboard, ambassador-payments")
  Component(crm, "CRM & sales", "6 modules", "clients, products, policies, sales, commissions, agents")
  Component(ops, "Operations", "5 modules", "qa, workflows, documents, sms, reports, query")
  Component(fin, "Payments & integrations", "4 modules", "payments, integrations, sync, webhooks")
  Component(val, "Zod validators", "lib/validators.ts", "strict enums, literal acceptTerms")
  Component(jwtm, "authenticate middleware", "middleware/auth.ts", "Bearer JWT verification")
  Component(agents, "AgentOrchestrator", "agents/index.ts", "6 agents on setInterval")
  Component(wf, "Workflow engine", "workflows/engine.ts", "8 trigger types")
  Component(sync, "Sync engine", "sync/engine.ts", "FoxPro MSSQL, NOLOCK")
  Component(exp, "Export engine", "exports/engine.ts", "Q-Link / Netcash batches")
  Component(prisma, "Prisma Client", "lib/prisma.ts", "type-safe data access")
}

Rel(spa, mw, "HTTPS JSON, Bearer JWT")
Rel(mw, auth, "routes")
Rel(mw, portal, "routes")
Rel(mw, crm, "routes")
Rel(mw, ops, "routes")
Rel(mw, fin, "routes")
Rel(portal, jwtm, "router.use(authenticate)")
Rel(crm, jwtm, "router.use(authenticate)")
Rel(auth, val, "parse")
Rel(portal, val, "parse")
Rel(crm, val, "parse")
Rel(crm, wf, "triggerWorkflows()")
Rel(agents, prisma, "")
Rel(wf, prisma, "")
Rel(sync, prisma, "")
Rel(exp, prisma, "")
Rel(auth, prisma, "")
Rel(portal, prisma, "")
Rel(crm, prisma, "")
Rel(ops, prisma, "")
Rel(fin, prisma, "")
Rel(prisma, db, "SQL")
@enduml
```

The six agents (`lead-scorer`, `qa-auto-checker`, `sms-dispatcher`, `commission-calculator`, `debit-order-reconciler`, `welcome-pack-sender`) are pure functions returning `AgentResult`, registered with `AgentOrchestrator` (`agents/index.ts:27`) which schedules them with `setInterval` and exposes them for manual runs via `/api/agents`. Two additional schedulers start in `index.ts:249-259`: the FoxPro daily sync (02:00 UTC) and the midnight export (22:00 UTC = 00:00 SAST) that batches QA-passed sales to Q-Link and Netcash.

## 5. L4 — Code: the auth slice

The only token minter is `lib/jwt.ts`; every protected route module starts with `router.use(authenticate)`.

| Step | File | What happens |
|---|---|---|
| 1 | `backend/src/routes/auth.ts:25` | `POST /api/auth/register` destructures the Zod-validated body — including `acceptTerms`, which must be literal `true`. |
| 2 | `backend/src/lib/validators.ts:32` | `registerSchema` — strict enums (`Province`), SA mobile format, password rules. |
| 3 | `backend/src/routes/auth.ts` | `bcrypt.hash` the password; create `Ambassador` (role `AMBASSADOR`). |
| 4 | `backend/src/lib/jwt.ts:12` | `signToken({id, mobileNo, role})` — HS256, `JWT_EXPIRES_IN` default `7d`. |
| 5 | `backend/src/middleware/auth.ts:8` | `authenticate` verifies the Bearer token and attaches `req.ambassador`. |
| 6 | per-handler | Privileged handlers re-load the ambassador and check `role` inline. |

**Why this slice matters.** Two properties hold: passwords only ever exist as bcrypt hashes, and one module owns signing/verification. One property does **not** hold: `lib/jwt.ts:3` falls back to the string `"fallback-dev-secret-change-me"` when `JWT_SECRET` is unset — a service started without the variable would mint forgeable tokens instead of refusing to start (tracked as an open task; see §11).

## 6. Dynamic views

### 6.1 Registration & login

```plantuml
@startuml
actor Ambassador as A
participant "React SPA" as SPA
participant "/api/auth" as API
participant "Zod validators" as V
database PostgreSQL as DB

A -> SPA : form (mobileNo, password,\nprovince, acceptTerms...)
SPA -> API : POST /register\n{province:"GAUTENG", acceptTerms:true}
API -> V : registerSchema.parse(body)
alt invalid
  V --> API : ZodError
  API --> SPA : 400 "Validation failed"
else valid
  API -> DB : findUnique(mobileNo) - must be free
  API -> API : bcrypt.hash(password)
  API -> DB : create Ambassador (AMBASSADOR)
  API -> API : signToken() - HS256, 7d
  API --> SPA : 201 {token, ambassador}
  SPA -> SPA : store token, set AuthContext
  SPA --> A : /dashboard
end
@enduml
```

### 6.2 Referral → sale → commission (the money path)

```plantuml
@startuml
actor Ambassador as AMB
actor Agent as AG
actor "QA Officer" as QA
participant "Express API" as API
participant "Workflow engine" as WF
database PostgreSQL as DB
participant "Q-Link / Netcash" as EXT

AMB -> API : POST /api/referrals (batch of colleagues)
API -> DB : ReferralBatch + Referral[] (PENDING)
note over API,DB : lead-scorer agent ranks leads on its interval
AG -> API : PATCH /api/leads/:id {callOutcome}
API -> DB : Lead -> CONTACTED / CallbackRequest
AG -> API : POST /api/sales (client, product, tier, dependants)
API -> DB : upsert Client - create Policy(PENDING) + Sale(QA_PENDING)
API -> WF : triggerWorkflows(ON_SALE_CREATED)
QA -> API : POST /api/qa {status: PASSED}
API -> DB : QualityCheck PASSED - Sale QA_APPROVED - Policy ACTIVE
API -> WF : triggerWorkflows(ON_QA_APPROVED)
note over API,DB : commission-calculator agent creates Commission rows
note over API,EXT : 22:00 UTC - export engine batches QA-passed sales
API -> EXT : Q-Link deduction file / Netcash debit orders
AMB -> API : GET /api/ambassador-payments - payout status
@enduml
```

## 7. State machines

All statuses are Prisma enums (`backend/prisma/schema.prisma`); transitions happen in route handlers and agents.

```plantuml
@startuml
left to right direction
state "Sale (SaleStatus)" as s {
  [*] --> NEW
  NEW --> QA_PENDING
  QA_PENDING --> QA_APPROVED : QA pass
  QA_PENDING --> QA_REJECTED : QA fail
  QA_APPROVED --> ACTIVE : policy activated
  ACTIVE --> CANCELLED
  QA_REJECTED --> CANCELLED
}
@enduml
```

```plantuml
@startuml
left to right direction
state "Policy (PolicyStatus)" as p {
  [*] --> PENDING
  PENDING --> ACTIVE : QA approved
  ACTIVE --> LAPSED : payments fail
  ACTIVE --> CANCELLED
  LAPSED --> ACTIVE : reinstated
}
state "Lead (LeadStatus)" as l {
  state "NEW" as lNEW
  [*] --> lNEW : submitted
  lNEW --> CONTACTED : dialler outcome
  CONTACTED --> PAID : converted, ambassador paid
  CONTACTED --> CLOSED
}
@enduml
```

```plantuml
@startuml
left to right direction
state "QualityCheck" as q {
  [*] --> PENDING
  PENDING --> PASSED
  PENDING --> FAILED
  PENDING --> ESCALATED
  ESCALATED --> PASSED
  ESCALATED --> FAILED
}
state "Commission" as c {
  state "PENDING" as cPENDING
  state "CANCELLED" as cCANCELLED
  [*] --> cPENDING
  cPENDING --> PAID
  cPENDING --> cCANCELLED
}
state "WelcomePack" as w {
  [*] --> SENT
  SENT --> VIEWED : DocumentView
  VIEWED --> SIGNED : ESignature
}
@enduml
```

## 8. Data model

35 models in six domains. Deletion policy encodes governance: financial records use `onDelete: Restrict` (no silent data loss); owned children use `Cascade`.

```plantuml
@startuml
left to right direction
hide circle
hide members
entity Ambassador
entity ReferralBatch
entity Referral
entity Lead
entity AmbassadorPayment
entity Client
entity Product
entity PremiumTier
entity Policy
entity Sale
entity Dependant
entity QualityCheck
entity Commission
entity DebitOrder
entity Payment
entity PremiumChange
entity WelcomePack
entity ESignature
entity DocumentView
entity Workflow
entity WorkflowStep
entity WorkflowInstance
entity WorkflowStepInstance

Ambassador ||--o{ ReferralBatch : owns
ReferralBatch ||--o{ Referral : contains
Ambassador ||--o{ Lead : submits / assigned agent
Ambassador ||--o{ AmbassadorPayment : receives
AmbassadorPayment ||--o{ Lead : pays for
Ambassador ||--o{ Sale : captures (agent)
Ambassador ||--o{ Commission : earns
Ambassador ||--o{ QualityCheck : performs (checker)

Client ||--o{ Policy : holds
Client ||--o{ Sale : subject of
Product ||--o{ PremiumTier : offers
Product ||--o{ Policy : underlies
Sale ||--o{ Dependant : covers
Sale ||--o{ QualityCheck : reviewed by
Sale ||--o{ Commission : generates

Policy ||--o{ DebitOrder : collected via
Policy ||--o{ Payment : receives
Policy ||--o{ PremiumChange : adjusted by
Policy ||--o{ WelcomePack : documented by
WelcomePack ||--o{ ESignature : signed via
WelcomePack ||--o{ DocumentView : viewed via

Workflow ||--o{ WorkflowStep : defines
Workflow ||--o{ WorkflowInstance : runs
WorkflowInstance ||--o{ WorkflowStepInstance : executes
@enduml
```

Not shown for legibility: `NumberChangeRequest`, `SalesCampaign`, `CallbackRequest`, `SmsMessage`, `AuditLog`, and the integration layer (`IntegrationConfig`, `QLinkBatch`, `SagePayTransaction`, `SmsBatch`, `FileExport`, `PremiumUpdate`, `WelcomePackLog`) — flat operational tables keyed to the domains above.

**Key uniqueness constraints:** `Ambassador.mobileNo`, `Client.idNumber`, `Policy.policyNumber`. SA ID numbers are Luhn-validated with DOB/gender/citizenship extraction in `backend/src/lib/sa-id.ts`.

## 9. Deployment

| Aspect | Value | Source |
|---|---|---|
| Target | Replit Autoscale, single container | deployment config |
| Build | `build.sh` — backend `npm install` + `prisma generate` (**no schema push**) + `tsc`, then frontend `vite build` → copied to `backend/public` | `build.sh` |
| Run | `start.sh` → `node dist/index.js` on :3001; external :80 → :3001 | `start.sh` · `.replit` |
| Static serving | production only: `express.static(backend/public)` | `backend/src/index.ts:155` |
| Databases | dev: Replit helium Postgres · prod: separate neon Postgres; prod schema updated by the Publish flow | `replit.md` |
| Env | `JWT_SECRET`, `JWT_EXPIRES_IN`, `PORT`, `NODE_ENV` (dev via `.replit [userenv]`), `SESSION_SECRET`, `DATABASE_URL` (runtime-managed) | environment |
| Health | `GET /api/health` — status, timestamp, uptime | `index.ts:110` |
| Startup jobs | seed workflow templates, seed integration configs, schedule daily sync (02:00 UTC) and midnight export (22:00 UTC) | `index.ts:226-259` |

## 10. Cross-cutting concerns

**Security.** TLS terminates at the Replit proxy (`trust proxy` set at `index.ts:60`). `helmet()` sets security headers. CORS allows credentialed requests. Rate limits: 100 req/15 min per IP on `/api`, 20/15 min on `/api/auth` (relaxed to 10 000/500 in development). Bodies capped at 10 kb. Passwords: bcrypt. Sessions: stateless HS256 JWTs, 7-day expiry. Roles: `AMBASSADOR` (default), `AGENT`, `QA_OFFICER`, `ADMIN` — checked inline per handler. Integration credentials are redacted for non-admins.

**Validation.** Every mutating endpoint parses its body through `lib/validators.ts`; Zod enums mirror Prisma enums exactly, so invalid states are rejected at the boundary rather than at the database.

**Compliance surface.** Consent is captured twice: `acceptTerms` (literal `true`) at registration and `ESignature` + `DocumentView` rows against each `WelcomePack`. Every sale passes a `QualityCheck` before its policy activates (FAIS-style 4-eyes review). `AuditLog` records sensitive actions. `onDelete: Restrict` on financial models prevents destructive cascades.

**Observability.** Console logging per subsystem (orchestrator, sync, exports); agent runs return structured `AgentResult`s; sync jobs persist per-table results.

## 11. Documented vs built — honest gaps

| Gap | Evidence | Status |
|---|---|---|
| `JWT_SECRET` falls back to a hardcoded dev string instead of refusing to start | `backend/src/lib/jwt.ts:3` | Open task: "Lock down the JWT secret" |
| Role checks are per-handler convention, not middleware — a new admin handler that forgets the check is silently public | e.g. `routes/admin.ts:21` vs no `requireRole` in `middleware/` | Documented here; candidate refactor |
| Products/admin pages depend on FoxPro `sync_*` tables that are empty on a fresh database | `lib/syncCheck.ts` guards some but not all paths | Open task: "Prevent products page from breaking" |
| Seed resets the admin password on every run | `backend/src/seed.ts` upserts with a fixed password | Open task |
| `backend/public` is a committed build — the default domain serves stale UI until it is rebuilt | `index.ts:155` · `.replit` port map 80→3001 | Known operational gotcha; rebuild on frontend change |
| E2E suite exists but Playwright was removed from `frontend/package.json` (CVE-blocked transitive dep) | `frontend/e2e-test.ts` | Open task: one-command E2E |

## 12. Where to make a change

| You want to… | Touch |
|---|---|
| Add an API endpoint | `backend/src/routes/<module>.ts` + schema in `lib/validators.ts`; mount in `index.ts` if it's a new module |
| Add a table/field | `backend/prisma/schema.prisma` → migrate dev DB → Publish for prod. **Never `prisma db push`** (drops `sync_*`) |
| Add a scheduled automation | New agent in `backend/src/agents/`, register in `agents/index.ts` |
| Add a business process | Template in `backend/src/workflows/templates.ts`; fire via `triggerWorkflows(<TRIGGER>)` |
| Add an external provider | Adapter in `backend/src/integrations/`, seed its `IntegrationConfig` |
| Add an ambassador page | `frontend/src/pages/` + route in the SPA router; admin pages under `pages/admin/` |
| Change dropdown/enum options | Prisma enum + `lib/validators.ts` + the frontend `{value,label}` lists — keep all three aligned (see §11's registration bug history) |
| Ship frontend changes to the default domain | `cd frontend && npm run build && cp -r dist/. ../backend/public/` (or republish) |
