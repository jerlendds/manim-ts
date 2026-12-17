import { nearestEven } from "../../utils/rounding.js";
import { get_text_mob_scale_factor } from "./outline-scale.js";
import { color_to_hex } from "../../utils/color.js";

import {
  markupCommand,
  markupBody,
  parseMarkup,
  plainCommands,
  type MarkupCommand,
  escapeMarkup,
  unescapeMarkup,
} from "./markup.js";
import { defaults } from "../../defaults.js";
import {
  StringMobject,
  findSpans,
  type Span,
  type Selector,
} from "./string.js";

export interface TextStyle {
  font?: string;
  font_size?: number;
  slant?: "NORMAL" | "ITALIC" | "OBLIQUE";
  weight?: "NORMAL" | "BOLD" | "LIGHT" | "HEAVY";
  disable_ligatures?: boolean;
  line_spacing_height?: number;
}
type TextMap = Readonly<Record<string, string>>;
export interface TextRun {
  readonly [key: string]: string | undefined;
  readonly font_family?: string;
  readonly font_style?: string;
  readonly font_weight?: string;
}
export interface TextOptions extends TextStyle {
  /** A scene's text settings, overridden by explicit text options. */
  text_config?: Partial<ReturnType<typeof defaults>["text"]>;
  text2gradient?: Readonly<Record<string, readonly string[]>>;
  t2g?: Readonly<Record<string, readonly string[]>>;
  use_labelled_svg?: boolean;
  height?: number | null;
  gradient?: readonly string[];
  lsh?: number;
  global_config?: TextRun;
  local_configs?: Readonly<Record<string, TextRun>>;
  alignment?: string;
  justify?: boolean;
  indent?: number;
  line_width?: number | null;
  t2f?: TextMap;
  t2w?: TextMap;
  t2s?: TextMap;
  text2font?: TextMap;
  text2weight?: TextMap;
  text2slant?: TextMap;
  isolate?: Selector;
  protect?: Selector;
  t2c?: Readonly<Record<string, string>>;
  text2color?: Readonly<Record<string, string>>;
  fill_color?: string | null;
  stroke_color?: string | null;
  stroke_width?: number;
  fill_border_width?: number;
  base_color?: string;
  color?: string;
}
export interface TextOutlines {
  svg_string: string;
  /** Height of the backend's default 48pt zero, measured from the actual path. */
  reference_height: number;
  /** Provider-specific calibration; omit to use the bundled configuration. */
  font_size_for_unit_height?: number;
  painted_svg_string?: string;
}
export { get_text_mob_scale_factor };
export type TextOutlineProvider = (
  text: string,
  style: Readonly<Required<TextStyle>> & {
    readonly labelled_spans: readonly Span[];
    readonly runs: readonly TextRun[];
    readonly layout?: {
      justify: boolean;
      indent: number;
      alignment: string;
      line_width?: number | null;
    };
    readonly preserve_colors?: boolean;
    readonly use_labelled_svg?: boolean;
    readonly base_color?: string;
  },
  signal?: AbortSignal,
) => Promise<TextOutlines>;

export type MarkupLayout = NonNullable<
  Parameters<TextOutlineProvider>[1]["layout"]
>;
export type MarkupSVGProvider = (
  content: string,
  layout: Readonly<MarkupLayout>,
  signal?: AbortSignal,
) => Promise<string>;

function styleOf({
  font,
  font_size = 48,
  slant = "NORMAL",
  weight = "NORMAL",
  disable_ligatures = true,
  line_spacing_height,
  lsh,
  alignment,
  justify,
  indent,
  line_width,
  global_config,
  use_labelled_svg,
  local_configs,
  gradient,
  height,
  fill_color,
  stroke_color,
  stroke_width,
  fill_border_width,
  base_color,
  isolate,
  protect,
  t2c,
  text2color,
  t2f,
  t2w,
  t2s,
  text_config,
  t2g,
  text2gradient,
  text2font,
  text2weight,
  text2slant,
  color,
  ...other
}: TextOptions): Required<TextStyle> {
  const spacing = line_spacing_height || lsh || 0.6;
  if (Object.keys(other).length) throw new TypeError("Unsupported Text option");
  if (
    !Number.isFinite(font_size) ||
    font_size <= 0 ||
    !Number.isFinite(spacing) ||
    spacing <= -1 ||
    (height != null && (!Number.isFinite(height) || height <= 0))
  )
    throw new RangeError("Invalid text dimensions");
  return {
    font: font || text_config?.font || defaults().text.font,
    font_size,
    slant,
    weight,
    disable_ligatures,
    line_spacing_height: spacing,
  };
}

