"""Inspect only generated fictional fixtures. No production documents or passwords."""
from pathlib import Path
import pymupdf as fitz

base = Path(__file__).resolve().parents[2] / "generated-artifacts" / "personalised-documents"
for kind in ["welcome-psa", "welcome-24", "schedule-24", "disclosure-psa", "increase-legal"]:
    document = fitz.open(base / (kind + "-sample.pdf"))
    text = "".join(page.get_text() for page in document)
    for expected in ["TEST-LS-001", "Test Example", "9001015009086", "12345678", "8001"]:
        assert expected in text, kind + ": missing merged value"
    assert not any(token in text for token in ["«", "»", "{{", "}}"]), kind + ": unresolved field"
    if kind == "increase-legal":
        assert "R149.00" in text and "R159.00" in text and "01 December 2026" in text
        assert "2025" not in text, "Historical campaign dates must be replaced"
    assert "FICTIONAL TEST CLIENT" in text

encrypted = fitz.open(base / "encrypted-test.pdf")
assert encrypted.needs_pass
assert not encrypted.authenticate("incorrect-password")
assert encrypted.authenticate("Sample-Only-Password-2026")
assert "TEST-LS-001" in "".join(page.get_text() for page in encrypted)
assert "AES" in encrypted.metadata["encryption"]

bulk = fitz.open(base / "bulk-sample.pdf")
assert len(bulk) == sum(len(fitz.open(base / (kind + "-sample.pdf"))) for kind in
                       ["welcome-psa", "welcome-24", "schedule-24", "disclosure-psa", "increase-legal"])
print("PASS: PDF text, placeholder removal, encrypted access and combined preview contents.")
