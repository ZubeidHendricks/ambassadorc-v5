---
name: Official customer documents
description: User's required source for welcome packs and premium-increase letters
---

Use the documents Nicole supplied for premium increases and welcome packs.

**Why:** The user explicitly requested these documents rather than replacement wording.

**How to apply:** Use Nicole's original files exactly as the base. Never rebuild her letters, append pages, or change dates/amounts without approved campaign values. Mail-merge DOCX then convert it to PDF.

Every PDF delivered to a client must be personalised at send time from the live client and policy record. No generic, blank or unresolved-placeholder PDFs may be sent. This applies to Document Delivery and premium-increase campaigns.

**Why:** The user explicitly required current client details on every outgoing PDF, with missing or invalid required fields blocking delivery.

**How to apply:** Fill existing client placeholders or fixed-position client overlays only. Keep branding, fonts, wording, layout and page count unchanged. Do not add a policy-details table; template versions and audit data belong in archive records, not letters. Sample watermarks are allowed only on fictional samples. Archive the exact protected sent bytes, provide previews, and block missing fields.

**Why:** The user corrected the rebuilt increase sample and appended details page, and explicitly rejected changing its dates or substituting HTML for the original Word layout.

The user approved the original-based one-page layouts for the LifeSaver24 welcome, PSA Legal welcome, and historical Legal increase samples, including horizontal fitting of the LifeSaver24 ID within its existing field using the original font and point size.

**Why:** The user explicitly selected “Approve sample layouts” after reviewing the original-based comparisons and the field-fitting explanation.

**How to apply:** Retain these layouts as the approved reference. This approval covers layouts only, not client sends, publication, or new premium amounts and dates.

**Conversion caution:** Freeze cached Word DATE results before conversion; automatic field updates otherwise re-date the original. Use original font data with Unicode-safe text writing for PDF overlays rather than reusing source CID resource encodings.

**Why:** Original DOCX conversion advanced its date, and direct reuse of PDF CID fonts corrupted inserted glyphs even though the font looked correct.

The user confirmed Nicole has not yet supplied the standard (non-PSA) LifeSaver Legal welcome letter. Keep that template pending; do not substitute the PSA letter. LifeSaver24's existing mail-merge fields must map to client records while retaining its original PDF layout.

**Why:** The user explicitly distinguished the supplied PSA Legal and LifeSaver24 letters from the pending standard Legal letter.

Nicole's only supplied increase letter is dated 31 October 2025: LifeSaver Legal R149 to R159 effective 1 December 2025. PSA's Additional Info Letter 2026 separately states R159 per family. No supplied email establishes 2026/2027 increase amounts.

**Why:** The campaign requirements explicitly distinguish historical evidence from new campaign instructions.

**How to apply:** Preserve that increase as non-executable history. Synthetic previews are not approved rates or dates; never apply the historical increase retroactively.

Deliver client PDFs with an independently communicated password, not an ID-derived password or a password in the same message. Preserve source/product compatibility; do not silently rewrite fixed benefit terms to accommodate another plan.

**Why:** Outgoing documents contain full personal details and the source schedules contain plan-specific insurance terms. A merged identity alone does not make a mismatched insurance document safe to send.

Email delivery must use the official Resend Node SDK with explicit application Secrets, not a fallback through a personal mailbox or the workspace connector. Preserve WhatsApp as a separately selected channel.

**Why:** The user specifically chose Resend and required missing configuration to block sending.

Internal delivery tests must use flagged test records excluded from reports, exports, Netcash/Q-Link and premium campaigns. Use fake identity, contact and collection values except the explicitly approved internal names and email addresses; never contact fake phone numbers.

**Why:** The user authorised a narrowly scoped internal welcome-pack test, not sends to real clients or provider submissions.

**How to apply:** Premium campaigns must use the same live-record merge, validation, encryption and exact-copy archive path as single delivery. Source-pending products remain blocked.