function choose(short?: TextMap, long?: TextMap): TextMap {
  return long && Object.keys(long).length ? long : (short ?? {});
}
function colorsOf(o: TextOptions) {
  return choose(o.t2c, o.text2color);
}
// MarkupText consumes isolate but does not pass it to StringMobject at this pin.
// Plain-text commands are escaped single code points, with no bracket nesting.
function textSpans(
  text: string,
  options: TextOptions,
  plain: boolean,
  parseLabels = StringMobject.parse,
) {
  const markup = plain ? undefined : parseMarkup(text);
  const spans: Span[] = [[0, Array.from(text).length]];
  const runs: TextRun[] = [options.global_config ?? {}];
  const maps = [
    ["foreground", colorsOf(options)],
    ["font_family", choose(options.t2f, options.text2font)],
    ["font_style", choose(options.t2s, options.text2slant)],
    ["font_weight", choose(options.t2w, options.text2weight)],
  ] as const;
  const configured: [Span, TextRun][] = [];
  function add(span: Span, run: TextRun) {
    if (configured.length >= 4096)
      throw new RangeError("Text span budget exceeded");
    configured.push([span, run]);
  }
  for (const [key, map] of maps)
    for (const [selector, value] of Object.entries(map))
      for (const span of findSpans(text, selector)) add(span, { [key]: value });
  for (const [selector, run] of Object.entries(options.local_configs ?? {}))
    for (const span of findSpans(text, selector)) add(span, run);
  const labels = parseLabels(
    configured,
    [],
    findSpans(text, options.protect ?? []),
    markup?.commands ?? [],
    {},
    4096,
  );
  for (const [span, run] of labels) {
    spans.push(span);
    runs.push(run);
  }
  if (
    options.line_width != null &&
    (!Number.isFinite(options.line_width) || options.line_width <= 0)
  )
    throw new RangeError("Invalid line width");
  if (!Number.isFinite(options.indent ?? 0))
    throw new RangeError("Invalid indent");
  const align = (
    options.alignment ||
    options.text_config?.alignment ||
    defaults().text.alignment
  ).toLowerCase();
  if (!["left", "right", "center"].includes(align))
    throw new TypeError("Invalid Pango alignment");
  const layout = {
    alignment: align,
    justify: options.justify ?? false,
    indent: options.indent ?? 0,
    line_width: options.line_width,
  };
  const labelled_spans = markup
    ? spans.map(([a, b]): Span => [
        markup.boundaries.get(a) ?? 0,
        markup.boundaries.get(b) ?? 0,
      ])
    : spans;
  return {
    configured,
    sourceSpans: spans,
    visible: markup?.visible ?? text,
    request: {
      labelled_spans,
      runs,
      layout,
      preserve_colors: !plain && options.fill_color === null,
      use_labelled_svg: options.use_labelled_svg ?? plain,
      base_color: color_to_hex(options.base_color ?? "#FFFFFF"),
    },
  };
}

/** Pango markup. Shape before scene execution, or supply previously shaped outlines. */
export class MarkupText extends StringMobject<MarkupSVGProvider> {
  protected static readonly plain: boolean = false;

  static override get_command_matches(source: string) {
    return this.plain ? plainCommands(source) : parseMarkup(source).commands;
  }

