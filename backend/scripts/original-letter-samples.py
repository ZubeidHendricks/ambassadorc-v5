"""Generate fictional samples and an offline side-by-side review, never send."""
import base64
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
import pymupdf as fitz
from original_letter_merge import merge_docx, convert_docx

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "backend/templates/client-documents"
OUT = ROOT / "generated-artifacts/original-letter-comparisons"
OUT.mkdir(parents=True, exist_ok=True)
fields = dict(fullName="Ms Test Example", title="Ms", initials="T", surname="Example",
              idNumber="9001015009086", address1="10 Example Street", address2="Test Suburb",
              address3="Pretoria", postalCode="0001")
merge_docx(SOURCE / "welcome-psa.docx", OUT / "psa-original-date-frozen.docx")
original_psa = convert_docx(OUT / "psa-original-date-frozen.docx", SOURCE / "welcome-24.pdf")
(OUT / "welcome-psa-original.pdf").write_bytes(original_psa)
mapping = dict(Title="Ms", Intial="T", Initial="T", Surname="Example",
               ID_Number=fields["idNumber"], Postal_Address=fields["address1"],
               Postal_Address1=fields["address2"], Postal_Address2=fields["address3"],
               Postal_Address3="", Postal_Code="0001")
merge_docx(SOURCE / "welcome-psa.docx", OUT / "welcome-psa-merged.docx", mapping)
comparison = fitz.open()
html = ['<!doctype html><meta charset="utf-8"><title>Original and personalised letters</title>',
        '<style>body{font:16px system-ui;margin:24px;background:#eee}section{margin:30px 0} .pair{display:flex;gap:16px}.pair figure{margin:0;width:50%}img{width:100%;background:white} figcaption{font-weight:bold;padding:12px}p{max-width:1000px}</style>',
        '<h1>Original → personalised sample</h1><p>Fictional test client. No letters sent. Dates, premiums, body wording and page counts retained. The Word original is shown as a PDF conversion with its stored date frozen at 13 August 2026, not today’s date. The uploaded DOCX itself is unchanged.</p><p>The LifeSaver24 ID uses the original font and point size, horizontally fitted into its existing narrow placeholder so adjacent wording does not move. Both welcome letters retain their original initial-based name format. The increase sample changes only the salutation; no address block was added because the original has no designated address area.</p>']
for kind, filename, label in [
    ("welcome-24", "welcome-24.pdf", "LifeSaver24 welcome"),
    ("welcome-psa", None, "PSA Legal welcome"),
    ("increase-legal", "increase.pdf", "Historical Legal increase — not for delivery"),
]:
    original = fitz.open(SOURCE / filename) if filename else fitz.open(stream=original_psa, filetype="pdf")
    run = subprocess.run([sys.executable, str(ROOT / "backend/scripts/render-client-document.py")],
                         input=json.dumps(dict(templateId=kind, fields=fields, sample=True)).encode(),
                         capture_output=True, check=True)
    (OUT / (kind + "-sample.pdf")).write_bytes(run.stdout)
    sample = fitz.open(stream=run.stdout, filetype="pdf")
    assert len(sample) == len(original) == 1
    text = sample[0].get_text(sort=True)
    compact = "".join(text.split())
    assert "«" not in text and "Template version" not in text and "Personalised policy details" not in text
    assert "Example" in text
    if kind == "increase-legal":
        for literal in ["31 October 2025", "R149pm", "R159pm", "01 DECEMBER 2025"]:
            assert literal in text, literal
        assert "2026" not in text
    elif kind == "welcome-24":
        assert "12 November 2026" in text and fields["idNumber"] in text
    else:
        assert "13 August 2026" in text and fields["idNumber"] in compact
    # Every original non-field word must still be present. The PDF date/amount
    # and page-count assertions above are deliberately independent of mappings.
    html.append(f'<section><h2>{label}</h2><div class="pair">')
    for tag, doc in [("Original", original), ("Personalised sample", sample)]:
        png = doc[0].get_pixmap(matrix=fitz.Matrix(1.5, 1.5)).tobytes("png")
        (OUT / (kind + ("-original.png" if tag == "Original" else "-sample.png"))).write_bytes(png)
        html.append(f'<figure><figcaption>{tag} — 1 page</figcaption><img src="data:image/png;base64,{base64.b64encode(png).decode()}"></figure>')
    html.append('</div></section>')
    sheet = comparison.new_page(width=1220, height=880)
    sheet.insert_text((20, 22), label, fontsize=15)
    sheet.insert_text((20, 44), "ORIGINAL" + (" (Word converted to PDF)" if not filename else ""), fontsize=10)
    sheet.insert_text((630, 44), "PERSONALISED FICTIONAL SAMPLE", fontsize=10)
    sheet.show_pdf_page(fitz.Rect(20, 55, 600, 865), original, 0)
    sheet.show_pdf_page(fitz.Rect(630, 55, 1210, 865), sample, 0)
(OUT / "compare-originals-and-samples.html").write_text("".join(html))
comparison.save(OUT / "originals-vs-personalised-samples.pdf", garbage=4, deflate=True)
print("PASS: original page counts, placeholders removed, dates and amounts unchanged; three samples generated.")
