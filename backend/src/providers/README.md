# Provider integration infrastructure

## Safety and current scope

The Integrations page has a separate provider console. All persisted submissions
are dry-run/mock-only. Mock capture, QA, policy setup and validation are isolated
domain fixtures; they do not create actual operational sales, policies or payments.
Optional existing sale/policy IDs link audits for investigation; they never authorize
collections or update those records.

The global switch accepts exactly `PROVIDER_LIVE_SUBMISSIONS_ENABLED=true`.
A specific immutable batch must additionally have an active admin's approval.
A separate commissioning lock still blocks all real mutations, even when both
conditions hold. Do not remove it until the owner supplies an approved client and
explicit go-ahead. Legacy Q-Link, Netcash and SagePay entry points are blocked,
not silently routed to mock responses. No Netcash authorise/release operation exists.

Missing secrets fail explicitly in real service-client methods. Mock/dry-run mode
does not need credentials. Required names:

- JWT_SECRET
- NETCASH_ACCOUNT_SERVICE_KEY
- NETCASH_DEBIT_ORDER_KEY
- QLINK_XML_USER
- QLINK_XML_PASSWORD
- NETCASH_SOFTWARE_VENDOR_KEY (optional; Netcash's documented public default is used otherwise)
- PROVIDER_LIVE_SUBMISSIONS_ENABLED (absent/false by default)

Runtime environment variables cannot identify whether a value came from a Secret
or a plain variable. Operators must save these names in Replit Secrets and remove
plain-variable copies. This code does not read credentials from IntegrationConfig.

Production startup refuses a missing JWT secret. The owner's temporary
development-only fallback remains until credentials are supplied; configured
secrets always take precedence. Do not treat this as completed secret migration.
Removing the compatibility fallback after provisioning is still required.

## Data and retries

The additive SQL migration introduces provider_submissions and provider_events.
Apply only to development; no `prisma db push`, production SQL runner, or startup
DDL. The post-merge development hook applies the specific additive migration.

A provider/reference/salary-month unique constraint prevents new keys from
duplicating the same billing instruction. Changed inputs conflict. Atomic state
claim commits before sending/simulating; concurrent requests cannot double-send.
Timeouts stay `unknown`; retries read the persisted result and log `retry_lookup`
without sending. Unknown outcomes need authoritative reconciliation, not resending.
Audit records are redacted before persistence. Mock reconciliation matches exact
reference and cents, validates transitions, and deduplicates events.

## Protocol sources and limitations

- Q-Link: supplied BUS-PAY-0009 XML Message Server Manual v7.8, pp. 9–18.
  Uses INST=0290, PAY=1, PERSAL DEDUCT_TYPE=3396. KEY is correlation only.
  TRX 6 reply is root-level SRC_IP/MSG. Allowed source IPs: 54.195.3.54 and
  54.217.142.99. No communication call has been executed.
- Netcash standard debit orders:
  https://api.netcash.co.za/inbound-payments/debit-orders/
  H/K/T/F tab-delimited file, integer cents, upload token and report parsing.
- Bank-format validation:
  https://api.netcash.co.za/standard-integration/bank-account-validation/
  A successful format result never proves ownership, account existence or activity.
- Full Daily Statement:
  https://api.netcash.co.za/standard-integration/netcash-statement/
  Statement parser preserves unknown ledger types as unmapped rather than paid.

Netcash NIWS client methods are implemented but unverified against live services.
The statement parser is not yet connected to automatic real payment posting.
Q-Link employee enquiry and QADD builders are available; actual enquiry and mutation
dispatch remain blocked. Maintenance examples conflict with the manual's TRX list;
amend/stop transport is intentionally not invented. Obtain the applicable payroll
layout, error-code list and maintenance clarification before commissioning.

The SFTP fixed-width parser requires an explicitly supplied provider-approved layout
(field offsets, lengths, status mapping). No real layout or SFTP connection is
configured. The console CSV is a **canonical mock fixture format**, not Q-Link's
production file format. Never feed it into live payroll.

## Tests

From backend:

    npm run test:providers
    npm run test:providers:db
    npm run build

The DB tests create uniquely named isolated provider records and delete only those
records. They test concurrent claims, timeout across service reconstruction,
idempotency conflicts, kill switch, reconciliation dedupe and both provider
accepted/rejected mock journeys. Unit examples are adapted from the cited manual/
official docs; old dates are frozen or replaced with valid test months, and member
values are synthetic. The SFTP fixture is intentionally synthetic because the
provider's actual collection-file specification has not been provided.