  static override replace_for_content(command: MarkupCommand) {
    if (command.kind === "tag") return "";
    return command.kind === "character"
      ? escapeMarkup(command.text)
      : command.text;
  }
  private readonly shaping: ReturnType<typeof textSpans>["request"];
  readonly base_color: string;
  content: string;
  async get_svg_string_by_content(
    content: string,
    provider: MarkupSVGProvider,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    this.content = content;
    const svg = await provider(content, { ...this.shaping.layout }, signal);
    signal?.throwIfAborted();
    return svg;
  }
  get_content_prefix_and_suffix(
    is_labelled: boolean,
  ): readonly [string, string] {
    const attrs = {
      foreground: this.base_color,
      font_family: this.font,
      font_style: this.slant,
      font_weight: this.weight,
      font_size: String(nearestEven(this.font_size * 1024)),
      line_height: String((1 + (this.lsh || 0.6)) * 0.6),
      ...(this.disable_ligatures
        ? { font_features: "liga=0,dlig=0,clig=0,hlig=0" }
        : {}),
      ...this.global_config,
    };
    return [
      markupCommand(attrs, false, is_labelled ? "#000000" : null),
      "</span>",
    ];
  }
  get_content(is_labelled: boolean) {
    const [prefix, suffix] = this.get_content_prefix_and_suffix(is_labelled);
    return (
      prefix +
      markupBody(
        this.visible_text,
        this.shaping.labelled_spans,
        this.shaping.runs,
        is_labelled,
      ) +
      suffix
    );
  }
  static escape_markup_char = escapeMarkup;
  static unescape_markup_char = unescapeMarkup;
  private readonly configured: [Span, TextRun][];
  get_configured_items() {
    return structuredClone(this.configured);
  }
  protected override matching_characters() {
    if (this.visible_text === this.string) return super.matching_characters();
    const result = Array.from(this.string);
    for (const command of MarkupText.get_command_matches(this.string)) {
      result.fill("", ...command.span);
      result[command.span[0]] = MarkupText.replace_for_matching(command);
    }
    return result;
  }
  readonly visible_text: string;
  readonly alignment: string;
  readonly justify: boolean;
  readonly indent: number;
  readonly line_width?: number | null;
  readonly lsh?: number;
  readonly t2c: TextMap;
  readonly t2f: TextMap;
  readonly t2s: TextMap;
  readonly t2w: TextMap;
  readonly t2g: Readonly<Record<string, readonly string[]>>;
  readonly global_config: TextRun;
  readonly local_configs: Readonly<Record<string, TextRun>>;
  readonly slant: string;
  readonly weight: string;
  readonly font: string;
  readonly font_size: number;
  readonly disable_ligatures: boolean;
  constructor(
    readonly text: string,
    outlines: TextOutlines,
    options: TextOptions = {},
  ) {
    const style = styleOf(options);
    const prepared = textSpans(
      text,
      options,
      new.target.plain,
      new.target.parse,
    );

    if (
      !Number.isFinite(outlines.reference_height) ||
      outlines.reference_height <= 0
    )
      throw new RangeError("Invalid text calibration");
    if (
      options.use_labelled_svg === false &&
      outlines.painted_svg_string === undefined
    )
      throw new Error(
        "Unlabelled text requires painted_svg_string from the shaping provider",
      );
    const painted = prepared.request.use_labelled_svg
      ? undefined
      : outlines.painted_svg_string;
    super(
      text,
      {
        svg_string: outlines.svg_string,
        height: options.height,

        stroke_color: options.stroke_color ?? "#FFFFFF",
        stroke_width: options.stroke_width ?? 0,
        path_string_config: { use_simple_quadratic_approx: new.target.plain },
      },
      prepared.sourceSpans,
      painted,
    );
    this.set_fill(
      options.fill_color === null && painted !== undefined
        ? undefined
        : (options.fill_color ?? "#FFFFFF"),
      undefined,
      options.fill_border_width ?? 0.5,
    );
    this.configured = structuredClone(prepared.configured);
    this.shaping = structuredClone(prepared.request);
    this.base_color = prepared.request.base_color;
    this.visible_text = prepared.visible;
    this.alignment = prepared.request.layout.alignment.toUpperCase();
    this.justify = prepared.request.layout.justify;
    this.indent = prepared.request.layout.indent;
    this.line_width = prepared.request.layout.line_width;
    this.lsh = options.line_spacing_height || options.lsh;
    this.t2c = colorsOf(options);
    this.t2f = choose(options.t2f, options.text2font);
    this.t2s = choose(options.t2s, options.text2slant);
    this.t2w = choose(options.t2w, options.text2weight);
    this.t2g =
      options.text2gradient && Object.keys(options.text2gradient).length
        ? options.text2gradient
        : (options.t2g ?? {});
    this.global_config = options.global_config ?? {};
    this.local_configs = options.local_configs ?? {};
    if (Object.keys(this.t2g).length)
      console.warn(
        "Manim cannot parse SVG text gradients; use set_color_by_gradient instead.",
      );
    this.slant = style.slant;
    this.weight = style.weight;
    if (prepared.request.preserve_colors && painted === undefined) {
      const runs = prepared.request.runs;
      for (let label = runs.length - 1; label >= 0; label--) {
        const run = runs[label],
          span = this.labelled_spans[label];
        const color =
          run?.foreground ??
          run?.fgcolor ??
          run?.color ??
          (label === 0 ? (options.base_color ?? "#FFFFFF") : undefined);
        if (color && span)
          for (const i of this.get_submob_indices_list_by_span(span))
            this.submobjects[i]?.set_color(color);
      }
    }
    if (options.gradient?.length)
      this.set_submobject_colors_by_gradient(...options.gradient);
    this.set_parts_color_by_dict(this.t2c);
    this.font = style.font;
    this.font_size = style.font_size;
    this.disable_ligatures = style.disable_ligatures;
    this.content = this.get_content(true);
    if (options.height == null)
      this.scale(
        get_text_mob_scale_factor(
          outlines.reference_height,
          options.text_config?.font_size_for_unit_height ??
            outlines.font_size_for_unit_height,
        ),
      );
  }
  static async create(
    text: string,
    provider: TextOutlineProvider,
    options: TextOptions = {},
    signal?: AbortSignal,
  ) {
    const snapshot = structuredClone(options);
    signal?.throwIfAborted();
    const prepared = textSpans(text, snapshot, this.plain, this.parse);
    const outlines = await provider(
      prepared.visible,
      { ...styleOf(snapshot), ...prepared.request },
      signal,
    );
    signal?.throwIfAborted();
    return new this(text, outlines, snapshot);
  }
  get_parts_by_text(selector: Selector) {
    return this.select_parts(selector);
  }
  get_part_by_text(selector: Selector, index = 0) {
    return this.select_part(selector, index);
  }
  set_color_by_text(selector: Selector, color: string) {
    return this.set_parts_color(selector, color);
  }
  set_color_by_text_to_color_map(colors: Readonly<Record<string, string>>) {
    return this.set_parts_color_by_dict(colors);
  }
  get_text() {
    return this.get_string();
  }
}

