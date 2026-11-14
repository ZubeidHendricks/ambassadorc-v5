# Resend document delivery

## Configuration

Store these in Replit Secrets, never in source code:

- `RESEND_API_KEY`: Resend API key. Domain lookup requires full-access permission.
- `RESEND_FROM_EMAIL`: approved sender, optionally with a display name.
- `RESEND_REPLY_TO`: optional reply address.
- `RESEND_WEBHOOK_SECRET`: signing secret for this application's Resend webhook.

Connecting the workspace Resend integration does not replace these explicitly
required application settings. Missing API key or sender means **not configured**.
An invalid, unregistered, unverified, or unreadable sender domain blocks sending.
No sender values, keys, PDF passwords, or webhook payloads are logged.

## DNS and delivery events

Register the actual sending domain in Resend. Publish its generated DKIM TXT,
SPF TXT, and return-path MX records in the authoritative DNS zone. Copy exact
names, values, priorities and TTLs from Resend or the application's
**Integrations → Resend email delivery** panel. Do not invent a DKIM value or
replace an existing root-domain SPF record with a second SPF record. Resend's
return-path records usually belong on a sending subdomain, not the root MX
used by the team's normal mailbox.

The panel shows verification status and records when the API key permits
domain reads. “Unavailable” does not mean verified. Confirm verification
before sending; DNS propagation alone is not confirmation.

Configure a Resend webhook on the deployed application's origin with path
`/api/webhooks/resend`, subscribed to:

- `email.delivered`
- `email.bounced`
- `email.complained`

Save that webhook's signing secret as `RESEND_WEBHOOK_SECRET`. The endpoint
verifies the signature and timestamp against the raw request body. Replayed
events are deduplicated. A complaint/bounce cannot be downgraded by a late
delivery event. Events arriving before the send response are reconciled once
the message ID is recorded.

## Using Document Delivery

Select a policy and original template (or **Full LifeSaver24 welcome pack**),
preview, choose Email or WhatsApp, enter the PDF password and confirm separate
password sharing. Recipient details come from the live record, never an
editable send-time address override. The full pack is email-only; existing
single-document WhatsApp delivery remains available for non-test records.

PDF passwords use 12–40 printable ASCII characters, without spaces. They
are not derived from ID numbers and must be shared separately, never in
the same email. Each attachment is AES-256 protected and archived byte-for-byte
before the send. The archive displays submission status separately from
delivery status, including Resend's message ID on each attachment.

The four originals are the LifeSaver24 welcome, policy wording, combined
schedule/record of advice/statutory notice, and Vitallegal VAS. The latter two
newly added source files came from Nicole's 12 November email. Client-only
labels occupy first-page gaps in the policy wording and VAS; terms, artwork,
dates and page counts are retained. No page is appended.

## Duplicate safety

Database uniqueness permanently claims each policy/template/version/channel
and each welcome-pack request. A Resend idempotency key also accompanies the
single email containing all four attachments. Repeating the request reads its
recorded result, without calling Resend again. An unknown outcome is never
automatically resent, including after Resend's own deduplication window expires.

## Internal test restrictions

The separately authorised internal run is an admin-only action with a fixed
four-recipient allowlist. It accepts no recipient overrides or CC/BCC.
It requires configured email, verified domain, signed-webhook configuration,
and confirmation of separate PDF-password sharing before creating records.
It validates and renders all four packs before sending the first message.
Any failed or uncertain result stops the remaining sends.

Internal records use `is_test`, clearly fictional identity/address/payroll
values, a pending policy, and an unapproved sale. They are excluded from
ordinary ORM queries, nested counts, provider/export eligibility and premium
campaign eligibility. Only Document Delivery opts into test records.
WhatsApp is blocked for test clients to prevent contacting fake phone numbers.
The fixed request IDs prevent repeating the authorised run.

## Verification and release

`npm run test:email-delivery` in `backend` exercises mocked Resend calls,
configuration/domain gates, attachments, signatures, exact archive bytes,
idempotent retries, webhook replay/order and test-record isolation.
`npm run test:personalised-documents` checks original merges, missing fields,
page counts, encryption and mock bulk sends. Database fixtures roll back.

Development schema was updated additively. Publish must apply the matching
Prisma schema to production before using the feature there; do not run
`prisma db push` against this project's database.
