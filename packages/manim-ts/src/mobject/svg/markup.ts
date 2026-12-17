import { labelledBody, type LabelCommand } from "./string-labels.js";
import type { Span } from "./string.js";
import type { TextRun } from "./text.js";
const tags = new Map<string, TextRun>([
  ["b", { font_weight: "bold" }],
  ["i", { font_style: "italic" }],
  ["big", { font_size: "larger" }],
  ["small", { font_size: "smaller" }],
  ["s", { strikethrough: "true" }],
  ["sub", { baseline_shift: "subscript", font_scale: "subscript" }],
  ["sup", { baseline_shift: "superscript", font_scale: "superscript" }],
  ["tt", { font_family: "monospace" }],
  ["u", { underline: "single" }],
]);
const entities = new Map([
  ["<", "&lt;"],
  [">", "&gt;"],
  ["&", "&amp;"],
  ['"', "&quot;"],
  ["'", "&apos;"],
]);
const inverse = new Map(Array.from(entities, ([k, v]) => [v, k]));
export function escapeMarkup(value: string) {
  return entities.get(value) ?? value;
}
export function unescapeMarkup(value: string) {
  return inverse.get(value) ?? value;
}
function entity(value: string) {
  const name = inverse.get(value);
  if (name) return name;
  if (!/^&#(?:x[\da-fA-F]+|\d+);$/.test(value))
    throw new SyntaxError("Invalid markup entity");
  const n = Number(value.slice(2, -1).replace(/^x/, "0x"));
  if (n === 0 || (n >= 0xd800 && n <= 0xdfff))
    throw new RangeError("Invalid character reference");
  return String.fromCodePoint(n);
}
export interface MarkupCommand extends LabelCommand<TextRun> {
  text: string;
  kind: "character" | "tag" | "passthrough" | "entity";
}
export function plainCommands(source: string) {
  const result: MarkupCommand[] = [];
  let i = 0;
  for (const text of source) {
    if (entities.has(text))
      result.push({ text, kind: "character", span: [i, i + 1], flag: 0 });
    i++;
  }
  return result;
}
export function matchingReplacement(command: MarkupCommand) {
  if (command.kind === "character") return command.text;
  return command.kind === "entity" ? entity(command.text) : "";
}
/** Keep offsets into the original Unicode source separately from the text
 * actually shaped. Boundaries internal to tags/entities cannot carry labels. */
export function parseMarkup(source: string) {
  if (source.length > 1_000_000)
    throw new RangeError("Markup text exceeds source budget");
  const command =
    /<!--[\s\S]*?-->|<\/?(\w+)((?:\s+\w+\s*=\s*(?:"[^"]*"|'[^']*"))*)\s*\/?>|&(?:\w+|#\w+);|[<>&"']/gu;
  let offset = 0,
    pos = 0,
    len = 0,
    visible = "";
  const stack: string[] = [],
    commands: MarkupCommand[] = [];
  const boundaries = new Map<number, number>([[0, 0]]);
  function append(text: string) {
    visible += text;
    for (const _ch of text) boundaries.set(++pos, ++len);
  }
  for (const match of source.matchAll(command)) {
    append(source.slice(offset, match.index));
    const [raw, key, attrs] = match;
    const start = pos;
    offset = match.index + raw.length;
    pos += Array.from(raw).length;
    const token: MarkupCommand = {
      text: raw,
      kind: "tag",
      span: [start, pos],
      flag: 0,
    };
    commands.push(token);
    if (raw === ">" || raw === '"' || raw === "'") {
      token.kind = "character";
      visible += raw;
      len++;
    } else if (raw.startsWith("&")) {
      token.kind = "entity";
      visible += entity(raw);
      len++;
    } else if (raw.startsWith("<!--")) {
      token.kind = "passthrough";
    } else if (!key) throw new SyntaxError("Invalid markup at " + start);
    else if (raw.startsWith("</")) {
      const tag = stack.pop();
      if (tag !== key || attrs)
        throw new SyntaxError("Mismatched closing tag: " + raw);
      token.flag = -1;
    } else if (!tags.has(key) && key !== "span")
      throw new SyntaxError("Unsupported markup tag: " + key);
    else if (key !== "span" && attrs)
      throw new SyntaxError("Attributes require a span");
    else if (!raw.endsWith("/>")) {
      const run: Record<string, string | undefined> = { ...tags.get(key) };
      if (key === "span") {
        for (const match of (attrs ?? "").matchAll(
          /(\w+)\s*=\s*(["'])(.*?)\2/gs,
        )) {
          const [, attr, , value] = match;
          if (
            !attr ||
            value === undefined ||
            attr === "__proto__" ||
            Object.hasOwn(run, attr)
          )
            throw new SyntaxError("Invalid span attribute");
          run[attr] = value.replace(/&[^;]*;/g, entity);
        }
      }
      if (stack.length >= 128) throw new RangeError("Markup nesting limit");
      stack.push(key);
      token.flag = 1;
      token.attributes = run;
    }
    boundaries.set(pos, len);
  }
  append(source.slice(offset));
  if (stack.length) throw new SyntaxError("Unclosed markup tag");
  return { visible, commands, boundaries };
}

function escape(value: string) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
    throw new TypeError("Invalid text control character");
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
export function markupBody(
  text: string,
  spans: readonly Span[],
  runs: readonly TextRun[],
  labelled = true,
) {
  if (spans.length > 4097) throw new RangeError("Pango label budget exceeded");
  const chars = Array.from(text);
  function open(n: number) {
    const run = runs[n];
    if (!run) throw new RangeError("Missing Pango style");
    return markupCommand(
      run,
      false,
      labelled ? "#" + n.toString(16).padStart(6, "0") : null,
    );
  }
  return labelledBody(chars, spans, open, "</span>", escape);
}
export function markupCommand(
  attrs: TextRun,
  isEnd: boolean,
  labelHex: string | null,
) {
  if (isEnd) return "</span>";
  const filtered: Record<string, string> = {};
  if (labelHex !== null) filtered.foreground = labelHex;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || key === "__proto__")
      throw new SyntaxError("Invalid Pango attribute");
    if (value.length > 256) throw new RangeError("Pango attribute budget");
    if (labelHex !== null && ["foreground", "fgcolor", "color"].includes(key))
      continue;
    filtered[key] =
      labelHex !== null &&
      [
        "background",
        "bgcolor",
        "underline_color",
        "overline_color",
        "strikethrough_color",
      ].includes(key)
        ? "black"
        : value;
  }
  return (
    "<span " +
    Object.entries(filtered)
      .map(([key, value]) => key + "='" + escape(value) + "'")
      .join(" ") +
    ">"
  );
}
