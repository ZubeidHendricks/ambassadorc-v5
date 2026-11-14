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
        # Regenerate DOCX wording as HTML; the PDF original for LifeSaver24 is never regenerated.
        z = zipfile.ZipFile(ROOT / "welcome-psa.docx")
        root = ET.fromstring(z.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        paragraphs = ["".join(t.text or "" for t in p.findall(".//w:t", ns))
                      for p in root.findall(".//w:body/w:p", ns)]
        content = []
        for paragraph in paragraphs:
            if not paragraph.strip() or paragraph.strip() == "WELCOME LETTER":
                continue
            paragraph = paragraph.replace("13 August 2026", fields["letterDate"])
            paragraph = re.sub(r"«([^»]+)»", lambda m: mapping[m[1]], paragraph)
            content.append("<p>" + html.escape(paragraph) + "</p>")
        doc = fitz.open()
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=z.read("word/media/image4.png"))
        body = "<h3 style='text-align:center'>WELCOME LETTER</h3>" + "".join(content)
        spare, scale = page.insert_htmlbox(fitz.Rect(28, 108, 567, 765), body,
            css="body{font-family:sans-serif;font-size:9pt}p{margin:0 0 6pt}h3{font-size:10pt;margin:0 0 10pt}",
            scale_low=.85)
        if spare < 0:
            raise ValueError("PSA letter exceeds its source layout.")
    else:
        filename = {"welcome-24": "welcome-24.pdf", "schedule-24": "schedule.pdf",
                    "disclosure-psa": "disclosure.pdf", "increase-legal": "increase.pdf"}[kind]
        doc = fitz.open(ROOT / filename)
        page = doc[0]
        if kind == "welcome-24":
            # Whole-line mapping preserves line origins without overlapping names.
            replace_text(page, "Dear «Title». «Initial» «Surname»", "Dear " + fullname, 530)
            replace_text(page, "«Title». «Initial» «Surname»", fullname, 530)
            for name, value in mapping.items():
                if name in ["Title", "Initial", "Intial", "Surname"]:
                    continue
                replace_text(page, "«" + name + "»", value,
                             None if name == "ID_Number" else 400)
            replace_text(page, "12 November 2026", fields["letterDate"], 100)
        elif kind == "schedule-24":
            replace_text(page, "Dear LifeSaver24 Member", "Dear " + fullname, 500)
            replace_text(page, "Date", fields["letterDate"], 160)
        elif kind == "disclosure-psa":
            values = {"Text1": fullname, "Text3": fields["idNumber"], "Text4": fields["letterDate"]}
            seen = set()
            for widget in page.widgets():
                if widget.field_name in values:
                    widget.field_value = values[widget.field_name]
                    widget.field_fontsize = 9
                    widget.update()
                    seen.add(widget.field_name)
            if seen != set(values):
                raise ValueError("Disclosure form fields changed.")
            doc.bake()
        elif kind == "increase-legal":
            replace_text(page, "Dear LifeSaver Legal Member", "Dear " + fullname, 330)
            replace_text(page, "31 October 2025", fields["letterDate"], 105)
            replace_text(page,
                "THEREFORE, your LifeSaver Legal Premium will increase from R149pm, to R159pm as from 01 DECEMBER 2025.",
                "THEREFORE, your LifeSaver Legal Premium will increase from " + fields["oldPremium"] +
                "pm, to " + fields["newPremium"] + "pm as from " + fields["effectiveDate"] + ".", 530)
    # All documents carry a complete client-specific schedule without moving the source's body.
    pairs = [
        ("Letter date", fields["letterDate"]), ("Client", fullname),
        ("First name", fields["firstName"]), ("ID number", fields["idNumber"]),
        ("Policy number", fields["policyNumber"]), ("Product / plan", fields["product"]),
        ("Monthly premium", fields["premium"]), ("Commencement date", fields["startDate"]),
        ("Collection", fields["collection"]), ("Postal address", fields["postalAddress"]),
        ("Cellphone", fields["cellphone"]),
    ]
    if fields.get("email"):
        pairs.append(("Email", fields["email"]))
    if kind == "increase-legal":
        pairs += [("Old premium", fields["oldPremium"]), ("New premium", fields["newPremium"]),
                  ("Effective date", fields["effectiveDate"])]
    rows = "".join("<tr><td><b>" + html.escape(k) + "</b></td><td>" + html.escape(v) + "</td></tr>"
                   for k, v in pairs)
    html_page(doc, "<table>" + rows + "</table><p>Template version: " +
              html.escape(data["version"]) + "</p>", "Personalised policy details")
    if data.get("sample"):
        for p in doc:
            p.insert_text((36, 825), "FICTIONAL TEST CLIENT — SAMPLE ONLY — NOT FOR DELIVERY", fontsize=8, color=(.7, 0, 0))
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
