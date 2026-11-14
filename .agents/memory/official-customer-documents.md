---
name: Official customer documents
description: User's required source for welcome packs and premium-increase letters
---

Use the documents Nicole supplied for premium increases and welcome packs.

**Why:** The user explicitly requested these documents rather than replacement wording.

**How to apply:** Preserve the supplied wording and product-specific documents. Confirm current amounts and effective dates before activating historical premium-increase notices for a new campaign.

Every PDF delivered to a client must be personalised at send time from the live client and policy record. No generic, blank or unresolved-placeholder PDFs may be sent. This applies to Document Delivery and premium-increase campaigns.

**Why:** The user explicitly required current client details on every outgoing PDF, with missing or invalid required fields blocking delivery.

**How to apply:** Template Nicole's product-specific welcome letters, benefits/advice/statutory documents, disclosure notice and increase letter. Preserve original layouts with form fields or positioned overlays where required; otherwise match the original with HTML. Include title, names, ID, policy, plan, premium, commencement, applicable debit date or PERSAL, address, cellphone and letter date; increases also need old/new premium and effective date. Archive the exact sent bytes against the policy with timestamp and template version. Provide individual and bulk-sample previews. Mask IDs in logs and protect PDFs or use secure links where the channel requires it. Cover every template's merge, missing-field blocking, archive/send byte equality and mock bulk delivery in tests; use fictional clients for samples.

The user confirmed Nicole has not yet supplied the standard (non-PSA) LifeSaver Legal welcome letter. Keep that template pending; do not substitute the PSA letter. LifeSaver24's existing mail-merge fields must map to client records while retaining its original PDF layout.

**Why:** The user explicitly distinguished the supplied PSA Legal and LifeSaver24 letters from the pending standard Legal letter.

Deliver client PDFs with an independently communicated password, not an ID-derived password or a password in the same message. Preserve source/product compatibility; do not silently rewrite fixed benefit terms to accommodate another plan.

**Why:** Outgoing documents contain full personal details and the source schedules contain plan-specific insurance terms. A merged identity alone does not make a mismatched insurance document safe to send.

**How to apply:** Premium campaigns must use the same live-record merge, validation, encryption and exact-copy archive path as single delivery. Source-pending products remain blocked. The installed PyMuPDF runtime enforces a 40-character PDF password maximum, including generated owner passwords.
