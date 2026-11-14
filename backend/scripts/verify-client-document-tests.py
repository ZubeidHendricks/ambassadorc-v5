"""Inspect only generated fictional fixtures. No production documents or passwords."""
from pathlib import Path
import pymupdf as fitz

base = Path(__file__).resolve().parents[2] / "generated-artifacts" / "personalised-documents"
for kind in ["welcome-psa", "welcome-24", "schedule-24", "disclosure-psa", "increase-legal", "wording-24", "vas-24"]:
    document = fitz.open(base / (kind + "-sample.pdf"))
    text = "".join(page.get_text(sort=True) for page in document)
    assert "Example" in text, kind + ": missing merged surname"
    assert "Personalised policy details" not in text and "Template version" not in text
    if kind in ["welcome-psa", "welcome-24", "disclosure-psa"]:
        assert "9001015009086" in "".join(text.split()), kind + ": missing ID"
    assert len(document) == {"welcome-psa": 1, "welcome-24": 1, "increase-legal": 1, "schedule-24": 6, "disclosure-psa": 3, "wording-24": 10, "vas-24": 7}[kind]
    assert not any(token in text for token in ["«", "»", "{{", "}}"]), kind + ": unresolved field"
    if kind == "increase-legal":
        assert "R149pm" in text and "R159pm" in text and "01 DECEMBER 2025" in text
        assert "31 October 2025" in text
    assert "FICTIONAL TEST CLIENT" in text

encrypted = fitz.open(base / "encrypted-test.pdf")
assert encrypted.needs_pass
assert not encrypted.authenticate("incorrect-password")
assert encrypted.authenticate("Sample-Only-Password-2026")
assert "9001015009086" in "".join(page.get_text() for page in encrypted)
assert "SAMPLE ONLY" not in "".join(page.get_text() for page in encrypted)
assert "AES" in encrypted.metadata["encryption"]

bulk = fitz.open(base / "bulk-sample.pdf")
assert len(bulk) == sum(len(fitz.open(base / (kind + "-sample.pdf"))) for kind in
                       ["welcome-psa", "welcome-24", "schedule-24", "disclosure-psa", "increase-legal", "wording-24", "vas-24"])
print("PASS: PDF text, placeholder removal, encrypted access and combined preview contents.")
