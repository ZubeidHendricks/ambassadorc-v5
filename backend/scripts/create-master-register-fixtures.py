"""Create synthetic Office-encrypted XLSX fixtures outside the repository.

No customer values or customer passwords are embedded here.  These fixtures
exercise visible/hidden sheets, duplicate IDs, missing agents, malformed IDs,
zero-prefixed number formats, dates, and original/cached formulas.
"""
from __future__ import annotations

import os
import tempfile
from datetime import date
from pathlib import Path

from msoffcrypto.format.ooxml import OOXMLFile
from openpyxl import Workbook
from openpyxl.styles import PatternFill

OUT = Path("/tmp")
PASSWORD = os.environ.get("MASTER_REGISTER_FIXTURE_PASSWORD", "test-only-master-register")
HEADERS = [
    "SALES AGENT", "PRODUCT TYPE", "DEDUCTION TYPE", "PERSAL/NETCASH REFRENCE NUMBER",
    "PERSAL NO", "TITLE", "INITIAL", "SURNAME", "FIRST NAME", "ID NUMBER", "AGE",
    "CELL NO", "E-MAIL", "POSTAL ADDRESS", "POSTAL ADDRESS1", "POSTAL ADDRESS2",
    "POSTAL CODE", "GR PREMIUM", "PREMIUM", "BASIC/PLUS PLAN", "INCEPTION DATE", "GROUP",
    "Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026", "May 2026", "Jun 2026",
    "Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026", "Dec 2026",
]


def add_rows(ws, count: int, product: str, include_warnings: bool) -> None:
    ws.append(HEADERS)
    for index in range(count):
        identifier = f"800101{index % 10000000:07d}"  # 13 digits, intentionally synthetic
        if include_warnings and index == 1:
            identifier = "bad-id"
        if include_warnings and index == 2:
            identifier = "8001010000000"  # repeated on the next row
        if include_warnings and index == 3:
            identifier = "8001010000000"
        agent = "" if include_warnings and index == 0 else f"Synthetic Agent {index % 12}"
        ws.append([
            agent, product, "SOURCE TEXT ONLY", f"REF-{index:05d}", f"{index:08d}", "Mx", "S",
            f"Person{index}", f"Name{index}", identifier, 25, f"082{index % 10000000:07d}",
            f"synthetic{index}@example.invalid", "Synthetic address", "", "", "0000", 0,
            99.5, "Basic", date(2026, 1, 1), "Synthetic Group",
            *["CURRENT" if month == 0 else "" for month in range(12)],
        ])
    # A formula and number format are present in a normal data row. openpyxl
    # retains the original formula; Excel-created fixtures additionally retain
    # a cached formula value when one exists.
    formula = ws.cell(2, 19)
    formula.value = "=99.5"
    formula.number_format = "R #,##0.00"
    ws.cell(2, 10).number_format = "0000000000000"
    ws.cell(2, 1).hyperlink = "https://example.invalid/synthetic-source"


def create_register(filename: str, product: str, active_count: int, inactive_count: int, warnings: bool) -> None:
    workbook = Workbook()
    active = workbook.active
    active.title = "Active"
    add_rows(active, active_count, product, warnings)
    inactive = workbook.create_sheet("Inactive")
    add_rows(inactive, inactive_count, product, False)
    hidden = workbook.create_sheet("Hidden provenance")
    hidden.sheet_state = "hidden"
    hidden["A1"] = "This hidden sheet is retained"
    hidden["A2"] = None
    hidden["A2"].fill = PatternFill(fill_type="solid", fgColor="FFFF00")

    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as plain:
        plain_name = plain.name
    try:
        workbook.save(plain_name)
        with open(plain_name, "rb") as source, open(OUT / filename, "wb") as destination:
            OOXMLFile(source).encrypt(PASSWORD, destination)
    finally:
        Path(plain_name).unlink(missing_ok=True)


create_register("lifesaver24-master-register-synthetic.xlsx", "LIFESAVER24", 2777, 1, True)
create_register("legal-master-register-synthetic.xlsx", "LEGALNET", 6935, 4, False)