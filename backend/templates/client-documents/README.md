# Client document source register

These are Nicole's supplied source documents, not generic replacements.

| Source | Mapping | Scope |
| --- | --- | --- |
| welcome-24.pdf | Positioned text replacement of the original mail-merge fields; original page retained | LifeSaver24 |
| welcome-psa.docx | Original wording regenerated as HTML, with its embedded first-page letterhead | LifeSaver Legal PSA |
| schedule.pdf | Date and salutation overlay plus personalised policy details | LifeSaver24 Basic R259 / Plus R349 only |
| disclosure.pdf | Fill and flatten Text1, Text3, Text4 form fields plus policy details | Supplied LifeSaver Legal PSA R159 document only |
| increase.pdf | Personalised salutation, letter date, old/new premium and effective date overlays | LifeSaver Legal; approved policy change required |

The standard/non-PSA Legal welcome source is pending from Nicole. It is not
substituted with the PSA document. Other source/product combinations fail closed.
The benefits/disclosure sources contain fixed plan terms; different premiums or
plans require a reviewed updated source, not silent rewriting of insurance terms.

Every rendered PDF includes a personalised policy-details page. Optional postal
lines are removed; required fields, layout overflow and unresolved merge fields
block rendering. Preview bytes are unencrypted and restricted to back-office
users. Delivered bytes are AES-256 password-protected; a separately shared
12–40-character password is mandatory and is never stored or logged.

Source alterations require reviewing field positions, incrementing
TEMPLATE_VERSION and rerunning the document tests. Do not accept dates or
premiums baked into historical letters as current campaign instructions.

## Campaign integration contract

Campaign sends must call `deliverDocument` per policy with an approved
premium-change ID, explicit confirmation, a separately communicated PDF
password and stable idempotency key. Never cache PDFs at campaign creation.
Use `previewDocument` for a single sample; the authenticated bulk-preview route
validates up to ten requests and returns a combined staff-only PDF.

Provider acceptance is not proof of client delivery. PREPARING/SENDING/UNKNOWN
attempts and failed archived attempts remain blocked until operator review.
Replaying the same idempotency key returns the existing outcome without sending.
Archives store exact encrypted bytes before transport, SHA-256, template version,
policy association, attempt/acceptance times and provider ID. They are never
exposed through static/public directories.

Approval of a premium change still changes its recorded premium, but no longer
silently sends the legacy generic notice. Staff must send the personalised notice
through Document Delivery; campaign automation must use the same protected path.