export class Text extends MarkupText {
  protected static override readonly plain = true;
}

export type CodeHighlighter = (
  source: string,
  language: string,
  style: string,
  signal?: AbortSignal,
) => Promise<string>;
export interface CodeOptions extends TextOptions {
  language?: string;
  code_style?: string;
}
const codeDefaults = {
  font: "Consolas",
  font_size: 24,
  lsh: 1,
  fill_color: null,
  stroke_color: null,
};
/** The synchronous constructor accepts prepared Pango markup, not executable source. */
export class Code extends MarkupText {
  constructor(
    markup: string,
    outlines: TextOutlines,
    options: TextOptions = {},
  ) {
    super(markup, outlines, { ...codeDefaults, ...options });
  }
  static override async create(
    markup: string,
    provider: TextOutlineProvider,
    options: TextOptions = {},
    signal?: AbortSignal,
  ): Promise<Code> {
    const snapshot = { ...codeDefaults, ...structuredClone(options) };
    const prepared = textSpans(markup, snapshot, false, this.parse);
    signal?.throwIfAborted();
    const outlines = await provider(
      prepared.visible,
      { ...styleOf(snapshot), ...prepared.request },
      signal,
    );
    signal?.throwIfAborted();
    return new this(markup, outlines, snapshot);
  }
  static async fromSource(
    source: string,
    highlighter: CodeHighlighter,
    provider: TextOutlineProvider,
    {
      language = "python",
      code_style = "monokai",
      ...options
    }: CodeOptions = {},
    signal?: AbortSignal,
  ) {
    const snapshot = structuredClone(options);
    signal?.throwIfAborted();
    const markup = await highlighter(source, language, code_style, signal);
    return this.create(
      markup.replace(/<\/?tt>/g, ""),
      provider,
      snapshot,
      signal,
    );
  }
}

export type { MarkupCommand } from "./markup.js";
