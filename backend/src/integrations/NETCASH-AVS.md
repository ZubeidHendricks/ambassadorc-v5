# Netcash ownership verification

AVS is an explicit admin-only consumer SA-ID enquiry, separate from legacy CDV and collection paths. No existing legacy-provider or collection lock has been lifted.

## Before a live enquiry

1. Confirm Risk Reports and real-time AVS enablement with Netcash for the merchant.
2. Store the Risk Reports key as `NETCASH_RISK_REPORTS_SERVICE_KEY` in Replit Secrets, never integration JSON or the enquiry form. The Account and Debit Order keys cannot substitute for it.
3. Confirm the account's bank supports real-time AVS. The UI conservatively excludes banks marked NO for semi-real-time in Netcash's list. Standard Bank 11-digit accounts require 051001.
4. Confirm the contracted per-enquiry charge including VAT, including charges when results are unavailable. The app does not invent prices or claim to retrieve the merchant's tariff.
5. Obtain customer consent. Enter details, tariff confirmation reference and charge, check every authorisation, then explicitly submit one enquiry.

Preflight only reads local readiness; it never contacts Netcash. Enabled services and charges are operator attestations based on the merchant portal/provider confirmation, not inferred from credential presence. Legacy integration ACTIVE/INACTIVE is not AVS commissioning: the dedicated per-enquiry authorisation gates this separately scoped service.

## Results and safety

The live WSDL defines SOAP 1.1 `INIWS_NIF/AVSRealtimeQuery`, ordered fields, `IdNumber` spelling, and `Current`, `Savings`, `Transmission` enum strings. Reference: https://ws.netcash.co.za/NIWS/niws_nif.svc?singleWsdl and https://api.netcash.co.za/value-added-services/avs-real-time/.

`000` means enquiry success, not ownership approval. Account existence, active status, identity and surname match are independent. Only all four explicitly Valid yields ownership verified. Missing, NotApplicable, unknown or offline responses are unavailable. Non-000 responses never establish ownership. No automatic polling, retries, collections, policy activation or payment writes.

An atomic persistent 11-minute merchant cooldown is reserved before the call and retained on every outcome (including success), preventing double charges and credential retry storms. Timeouts may still have incurred a charge; check Netcash before retrying. Audit records contain authorisation, confirmed charge, a hash of the confirmation reference, and normalized outcomes, not raw SOAP or customer banking/identity details.

Tests: `cd backend && npx tsx --test tests/netcash-avs.test.ts`. Tests use in-memory persistence and injected HTTP responses, not live keys or customer accounts.
