"""Offline renderer. JSON on stdin, PDF on stdout. Never log client data."""
import sys
import json
import re
import html
import secrets
import zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
import pymupdf as fitz
import tempfile
from original_letter_merge import merge_docx, convert_docx, original_pdf_replace, apply_original_overlays

ROOT = Path(__file__).resolve().parent.parent / "templates" / "client-documents"


def replace_text(page, old, new, width=None):
    rects = page.search_for(old)
    if not rects:
        raise ValueError("Source template text changed; review template mapping.")
    for rect in rects:
        page.add_redact_annot(rect, fill=(1, 1, 1))
    page.apply_redactions(images=0, graphics=0)
    for rect in rects:
        if not new:
            continue
        # Fit within the existing field rather than overwriting adjacent text.
        box = fitz.Rect(rect.x0, rect.y0, rect.x0 + (width or rect.width), rect.y1 + 1)
        size = min(9, box.height * .7)
        while fitz.get_text_length(new, fontname="helv", fontsize=size) > box.width and size > 6:
            size -= .25
        if fitz.get_text_length(new, fontname="helv", fontsize=size) > box.width:
            raise ValueError("A merged field is too long for the original layout.")
        page.insert_text((box.x0, box.y1 - 3), new, fontname="helv", fontsize=size)


def html_page(doc, content, title):
    page = doc.new_page(width=595, height=842)
    page.insert_text((36, 40), "LifeSaver | Vital Legal Services", fontsize=15, color=(.1, .35, .43))
    page.insert_text((36, 65), title, fontsize=12)
    spare, scale = page.insert_htmlbox(fitz.Rect(36, 85, 559, 785), content,
        css="body{font-family:sans-serif;font-size:10pt;color:#182b35}p{margin:0 0 8pt}td{padding:6pt;border-bottom:1px solid #ddd}table{width:100%}",
        scale_low=.8)
    if spare < 0:
        raise ValueError("Document content exceeds the permitted page layout.")
    return page


def render(data):
    fields = data["fields"]
    kind = data["templateId"]
    fullname = fields["fullName"]
    mapping = {
        "Title": fields["title"], "Initial": fields["initials"], "Intial": fields["initials"],
        "Surname": fields["surname"], "ID_Number": fields["idNumber"],
        "Postal_Address": fields["address1"], "Postal_Address1": fields.get("address2", ""),
        "Postal_Address2": fields.get("address3", ""), "Postal_Address3": "",
        "Postal_Code": fields["postalCode"],
    }
    if kind == "welcome-psa":
        with tempfile.TemporaryDirectory(prefix="letter-merge-") as temp:
            merged = Path(temp) / "merged.docx"
            merge_docx(ROOT / "welcome-psa.docx", merged, mapping)
            doc = fitz.open(stream=convert_docx(merged, ROOT / "welcome-24.pdf"), filetype="pdf")
        if len(doc) != 1:
            raise ValueError("Merged Word letter changed the original page count")
    else:
        filename = {"welcome-24": "welcome-24.pdf", "schedule-24": "schedule.pdf",
                    "wording-24": "wording-24.pdf", "vas-24": "vas-24.pdf",
                    "disclosure-psa": "disclosure.pdf", "increase-legal": "increase.pdf"}[kind]
        doc = fitz.open(ROOT / filename)
        page = doc[0]
        if kind in ("wording-24", "vas-24"):
            # Add identity only in the existing first-page gap; never replace terms,
            # remove artwork, append pages, or reflow the original.
            label = fullname + " | Policy " + fields["policyNumber"]
            x, y, width = (29, 241, 537) if kind == "wording-24" else (242, 650, 310)
            font = fitz.Font("helv")
            if font.text_length(label, fontsize=9) > width:
                raise ValueError("Client label does not fit original document")
            page.insert_text((x, y), label, fontname="helv", fontsize=9,
                             color=(1, 1, 1) if kind == "wording-24" else (0.08, .25, .3))
        elif kind == "welcome-24":
            # Whole-line mapping preserves line origins without overlapping names.
            # The bare name also occurs in the salutation; merge all those
            # occurrences once without adding a second salutation overlay.
            page._client_merges = []
            original_pdf_replace(page, "«Title». «Initial» «Surname»",
                                 fields["title"] + ". " + fields["initials"] + " " + fields["surname"], 530)
            for name, value in mapping.items():
                if name in ["Title", "Initial", "Intial", "Surname"]:
                    continue
                original_pdf_replace(page, "«" + name + "»", value,
                             None if name == "ID_Number" else 400)
            apply_original_overlays(page)
        elif kind == "schedule-24":
            original_pdf_replace(page, "Dear LifeSaver24 Member", "Dear " + fullname, 500)
            original_pdf_replace(page, "Date", fields["letterDate"], 160)
            apply_original_overlays(page)
        elif kind == "disclosure-psa":
            values = {"Text1": fullname, "Text3": fields["idNumber"], "Text4": fields["letterDate"]}
            seen = set()
            for widget in page.widgets():
                if widget.field_name in values:
                    widget.field_value = values[widget.field_name]
                    widget.update()
                    seen.add(widget.field_name)
            if seen != set(values):
                raise ValueError("Disclosure form fields changed.")
            doc.bake()
        elif kind == "increase-legal":
            if not data.get("sample"):
                raise ValueError("Historical increase is preview-only; new increases require an approved campaign")
            original_pdf_replace(page, "Dear LifeSaver Legal Member", "Dear " + fullname, 330)
            apply_original_overlays(page)
    if data.get("sample"):
        for p in doc:
            p.insert_text((36, p.rect.height - 85), "FICTIONAL TEST CLIENT — SAMPLE ONLY — NOT FOR DELIVERY", fontsize=8, color=(.7, 0, 0))
    text = "".join(p.get_text() for p in doc)
    if re.search(r"«|»|\{\{|\}\}", text):
        raise ValueError("Unresolved placeholders remain in the document.")
    kwargs = {"garbage": 4, "deflate": True}
    if data.get("password"):
        kwargs.update(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw=data["password"],
                      owner_pw=secrets.token_urlsafe(24), permissions=fitz.PDF_PERM_PRINT)
    return doc.tobytes(**kwargs)


try:
    payload = json.load(sys.stdin)
    if payload.get("merge"):
        import base64
        combined = fitz.open()
        for item in payload["merge"]:
            part = fitz.open(stream=base64.b64decode(item), filetype="pdf")
            combined.insert_pdf(part)
        sys.stdout.buffer.write(combined.tobytes(garbage=4, deflate=True))
    else:
        sys.stdout.buffer.write(render(payload))
except Exception:
    # Do not echo Python exceptions, input values or document contents.
    sys.stderr.write("Document rendering failed: check the template mapping and field lengths.")
    sys.exit(1)
