import PDFDocument from "pdfkit";
import { Response } from "express";

// ─── Lifesaver brand palette ────────────────────────────────────────────────
const BRAND = {
  primary: "#0B5394", // deep blue
  accent: "#E69138", // warm orange
  text: "#222222",
  muted: "#666666",
  light: "#F2F6FA",
};

const COMPANY = {
  name: "LifeSaver",
  tagline: "Vital Legal Services — an Authorised Financial Services Provider, FSP40817",
  phone: "0861 55 22 11",
  email: "info@lifesaver.co.za",
  signatory: "Nicole Viljoen",
  signatoryRole: "Head of Administration",
  underwriter: "Guardrisk Insurance Company",
};

export function formatRand(amount: number | string | null | undefined): string {
  const n = Number(amount ?? 0);
  return `R ${n.toFixed(2)}`;
}

export function formatDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });
}

export interface PdfMeta {
  title: string;
  reference?: string;
}

/**
 * Creates a branded PDF document, pipes it to the Express response,
 * draws the letterhead, and returns the doc for content to be added.
 * Caller must call finishPdf(doc) when done.
 */
export function startPdf(res: Response, meta: PdfMeta, filename: string): PDFKit.PDFDocument {
  const doc = createBrandedDoc(meta);

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  doc.pipe(res);

  drawLetterhead(doc, meta);
  return doc;
}

/**
 * Creates the base document with a top margin that reserves the letterhead
 * zone on EVERY page, and a pageAdded hook so pages created by automatic
 * text overflow are branded exactly like the first page.
 */
function createBrandedDoc(meta: PdfMeta): PDFKit.PDFDocument {
  const doc = new PDFDocument({
    size: "A4",
    // top margin reserves space for the letterhead on every page (incl. overflow pages)
    margins: { top: 140, bottom: 70, left: 60, right: 60 },
    bufferPages: true,
  });
  (doc as any).__letterMeta = meta;
  doc.on("pageAdded", () => {
    drawLetterhead(doc, (doc as any).__letterMeta);
  });
  return doc;
}

/**
 * Creates a branded PDF that collects into a Buffer instead of streaming to a
 * response. Returns the doc plus a promise that resolves with the full PDF
 * bytes after finishPdf(doc) is called.
 */
export function startPdfBuffer(meta: PdfMeta): { doc: PDFKit.PDFDocument; done: Promise<Buffer> } {
  const doc = createBrandedDoc(meta);

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  drawLetterhead(doc, meta);
  return { doc, done };
}

function drawLetterhead(doc: PDFKit.PDFDocument, meta: PdfMeta) {
  const pageWidth = doc.page.width;

  // Top band
  doc.save();
  doc.rect(0, 0, pageWidth, 6).fill(BRAND.primary);
  doc.rect(0, 6, pageWidth, 2).fill(BRAND.accent);
  doc.restore();

  // Logo block
  doc
    .fillColor(BRAND.primary)
    .font("Helvetica-Bold")
    .fontSize(22)
    .text(COMPANY.name.toUpperCase(), 60, 30);
  doc
    .fillColor(BRAND.muted)
    .font("Helvetica")
    .fontSize(9)
    .text(COMPANY.tagline, 60, 56, { width: 250 });

  // Contact block (right aligned)
  doc
    .fontSize(8.5)
    .fillColor(BRAND.muted)
    .text(`Tel: ${COMPANY.phone}`, 320, 34, { width: 215, align: "right" })
    .text(COMPANY.email, 320, 46, { width: 215, align: "right" })
    .text(formatDate(new Date()), 320, 58, { width: 215, align: "right" });

  // Title bar
  doc.save();
  doc.rect(60, 86, pageWidth - 120, 30).fill(BRAND.light);
  doc.restore();
  doc
    .fillColor(BRAND.primary)
    .font("Helvetica-Bold")
    .fontSize(13)
    .text(meta.title, 72, 95, { width: pageWidth - 144 });
  if (meta.reference) {
    doc
      .fillColor(BRAND.muted)
      .font("Helvetica")
      .fontSize(8.5)
      .text(`Ref: ${meta.reference}`, 72, 95, { width: pageWidth - 156, align: "right" });
  }

  doc.y = 140;
  doc.x = 60;
  doc.fillColor(BRAND.text).font("Helvetica").fontSize(10);
}

export function sectionHeading(doc: PDFKit.PDFDocument, text: string) {
  doc.moveDown(1);
  doc.fillColor(BRAND.primary).font("Helvetica-Bold").fontSize(11).text(text);
  const y = doc.y + 2;
  doc
    .moveTo(60, y)
    .lineTo(doc.page.width - 60, y)
    .lineWidth(0.7)
    .strokeColor(BRAND.accent)
    .stroke();
  doc.moveDown(0.5);
  doc.fillColor(BRAND.text).font("Helvetica").fontSize(10);
}

export function keyValueTable(doc: PDFKit.PDFDocument, rows: [string, string][]) {
  const labelX = 60;
  const valueX = 220;
  const width = doc.page.width - 60 - valueX;
  for (const [label, value] of rows) {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(BRAND.muted).text(label, labelX, y, { width: valueX - labelX - 10 });
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.text).text(value || "—", valueX, y, { width });
    doc.moveDown(0.35);
  }
  doc.x = 60;
}

export function paragraph(doc: PDFKit.PDFDocument, text: string) {
  doc.font("Helvetica").fontSize(10).fillColor(BRAND.text).text(text, 60, doc.y, {
    width: doc.page.width - 120,
    lineGap: 3,
  });
  doc.moveDown(0.6);
}

/**
 * Starts a fresh page with the branded letterhead — used when combining many
 * letters into a single PDF, so each letter begins on its own page.
 */
export function addLetterPage(doc: PDFKit.PDFDocument, meta: PdfMeta) {
  // The pageAdded hook draws the letterhead using __letterMeta — update it
  // first so the new letter's reference appears on this and any overflow pages.
  (doc as any).__letterMeta = meta;
  doc.addPage();
}

export function finishPdf(doc: PDFKit.PDFDocument) {
  // Footer on every page
  const range = doc.bufferedPageRange();
  const total = range.start + range.count;
  for (let i = range.start; i < total; i++) {
    doc.switchToPage(i);
    // Prevent pdfkit from auto-adding a page when writing inside the bottom margin
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 50;
    doc.save();
    doc
      .moveTo(60, y)
      .lineTo(doc.page.width - 60, y)
      .lineWidth(0.5)
      .strokeColor(BRAND.primary)
      .stroke();
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor(BRAND.muted)
      .text(
        `${COMPANY.name} — ${COMPANY.tagline}  |  ${COMPANY.phone}  |  ${COMPANY.email}`,
        60,
        y + 6,
        { width: doc.page.width - 120, align: "center", lineBreak: false }
      );
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, 60, y + 18, {
      width: doc.page.width - 120,
      align: "center",
      lineBreak: false,
    });
    doc.restore();
  }
  doc.end();
}

export { BRAND, COMPANY };
