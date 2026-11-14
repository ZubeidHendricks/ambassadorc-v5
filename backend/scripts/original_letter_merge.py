"""Merge the original Word package, preserving formatting and cached dates."""
import os
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path
from lxml import etree as ET
import pymupdf as fitz

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
W = "{" + NS["w"] + "}"


def merge_docx(source, target, mapping=None):
    with zipfile.ZipFile(source) as src, zipfile.ZipFile(target, "w") as dst:
        for entry in src.infolist():
            content = src.read(entry.filename)
            if re.match(r"word/(document|header\d+|footer\d+)\.xml$", entry.filename):
                root = ET.fromstring(content)
                for p in root.findall(".//w:p", NS):
                    group = []
                    for run in list(p):
                        field = run.find("w:fldChar", NS)
                        kind = field.get(W + "fldCharType") if field is not None else None
                        if kind == "begin":
                            group = [run]
                        elif group:
                            group.append(run)
                        if kind == "end" and group:
                            instruction = "".join("".join(x.itertext()) for r in group
                                for x in r.findall(".//w:instrText", NS)).strip()
                            match = re.match(r'MERGEFIELD\s+"?(\w+)', instruction)
                            is_date = instruction.startswith("DATE ")
                            if is_date or (mapping is not None and match):
                                texts = [t for r in group for t in r.findall(".//w:t", NS)]
                                if not texts:
                                    raise ValueError("Source field has no cached value")
                                if match:
                                    texts[0].text = mapping[match[1]]
                                    for t in texts[1:]:
                                        t.text = ""
                                # Remove the executable field instructions, not its formatted result.
                                for r in group:
                                    for e in list(r):
                                        if e.tag in (W + "fldChar", W + "instrText"):
                                            r.remove(e)
                            group = []
                content = ET.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
            dst.writestr(entry, content)


def convert_docx(source, font_source):
    with tempfile.TemporaryDirectory(prefix="original-letter-") as temp:
        folder = Path(temp)
        fonts = folder / "fonts"
        fonts.mkdir()
        source_pdf = fitz.open(font_source)
        for index, item in enumerate(source_pdf[0].get_fonts()):
            blob = source_pdf.extract_font(item[0])[3]
            (fonts / f"source-{index}.ttf").write_bytes(blob)
        config = folder / "fonts.conf"
        config.write_text(f'<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">'
                          f'<fontconfig><dir>{fonts}</dir><cachedir>{folder}/cache</cachedir></fontconfig>')
        env = dict(os.environ, FONTCONFIG_FILE=str(config))
        result = subprocess.run(["libreoffice", "--headless",
            f"-env:UserInstallation={folder.as_uri()}/profile", "--convert-to", "pdf",
            "--outdir", str(folder), str(source)], capture_output=True, env=env, timeout=45)
        output = folder / (Path(source).stem + ".pdf")
        if result.returncode or not output.exists():
            raise ValueError("Original Word conversion unavailable")
        return output.read_bytes()


def original_pdf_replace(page, old, new, width=None):
    """Queue overlays so redaction runs once, before any new text is inserted."""
    page._client_merges = getattr(page, "_client_merges", []) + [(old, new, width)]


def apply_original_overlays(page):
    replacements = []
    for old, new, width in getattr(page, "_client_merges", []):
        replacements.extend(prepare_original_overlay(page, old, new, width))
    page.apply_redactions(images=0, graphics=0)
    for rect, span, alias, blob, scale, new in replacements:
        if new:
            writer = fitz.TextWriter(page.rect)
            writer.append((rect.x0, span["origin"][1]), new,
                          font=fitz.Font(fontbuffer=blob), fontsize=span["size"])
            writer.write_text(page, color=fitz.sRGB_to_pdf(span["color"]),
                              morph=(fitz.Point(rect.x0, span["origin"][1]), fitz.Matrix(scale, 1)))


def prepare_original_overlay(page, old, new, width=None):
    rects = page.search_for(old)
    spans = [s for b in page.get_text("dict")["blocks"] if b["type"] == 0
             for line in b["lines"] for s in line["spans"]]
    if not rects:
        raise ValueError("Original field not found")
    replacements = []
    for rect in rects:
        span = max((s for s in spans if old in s["text"] and fitz.Rect(s["bbox"]).intersects(rect)),
                   key=lambda s: (fitz.Rect(s["bbox"]) & rect).get_area())
        font = None
        for item in page.get_fonts():
            blob = page.parent.extract_font(item[0])[3]
            candidate = fitz.Font(fontbuffer=blob)
            if item[3] == span["font"] or candidate.name.replace(" ", "").replace("Regular", "") == span["font"].replace(" ", "").replace("Regular", ""):
                font = candidate
                alias = "Merged" + str(item[0])
                break
        if font is None:
            raise ValueError("Original font unavailable")
        text_width = font.text_length(new, fontsize=span["size"])
        scale = min(1, (width or rect.width) / max(1, text_width))
        if scale < .85 or (scale < 1 and old != "«ID_Number»"):
            raise ValueError("Client field does not fit original layout")
        replacements.append((rect, span, alias, blob, scale, new))
        page.add_redact_annot(rect, fill=False)
    return replacements
