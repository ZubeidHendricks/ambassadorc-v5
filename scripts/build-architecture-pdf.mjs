#!/usr/bin/env node
/**
 * Build the architecture PDF from Markdown + Mermaid.
 * Usage: node scripts/build-architecture-pdf.mjs docs/ARCHITECTURE.md docs/AmbassadorC-v5-C4-Architecture.pdf
 *
 * - Mermaid code blocks are rendered server-side via kroki.io → inline SVG.
 * - HTML is printed to PDF with the system Chromium (headless).
 */
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { marked } from "marked";

const [, , srcPath = "docs/ARCHITECTURE.md", outPath = "docs/AmbassadorC-v5-C4-Architecture.pdf"] = process.argv;

const md = readFileSync(srcPath, "utf8");

// Extract plantuml blocks; render via kroki → inline SVG.
async function krokiSvg(source) {
  const res = await fetch("https://kroki.io/plantuml/svg", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: source,
  });
  if (!res.ok) throw new Error(`kroki ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return await res.text();
}

const blocks = [];
const mdReplaced = md.replace(/```plantuml\n([\s\S]*?)```/g, (_, code) => {
  blocks.push(code);
  return `\n@@DIAGRAM${blocks.length - 1}@@\n`;
});

const svgs = [];
for (let i = 0; i < blocks.length; i++) {
  process.stderr.write(`rendering diagram ${i + 1}/${blocks.length}...\n`);
  svgs.push(await krokiSvg(blocks[i]));
}

let html = marked.parse(mdReplaced, { gfm: true });
html = html.replace(/@@DIAGRAM(\d+)@@/g, (_, i) => `<figure class="diagram">${svgs[+i]}</figure>`);

const css = `
@page { size: A4; margin: 18mm 16mm 20mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 10.5px; line-height: 1.55; color: #1a1a2e; margin: 0; }
h1 { font-size: 24px; border-bottom: 3px solid #1565C0; padding-bottom: 8px; margin: 0 0 14px; }
h2 { font-size: 15px; color: #0D2B52; margin: 26px 0 8px; page-break-after: avoid; }
h3 { font-size: 12px; color: #0D2B52; margin: 16px 0 6px; page-break-after: avoid; }
p { margin: 6px 0; }
code { background: #EEF3FB; border: 1px solid #D7E3F4; border-radius: 3px; padding: 0 3px; font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 9px; color: #1F3B63; }
table { border-collapse: collapse; width: 100%; margin: 10px 0; page-break-inside: avoid; }
th { background: #0D2B52; color: #fff; text-align: left; padding: 5px 8px; font-size: 9.5px; }
td { border-bottom: 1px solid #E1E7F0; padding: 5px 8px; vertical-align: top; }
tr:nth-child(even) td { background: #F7FAFD; }
figure.diagram { margin: 12px 0; text-align: center; page-break-inside: avoid; overflow: hidden; }
figure.diagram svg { max-width: 100%; max-height: 235mm; height: auto; }
pre.mermaid { visibility: hidden; }
pre.mermaid[data-processed="true"] { visibility: visible; }
strong { color: #0D2B52; }
h2 { page-break-before: auto; }
`;

const page = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
${html}
</body></html>`;

const tmp = mkdtempSync(join(tmpdir(), "archpdf-"));
const htmlFile = join(tmp, "doc.html");
writeFileSync(htmlFile, page);

execFileSync("chromium", [
  "--headless", "--disable-gpu", "--no-sandbox",
  `--print-to-pdf=${resolve(outPath)}`,
  "--no-pdf-header-footer",
  "--virtual-time-budget=60000",
  "--run-all-compositor-stages-before-draw",
  `file://${htmlFile}`,
], { stdio: "inherit" });

console.log(`wrote ${outPath}`);
