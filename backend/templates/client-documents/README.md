# Client document source register

These are Nicole's supplied source documents, not generic replacements.

| Source | Mapping | Scope |
| --- | --- | --- |
| welcome-24.pdf | Positioned text replacement of the original mail-merge fields; original page retained | LifeSaver24 |
| welcome-psa.docx | Merge original Word fields, retain cached date, convert with LibreOffice and original embedded Calibri fonts | LifeSaver Legal PSA |
| schedule.pdf | Date placeholder and salutation overlay only | LifeSaver24 Basic R259 / Plus R349 only |
| disclosure.pdf | Fill and flatten Text1, Text3, Text4 form fields only | Supplied LifeSaver Legal PSA R159 document only |
| increase.pdf | Salutation overlay only; dates, wording and premiums untouched | Historical sample only; live sends blocked pending approved campaign integration |

The standard/non-PSA Legal welcome source is pending from Nicole. It is not
substituted with the PSA document. Other source/product combinations fail closed.
The benefits/disclosure sources contain fixed plan terms; different premiums or
plans require a reviewed updated source, not silent rewriting of insurance terms.

Nothing is appended to any letter. Audit metadata belongs only in the archive.
Original dates and amounts are not rewritten. Optional postal placeholders
are cleared without collapsing their lines; required fields, layout overflow and unresolved merge fields
block rendering. Preview bytes are unencrypted and restricted to back-office
users. Delivered bytes are AES-256 password-protected; a separately shared
12–40-character password is mandatory and is never stored or logged.

Source alterations require reviewing field positions, incrementing
TEMPLATE_VERSION and rerunning the document tests. Do not accept dates or
premiums baked into historical letters as current campaign instructions.

## Campaign integration contract

Campaign delivery is not yet enabled. A premium-change approval alone must not
repurpose the historical 2025 increase letter. Future approved campaign integration
must supply reviewed values and preserve the original document, with explicit
delivery confirmation, a separately communicated password and a stable key.
Never cache PDFs at campaign creation.
Use `previewDocument` for a single sample; the authenticated bulk-preview route
validates up to ten requests and returns a combined staff-only PDF.

Provider acceptance is not proof of client delivery. PREPARING/SENDING/UNKNOWN
attempts and failed archived attempts remain blocked until operator review.
Replaying the same idempotency key returns the existing outcome without sending.
Archives store exact encrypted bytes before transport, SHA-256, template version,
policy association, attempt/acceptance times and provider ID. They are never
exposed through static/public directories.

Approval of a premium change still changes its recorded premium, but does not
send the legacy generic notice. Historical increase notices remain send-blocked.

The original Word package contains a DATE field. Conversion must freeze its
cached 13 August 2026 result rather than allowing LibreOffice to update it.
Use TextWriter with fonts extracted from the original PDF for overlays: reusing
its CID font resource directly can corrupt new glyph mappings.
The LifeSaver24 ID placeholder is narrower than 13 digits; only the inserted ID
is horizontally fitted (at least 85%) using the same original font and point size.
