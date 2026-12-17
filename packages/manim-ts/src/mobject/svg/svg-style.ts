import type { SVGNode } from "./svgxml.js";

// A paint/property cascade, not a browser stylesheet. Like svgelements 1.9.6
// SVG.parse, consume sheets in document order. A class outranks an id here.
export class SVGStyles {
  private readonly rules = new Map<string, string[]>();
  private assignments = 0;
  private remaining = 2_000_000;
  add(node: SVGNode) {
    if (
      node.children.length ||
      Object.keys(node.attrs).some(
        (key) => !["id", "type", "xmlns"].includes(key),
      ) ||
      (node.attrs.type && node.attrs.type !== "text/css")
    )
      throw new SyntaxError("Unsupported SVG stylesheet");
    const input = node.text ?? "";
    if (input.length > 262144)
      throw new RangeError("SVG stylesheet size limit");
    if (/@|\\|url\s*\(|javascript:/i.test(input))
      throw new SyntaxError("Unsupported SVG stylesheet resource or escape");
    const parts: string[] = [];
    let start = 0;
    for (;;) {
      const open = input.indexOf("/*", start);
      if (open < 0) break;
      parts.push(input.slice(start, open));
      const end = input.indexOf("*/", open + 2);
      if (end < 0) throw new SyntaxError("Unclosed SVG stylesheet comment");
      start = end + 2;
    }
    const source = (parts.join("") + input.slice(start)).trim();
    let cursor = 0;
    while (cursor < source.length) {
      const open = source.indexOf("{", cursor),
        close = source.indexOf("}", open + 1);
      if (open < 0 || close < 0) throw new SyntaxError("Unclosed SVG rule");
      const body = source.slice(open + 1, close).trim();
      if (body.includes("{"))
        throw new SyntaxError("Nested SVG stylesheet rule");
      for (const selector of source.slice(cursor, open).split(",")) {
        const key = selector.trim();
        if (!/^(?:\*|#[\w-]+|[\w-]+|[\w-]*\.[\w-]+)$/.test(key))
          throw new SyntaxError(
            "Unsupported SVG selector: " + key.slice(0, 48),
          );
        if (++this.assignments > 8192)
          throw new RangeError("SVG selector budget");
        const list = this.rules.get(key) ?? [];
        list.push(body);
        this.rules.set(key, list);
      }
      cursor = close + 1;
    }
  }
  apply(node: SVGNode, set: (name: string, value: string) => void) {
    const apply = (body: string) => {
      this.remaining -= body.length + 1;
      if (this.remaining < 0)
        throw new RangeError("SVG declaration expansion budget");
      for (const part of body.split(";")) {
        if (!part.trim()) continue;
        const i = part.indexOf(":");
        if (i <= 0 || part.indexOf(":", i + 1) !== -1)
          throw new SyntaxError("Malformed SVG declaration");
        set(part.slice(0, i).trim(), part.slice(i + 1).trim());
      }
    };
    if (this.rules.size) {
      const match = (selector: string) => {
        const rules = this.rules.get(selector);
        if (rules) for (const rule of rules) apply(rule);
      };
      match("*");
      match(node.tag);
      if (node.attrs.id) match("#" + node.attrs.id);
      for (const name of (node.attrs.class ?? "").split(/\s+/)) {
        if (!name) continue;
        match("." + name);
        match(node.tag + "." + name);
      }
    }
    if (node.attrs.style) apply(node.attrs.style);
  }
}
