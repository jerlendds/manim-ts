// Bounded, non-rendering XML subset for SVGMobject.mobjects_from_svg_string.
// Parsing never dereferences a URI, expands custom entities, or builds DOM nodes.
export interface SVGNode {
  tag: string;
  attrs: Readonly<Record<string, string>>;
  children: SVGNode[];
  text?: string;
}

function legal(c: number) {
  return (
    c === 9 ||
    c === 10 ||
    c === 13 ||
    (c >= 32 && c <= 0xd7ff) ||
    (c >= 0xe000 && c <= 0xfffd) ||
    (c >= 0x10000 && c <= 0x10ffff)
  );
}
function entities(value: string) {
  return value.replace(
    /&(?:amp;|apos;|lt;|gt;|quot;|#(?:[0-9]+|x[0-9a-fA-F]+);)?/g,
    (token) => {
      switch (token) {
        case "&amp;":
          return "&";
        case "&apos;":
          return "'";
        case "&quot;":
          return '"';
        case "&lt;":
          return "<";
        case "&gt;":
          return ">";
        case "&":
          throw new SyntaxError("Invalid or custom XML entity");
      }
      const hex = token.startsWith("&#x");
      const n = parseInt(token.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
      if (!legal(n)) throw new SyntaxError("Invalid XML character reference");
      return String.fromCodePoint(n);
    },
  );
}
function checkAttribute(name: string, value: string) {
  if (/^(?:[^:]+:)?on/i.test(name) || /^(?:src|xml:base)$/i.test(name))
    throw new SyntaxError("Unsafe SVG attribute " + name);
  if (/(?:^|:)href$/i.test(name) && !/^#[^\s#]+$/.test(value))
    throw new SyntaxError("External SVG reference");
  if (/url\s*\(|@import|javascript:/i.test(value))
    throw new SyntaxError("Unsupported SVG resource reference");
}

/** Limits in UTF-16 code units; ASCII XML names; only fragment hrefs.
 * 4 Mi units, depth 128, 100k elements, 128 attributes per element. */
export function parseSVGXML(xml: string): SVGNode {
  if (typeof xml !== "string") throw new TypeError("Expected an SVG string");
  if (xml.length > 4 * 1024 * 1024) throw new RangeError("SVG XML size limit");
  for (const ch of xml)
    if (!legal(ch.codePointAt(0) ?? 0))
      throw new SyntaxError("Invalid XML character");
  const s = xml.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let i = 0,
    count = 0;
  let root: SVGNode | undefined;
  const stack: { node: SVGNode; name: string; metadata: boolean }[] = [];
  const space = /[ \t\n]+/y,
    name = /[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?/y;
  function fail(message: string): never {
    throw new SyntaxError(message + " at " + i);
  }
  function take(token: string) {
    if (!s.startsWith(token, i)) return false;
    i += token.length;
    return true;
  }
  function match(re: RegExp) {
    re.lastIndex = i;
    const token = re.exec(s)?.[0] ?? "";
    i += token.length;
    return token;
  }
  function readName() {
    return match(name) || fail("Expected XML name");
  }
  function until(end: string) {
    const j = s.indexOf(end, i);
    if (j < 0) fail("Missing " + end);
    const part = s.slice(i, j);
    i = j + end.length;
    return part;
  }
  if (take("<?xml")) {
    const declaration = until("?>");
    if (
      !/^\s+version\s*=\s*(?:"1\.0"|'1\.0')(?:\s+encoding\s*=\s*(?:"[A-Za-z0-9._-]+"|'[A-Za-z0-9._-]+'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*$/.test(
        declaration,
      )
    )
      fail("Invalid XML declaration");
  }
  while (i < s.length) {
    const parent = stack.at(-1);
    if (parent?.node.tag === "style" && take("<![CDATA[")) {
      parent.node.text = (parent.node.text ?? "") + until("]]>");
      continue;
    }
    if (take("<!--")) {
      const comment = until("-->");
      if (comment.includes("--") || comment.endsWith("-"))
        fail("Malformed XML comment");
      continue;
    }
    if (take("</")) {
      const close = readName();
      match(space);
      if (!take(">") || stack.pop()?.name !== close)
        fail("Mismatched closing tag");
      continue;
    }
    if (!take("<")) {
      const next = s.indexOf("<", i);
      const text = s.slice(i, next < 0 ? s.length : next);
      if (text.includes("]]>")) fail("Malformed XML text");
      const decoded = entities(text);
      if (parent?.node.tag === "style" || parent?.node.tag === "text")
        parent.node.text = (parent.node.text ?? "") + decoded;
      else if (!parent?.metadata && /[^ \t\n]/.test(text))
        fail("Unsupported SVG text");
      i += text.length;
      continue;
    }
    if (s[i] === "!" || s[i] === "?")
      fail("Unsupported XML declaration or processing instruction");
    if (++count > 100000 || stack.length >= 128)
      throw new RangeError("SVG XML element or depth limit");
    const raw = readName(),
      tag = raw.replace(/^svg:/, "");
    if (/(?:^|:)(script|foreignObject)$/i.test(tag))
      fail("Unsupported SVG element " + tag);
    if (!parent && (root || tag !== "svg")) fail("Expected one SVG root");
    const attrs: Record<string, string> = {};
    Object.setPrototypeOf(attrs, null);
    let n = 0;
    while (true) {
      const separated = match(space);
      if (s[i] === ">" || s[i] === "/") break;
      if (!separated) fail("Expected attribute separator");
      if (++n > 128) throw new RangeError("SVG attribute count limit");
      const key = readName();
      if (Object.hasOwn(attrs, key)) fail("Duplicate attribute " + key);
      match(space);
      if (!take("=")) fail("Expected =");
      match(space);
      const quote = s[i++];
      if (quote !== "'" && quote !== '"') fail("Expected quoted attribute");
      const literal = until(quote);
      if (literal.includes("<")) fail("Invalid XML attribute");
      const value = entities(literal.replace(/[\n\t]/g, " "));
      checkAttribute(key, value);
      attrs[key] = value;
    }
    const node: SVGNode = { tag, attrs: Object.freeze(attrs), children: [] };
    if (parent) parent.node.children.push(node);
    else root = node;
    if (!take("/>")) {
      if (!take(">")) fail("Malformed opening tag");
      stack.push({
        node,
        name: raw,
        metadata:
          parent?.metadata || ["title", "desc", "metadata"].includes(tag),
      });
    }
  }
  if (stack.length) fail("Unclosed tag");
  return root ?? fail("Missing SVG root");
}
