import { labelledBody, type LabelCommand } from "./string-labels.js";
import { color_to_hex } from "../../utils/color.js";
import {
  DecimalNumber,
  type DecimalOptions,
  type DecimalGlyphs,
} from "../numbers.js";
import { VMobject, VGroup } from "../types/vector.js";
import { get_tex_mob_scale_factor } from "./outline-scale.js";

import {
  StringMobject,
  findSpans,
  type Selector,
  type Span,
} from "./string.js";
import type { TextOutlines } from "./text.js";
import { symbolCounts } from "./tex-data.js";
import type { Vec3 } from "../../utils/math.js";

export { get_tex_mob_scale_factor };
export function remove_tex_environments(tex: string) {
  return tex
    .replace(/\\phantom\{[^}]*\}/g, "")
    .replace(
      /\\(?:begin|end)(?:\{[\p{L}\p{N}_]+\})?(?:\{[\p{L}\p{N}_]+\})?(?:\[[\p{L}\p{N}_]+\])?/gu,
      "",
    );
}
export function num_tex_symbols(tex: string) {
  const source = remove_tex_environments(tex);
  let count = 0;
  const rest = source.replace(
    /\\sqrt\[[0-9]+\]|\\[{}]|\\[a-zA-Z!,\-./:;<>]+/g,
    (cmd) => {
      count += cmd.startsWith("\\sqrt[")
        ? cmd.length - 5
        : (symbolCounts[cmd] ?? 1);
      return "";
    },
  );
  return count + Array.from(rest.replace(/[\^{} \n\t_$\\&]/g, "")).length;
}
export interface TexOptions {
  font_size?: number;
  alignment?: string;
  additional_preamble?: string;
  isolate?: Selector;
  protect?: Selector;
  t2c?: Readonly<Record<string, string>>;
  tex_to_color_map?: Readonly<Record<string, string>>;
  fill_color?: string | null;
  template?: string;
  use_labelled_svg?: boolean;
  base_color?: string;
  fill_border_width?: number;
  stroke_width?: number;
  stroke_color?: string;
}
export type TexOutlineProvider = (
  content: string,
  additional_preamble: string,
  signal?: AbortSignal,
  template?: string,
) => Promise<TextOutlines>;
type Input = string | readonly string[];
function command(n: number) {
  return `\\color[RGB]{${n >> 16}, ${(n >> 8) & 255}, ${n & 255}}`;
}

export interface TexCommand extends LabelCommand<Record<string, never>> {
  text: string;
}
type TexCodec = Pick<
  typeof Tex,
  | "parse"
  | "get_command_matches"
  | "get_command_flag"
  | "replace_for_matching"
  | "replace_for_content"
  | "get_color_command"
  | "get_command_string"
  | "get_attr_dict_from_command_pair"
>;
function texCommands(source: string, codec: TexCodec): TexCommand[] {
  const chars = Array.from(source);
  const result: TexCommand[] = [];
  const stack: { start: number; end: number }[] = [];
  for (let i = 0; i < chars.length;) {
    const start = i,
      c = chars[i++];
    if (c === "\\" && i < chars.length) {
      if (/[a-zA-Z]/.test(chars[i] ?? ""))
        while (/[a-zA-Z]/.test(chars[i] ?? "")) i++;
      else i++;
      result.push({
        text: chars.slice(start, i).join(""),
        span: [start, i],
        flag: 0,
      });
    } else if (c === "{") {
      while (chars[i] === "{") i++;
      stack.push({ start, end: i });
    } else if (c === "}") {
      while (chars[i] === "}") i++;
      let endStart = start;
      while (endStart < i) {
        const open = stack.at(-1);
        if (!open) throw new RangeError("Unmatched TeX closing brace");
        const n = Math.min(open.end - open.start, i - endStart);
        const left: TexCommand = {
          text: "{".repeat(n),
          span: [open.end - n, open.end],
          flag: 1,
        };
        const right: TexCommand = {
          text: "}".repeat(n),
          span: [endStart, endStart + n],
          flag: -1,
        };
        left.attributes = codec.get_attr_dict_from_command_pair(left, right);
        result.push(left, right);
        open.end -= n;
        if (open.end === open.start) stack.pop();
        endStart += n;
      }
    }
  }
  if (stack.length) throw new RangeError("Unmatched TeX opening brace");
  return result.sort((a, b) => a.span[0] - b.span[0]);
}

