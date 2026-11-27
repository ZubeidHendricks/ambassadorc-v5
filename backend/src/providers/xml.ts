import { SaxesParser } from "saxes";
export function escapeXml(value: string): string {
  if (/[^\x20-\x7e\t\r\n]/.test(value)) throw new Error("XML values must contain printable ASCII");
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
export function tags(values: Record<string, string>) {
  return Object.entries(values).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join("");
}
// Strict XML parsing, no DTD/entity expansion, bounded input and duplicate leaf rejection.
export function xmlLeaves(xml: string): Record<string, string> {
  if (xml.length > 1_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Unsafe XML response");
  const result: Record<string, string> = {};
  const stack: { name: string; text: string; children: boolean }[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", () => { throw new Error("Malformed provider XML"); });
  parser.on("opentag", t => {
    if (stack.length > 20) throw new Error("XML nesting too deep");
    if (stack.length) stack[stack.length - 1].children = true;
    stack.push({ name: t.local.toUpperCase(), text: "", children: false });
  });
  parser.on("text", t => { if (stack.length) stack[stack.length - 1].text += t; });
  parser.on("cdata", t => { if (stack.length) stack[stack.length - 1].text += t; });
  parser.on("closetag", () => {
    const node = stack.pop()!;
    if (!node.children) {
      const key = [...stack.map(s => s.name), node.name].join(".");
      if (key in result) throw new Error("Duplicate XML response field");
      result[key] = node.text.trim();
    }
  });
  parser.write(xml).close();
  return result;
}