// Store replacements at source positions so longer command expansions never
// shift the code-point coordinates used by selectors or matching.
function rewriteCommands(
  source: string,
  commands: readonly TexCommand[],
  replace: (cmd: TexCommand) => string,
) {
  const chars = Array.from(source);
  let end = 0;
  for (const cmd of commands) {
    const [a, b] = cmd.span;
    if (
      !Number.isSafeInteger(a) ||
      !Number.isSafeInteger(b) ||
      a < end ||
      a >= b ||
      b > chars.length
    )
      throw new RangeError("Invalid TeX command span");
    chars[a] = replace(cmd);
    chars.fill("", a + 1, b);
    end = b;
  }
  return chars;
}
function layout(
  input: Input,
  options: TexOptions,
  environment: string,
  codec: TexCodec,
) {
  const {
    font_size = 48,
    alignment = "\\centering",
    additional_preamble = "",
    template = "",
    use_labelled_svg = true,
    base_color = "#FFFFFF",
    isolate = [],
    protect = [],
    t2c = {},
    tex_to_color_map = {},
    fill_color,
    fill_border_width,
    stroke_width,
    stroke_color,
    ...unknown
  } = options;
  if (Object.keys(unknown).length)
    throw new TypeError("Unsupported Tex option");
  if (!Number.isFinite(font_size) || font_size <= 0)
    throw new RangeError("Invalid Tex font size");
  const strings = typeof input === "string" ? [input] : input;
  const tex = strings.join(" ").trim() || "\\\\";
  if (tex.length > 32768 || strings.length > 1024)
    throw new RangeError("Tex input budget exceeded");
  const commands = codec.get_command_matches(tex);
  const chars = rewriteCommands(tex, commands, (cmd) =>
    codec.replace_for_content(cmd),
  );
  // Python constructs dict(**t2c, **tex_to_color_map), not a last-write merge.
  for (const key of Object.keys(t2c))
    if (Object.hasOwn(tex_to_color_map, key))
      throw new TypeError("Duplicate TeX color selector: " + key);
  const colors = { ...t2c, ...tex_to_color_map };
  const configured = findSpans(tex, Object.keys(colors)).map(
    (span): [Span, Record<string, never>] => [span, {}],
  );
  const isolated = findSpans(tex, isolate);
  if (strings.length > 1) isolated.push(...findSpans(tex, strings));
  const labels = codec.parse(
    configured,
    isolated,
    findSpans(tex, protect),
    commands.map((cmd) => ({ ...cmd, flag: codec.get_command_flag(cmd) })),
    {},
    2048,
  );
  const spans: Span[] = [[0, chars.length], ...labels.map(([span]) => span)];
  function body(labelled: boolean) {
    const insert = (id: number, end: boolean) =>
      codec.get_command_string(
        labels[id - 1]?.[1] ?? {},
        end,
        labelled ? "#" + id.toString(16).padStart(6, "0").toUpperCase() : null,
      );
    return labelledBody(
      chars,
      spans,
      (id) => insert(id, false),
      (id) => insert(id, true),
      (c) => c,
    );
  }
  const prefix =
    (alignment ? alignment + "\n" : "") +
    (environment ? "\\begin{" + environment + "}\n" : "");
  const suffix = environment ? "\n\\end{" + environment + "}" : "";
  const rawPrefix =
    codec.get_color_command(color_to_hex(base_color)) + "\n" + prefix;
  const content = prefix + body(true) + suffix;
  const rawContent = rawPrefix + body(false) + suffix;
  return {
    tex,
    configured,
    spans,
    content,
    rawContent,
    colors,
    font_size,
    additional_preamble,
    template,
    use_labelled_svg,
    base_color,
    alignment,
    prefix,
    rawPrefix,
    suffix,
  };
}

export async function prepareTexOutlines(
  source: Input,
  provider: TexOutlineProvider,
  options: TexOptions = {},
  environment = Tex.tex_environment,
  signal?: AbortSignal,
  codec: TexCodec = Tex,
) {
  signal?.throwIfAborted();
  const {
    content,
    rawContent,
    additional_preamble,
    template,
    use_labelled_svg,
  } = layout(source, options, environment, codec);
  const painted = use_labelled_svg
    ? undefined
    : await provider(rawContent, additional_preamble, signal, template);
  signal?.throwIfAborted();
  const outlines = await provider(
    content,
    additional_preamble,
    signal,
    template,
  );
  signal?.throwIfAborted();
  if (!painted) return outlines;
  return {
    ...painted,
    svg_string: outlines.svg_string,
    painted_svg_string: painted.svg_string,
  };
}

export class Tex extends StringMobject<TexOutlineProvider> {
  static override get_command_matches(source: string): TexCommand[] {
    return texCommands(source, this);
  }
  private readonly texCodec: TexCodec;

  static override replace_for_content(match: TexCommand) {
    return match.text;
  }
  static override replace_for_matching(match: TexCommand) {
    return match.flag === 0 ? match.text : "";
  }
  static override get_attr_dict_from_command_pair(
    open: TexCommand,
    _close: TexCommand,
  ): Record<string, never> | undefined {
    return open.text.length >= 2 ? {} : undefined;
  }
  get_configured_items() {
    return structuredClone(this.layout.configured);
  }

  static readonly tex_environment: string = "align*";
  readonly tex_string: string;
  readonly content: string;
  readonly alignment: string;
  readonly template: string;
  readonly additional_preamble: string;
  readonly base_color: string;
  readonly tex_to_color_map: Readonly<Record<string, string>>;
  private readonly layout: ReturnType<typeof layout>;
  font_size: number;
  constructor(input: Tex);
  constructor(input: Input, outlines: TextOutlines, options?: TexOptions);
  constructor(
    input: Input | Tex,
    outlines?: TextOutlines,
    options: TexOptions = {},
  ) {
    if (input instanceof Tex) {
      super(input.string, input, input.labelled_spans);
      this.texCodec = input.texCodec;
      this.layout = input.layout;
      this.alignment = input.alignment;
      this.template = input.template;
      this.additional_preamble = input.additional_preamble;
      this.base_color = input.base_color;
      this.tex_to_color_map = input.tex_to_color_map;
      this.tex_string = input.tex_string;
      this.content = input.content;
      this.font_size = input.font_size;
      return;
    }
    if (!outlines) throw new TypeError("Expected prepared TeX outlines");
    const prepared = layout(
      input,
      options,
      new.target.tex_environment,
      new.target,
    );
    const { tex, spans, colors, content, font_size } = prepared;
    if (!prepared.use_labelled_svg && outlines.painted_svg_string === undefined)
      throw new Error("Unlabelled TeX requires painted_svg_string");
    if (
      !Number.isFinite(outlines.reference_height) ||
      outlines.reference_height <= 0
    )
      throw new RangeError("Invalid TeX calibration");
    super(
      tex,
      {
        svg_string: outlines.svg_string,
        stroke_width: options.stroke_width ?? 0,
        stroke_color: options.stroke_color ?? "#FFFFFF",
      },
      spans,
      prepared.use_labelled_svg ? undefined : outlines.painted_svg_string,
    );
    this.texCodec = new.target;
    this.layout = prepared;
    this.alignment = prepared.alignment;
    this.template = prepared.template;
    this.additional_preamble = prepared.additional_preamble;
    this.base_color = prepared.base_color;
    this.tex_to_color_map = Object.freeze(colors);
    this.tex_string = tex;
    this.content = prepared.use_labelled_svg ? content : prepared.rawContent;
    this.set_fill(
      options.fill_color === null
        ? undefined
        : (options.fill_color ?? "#FFFFFF"),
      undefined,
      options.fill_border_width ?? 0.5,
    );
    this.set_parts_color_by_dict(colors);
    super.scale(
      font_size *
        get_tex_mob_scale_factor(
          outlines.reference_height,
          outlines.font_size_for_unit_height,
        ),
    );
    this.font_size = font_size;
  }
  static async create(
    this: typeof Tex,
    input: Input,
    provider: TexOutlineProvider,
    options: TexOptions = {},
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const source = structuredClone(input),
      snapshot = structuredClone(options);
    const outlines = await prepareTexOutlines(
      source,
      provider,
      snapshot,
      this.tex_environment,
      signal,
      this,
    );
    return new this(source, outlines, snapshot);
  }
  static override get_command_string(
    _attrs: Readonly<Record<string, string>>,
    is_end: boolean,
    label_hex: string | null,
  ) {
    if (label_hex === null) return "";
    return is_end ? "}}" : "{{" + this.get_color_command(label_hex);
  }
  get_content_prefix_and_suffix(
    is_labelled: boolean,
  ): readonly [string, string] {
    return [
      is_labelled ? this.layout.prefix : this.layout.rawPrefix,
      this.layout.suffix,
    ];
  }
  get_content(is_labelled: boolean) {
    return is_labelled ? this.layout.content : this.layout.rawContent;
  }
  async get_svg_string_by_content(
    content: string,
    provider: TexOutlineProvider,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const result = await provider(
      content,
      this.additional_preamble,
      signal,
      this.template,
    );
    signal?.throwIfAborted();
    return result.svg_string;
  }
  static get_color_command(hex: string) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new TypeError("Expected #RRGGBB");
    return command(parseInt(hex.slice(1), 16));
  }
  override scale(factor: number, about?: Vec3) {
    super.scale(factor, about);
    if (this.font_size !== undefined) this.font_size *= factor;
    return this;
  }
  override substr_to_path_count(substr: string) {
    return num_tex_symbols(substr);
  }
  override get_symbol_substrings() {
    return this.string.match(/\\[a-zA-Z]+|[^\^{}\s_$\\&]/gu) ?? [];
  }
  protected override matching_characters() {
    return rewriteCommands(
      this.string,
      this.texCodec.get_command_matches(this.string),
      (cmd) => this.texCodec.replace_for_matching(cmd),
    );
  }
  make_number_changeable(
    value: number | string,
    glyphs: DecimalGlyphs,
    index = 0,
    replace_all = false,
    config: DecimalOptions = {},
  ): VMobject {
    const substr = String(value);
    if (!substr.trim() || !Number.isFinite(Number(substr)))
      throw new TypeError("Expected numeric TeX substring");
    const matches = this.select_parts(substr).submobjects;
    if (!Number.isSafeInteger(index))
      throw new RangeError("Invalid decimal occurrence");
    if (!matches.length || index >= matches.length) {
      console.warn(
        !matches.length
          ? substr + " not found in Tex.make_number_changeable call"
          : "Requested occurrence " +
              index +
              " of " +
              substr +
              ", but only " +
              matches.length +
              " exist",
      );
      return new VMobject();
    }
    const chosen = replace_all ? matches : [matches.at(index)];
    const decimals = chosen.map((part) => {
      if (!(part instanceof VMobject))
        throw new RangeError("Missing numeric part");
      const [first, ...rest] = part.submobjects;
      if (!first) throw new RangeError("Empty numeric part");
      const number = new DecimalNumber(Number(substr), glyphs, {
        num_decimal_places: substr.split(".")[1]?.length ?? 0,
        ...config,
      });
      number.replace(part).match_style(part);
      this.remove(...rest);
      const at = this.submobjects.indexOf(first);
      if (at < 0) throw new RangeError("Numeric glyph is not a child");
      this.replace_submobject(at, number);
      this.string = this.string.replace(substr, "\\decimalmob");
      return number;
    });
    if (replace_all) return new VGroup(...decimals);
    const result = decimals.at(index);
    if (!result) throw new RangeError("Decimal occurrence out of range");
    return result;
  }
  get_tex() {
    return this.get_string();
  }
  get_parts_by_tex(selector: Selector) {
    return this.select_parts(selector);
  }
  get_part_by_tex(selector: Selector, index = 0) {
    return this.select_part(selector, index);
  }
  set_color_by_tex(selector: Selector, color: string) {
    return this.set_parts_color(selector, color);
  }
  set_color_by_tex_to_color_map(colors: Readonly<Record<string, string>>) {
    return this.set_parts_color_by_dict(colors);
  }
}

export class TexText extends Tex {
  static override readonly tex_environment: string = "";
}

// Synchronous constructors consume fresh copies; all I/O stays outside playback.
export type TexFactory = (source: string) => Tex;
export async function prepareTexFactory(
  sources: Iterable<string>,
  provider: TexOutlineProvider,
  options: TexOptions = {},
  signal?: AbortSignal,
  kind: typeof Tex = Tex,
): Promise<TexFactory> {
  const prototypes = new Map<string, Tex>();
  for (const source of new Set(sources)) {
    prototypes.set(
      source,
      await kind.create(source, provider, options, signal),
    );
  }
  return (source) => {
    const prototype = prototypes.get(source);
    if (!prototype) throw new Error("TeX source was not prepared: " + source);
    return prototype.copy();
  };
}
export * from "./old-tex.js";
