// manimlib/mobject/svg/old_tex_mobject.py. The pinned SVGMobject no longer
// synthesizes the SVG for this legacy class. Use the original body generator
// with the caller's outline provider and retain its glyph-count partition.
import { BLACK, DEFAULT_MOBJECT_COLOR } from "../../constants.js";
import { get_tex_mob_scale_factor } from "./outline-scale.js";
import { SVGMobject, type SVGOptions } from "./svg.js";
import { VGroup } from "../types/vector.js";
export type LegacyTexProvider = (
  content: string,
  preamble: string,
  signal?: AbortSignal,
  template?: string,
) => Promise<TextOutlines>;
import type { TextOutlines } from "./text.js";

type Input = string | readonly string[];
export interface LegacyTexOptions extends Omit<SVGOptions, "svg_string"> {
  font_size?: number;
  alignment?: string;
  math_mode?: boolean;
  organize_left_to_right?: boolean;
  template?: string;
  additional_preamble?: string;
  arg_separator?: string;
  isolate?: readonly string[];
  tex_to_color_map?: Readonly<Record<string, string>>;
}
export interface LegacyTexOutlines extends TextOutlines {
  parts?: ReadonlyMap<string, TextOutlines>;
}
function balance(tex: string) {
  let count = 0;
  // Fixed trip count and prepending reproduce the pin's indexing behavior.
  const length = tex.length;
  for (let i = 0; i < length; i++) {
    if (tex[i - 1] === "\\") continue;
    if (tex[i] === "{") count++;
    else if (tex[i] === "}") {
      if (count === 0) tex = "{" + tex;
      else count--;
    }
  }
  return tex + "}".repeat(count);
}
function modify(raw: string) {
  let s = raw.trim();
  if (
    ["\\over", "\\overline", "\\sqrt", "\\sqrt{"].includes(s) ||
    /(?:[_^]|dot)$/.test(s)
  )
    s += "{\\quad}";
  if (s === "\\overset") s += "{\\quad}{\\quad}";
  if (!s || s === "\\substack") s = "\\quad";
  if (s.startsWith("\\\\")) s = s.replaceAll("\\\\", "\\quad\\\\");
  s = balance(s);
  const count = (command: string) =>
    s
      .split(command)
      .slice(1)
      .filter((t) => t.length && "(){}[]|.\\".includes(t.charAt(0))).length;
  if (count("\\left") !== count("\\right"))
    s = s.replaceAll("\\left", "\\big").replaceAll("\\right", "\\big");
  return s.includes("\\begin{array}") !== s.includes("\\end{array}") ? "" : s;
}
function body(raw: string, math: boolean, alignment: string) {
  const expr = modify(raw);
  return (
    alignment +
    "\n" +
    (math ? "\\begin{align*}\n" + expr + "\n\\end{align*}" : expr)
  );
}
function split(input: Input, targets: readonly string[]) {
  const args = typeof input === "string" ? [input] : [...input];
  if (!targets.length) return args;
  if (targets.some((t) => !t)) throw new RangeError("Empty isolation string");
  const pat = new RegExp(
    "(" +
      targets.map((t) => t.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&")).join("|") +
      ")",
    "gu",
  );
  return args.flatMap((s) => s.split(pat).filter(Boolean));
}
function partsFor(input: Input, opts: LegacyTexOptions) {
  return split(input, [
    ...(opts.isolate ?? []),
    ...Object.keys(opts.tex_to_color_map ?? {}),
  ]);
}
export class SingleStringTex extends SVGMobject {
  protected override get default_height() {
    return undefined;
  }
  protected static readonly mathMode: boolean = true;
  protected static readonly partition: boolean = false;
  readonly tex_string: string;
  readonly font_size: number;
  readonly alignment: string;
  readonly math_mode: boolean;
  readonly organize_left_to_right: boolean;
  readonly template: string;
  readonly additional_preamble: string;
  constructor(
    input: Input,
    outlines: LegacyTexOutlines,
    options: LegacyTexOptions = {},
  ) {
    const {
      font_size = 48,
      alignment = "\\centering",
      math_mode = new.target.mathMode,
      organize_left_to_right = false,
      template = "",
      additional_preamble = "",
      arg_separator = "",
      isolate,
      tex_to_color_map,
      ...svg
    } = options;
    if (
      !new.target.partition &&
      (typeof input !== "string" ||
        isolate ||
        tex_to_color_map ||
        arg_separator)
    )
      throw new TypeError("Use OldTex for multipart expressions");
    super({
      fill_color: DEFAULT_MOBJECT_COLOR,
      fill_opacity: 1,
      stroke_width: 0,
      ...svg,
      svg_string: outlines.svg_string,
    });
    this.tex_string =
      typeof input === "string" ? input : input.join(arg_separator);
    this.font_size = font_size;
    this.math_mode = math_mode;
    this.alignment = alignment;
    this.template = template;
    this.additional_preamble = additional_preamble;
    this.organize_left_to_right = organize_left_to_right;
    if (svg.height == null) {
      if (!(
        outlines.reference_height > 0 &&
        Number.isFinite(outlines.reference_height)
      ))
        throw new RangeError("Invalid TeX calibration");
      this.scale(
        font_size *
          get_tex_mob_scale_factor(
            outlines.reference_height,
            outlines.font_size_for_unit_height,
          ),
      );
    }
    if (organize_left_to_right) this.organize_submobjects_left_to_right();
  }
  static async create<T extends SingleStringTex>(
    this: (new (
      input: Input,
      outlines: LegacyTexOutlines,
      options: LegacyTexOptions,
    ) => T) &
      typeof SingleStringTex,
    input: Input,
    provider: LegacyTexProvider,
    options: LegacyTexOptions = {},
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const snapshot = structuredClone(options),
      source = structuredClone(input);

    if (!this.partition && typeof source !== "string")
      throw new TypeError("SingleStringTex requires one string");
    const parts = this.partition
      ? partsFor(source, snapshot)
      : split(source, []);
    const math = snapshot.math_mode ?? this.mathMode;
    const full = parts.join(snapshot.arg_separator ?? "");
    const main = await provider(
      body(full, math, snapshot.alignment ?? "\\centering"),
      snapshot.additional_preamble ?? "",
      signal,
      snapshot.template,
    );
    signal?.throwIfAborted();
    const fragments = new Map<string, TextOutlines>();
    if (parts.length > 1) {
      for (const item of parts) {
        const part = item.trim();
        if (!part || fragments.has(part)) continue;
        fragments.set(
          part,
          await provider(body(part, math, "\\centering"), "", signal),
        );
        signal?.throwIfAborted();
      }
    }
    return new this(source, { ...main, parts: fragments }, snapshot);
  }
  get hash_seed() {
    return [
      this.constructor.name,
      this.svg_default,
      this.path_string_config,
      this.tex_string,
      this.alignment,
      this.math_mode,
      this.template,
      this.additional_preamble,
    ] as const;
  }
  async get_svg_string_by_content(
    content: string,
    provider: LegacyTexProvider,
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
  get_tex_file_body(tex_string: string) {
    return body(tex_string, this.math_mode, this.alignment);
  }
  get_modified_expression(tex_string: string) {
    return this.modify_special_strings(tex_string.trim());
  }
  modify_special_strings(tex: string) {
    return modify(tex);
  }
  balance_braces(tex: string) {
    return balance(tex);
  }
  get_tex() {
    return this.tex_string;
  }
  organize_submobjects_left_to_right() {
    return this.sort((p) => p[0]);
  }
}
export class OldTex extends SingleStringTex {
  protected static override readonly partition = true;
  readonly tex_strings: readonly string[];
  constructor(
    input: Input,
    outlines: LegacyTexOutlines,
    options: LegacyTexOptions = {},
  ) {
    const pieces = partsFor(input, options);
    super(pieces, outlines, options);
    this.tex_strings = pieces;
    this.break_up_by_substrings(pieces, outlines.parts);
    this.set_color_by_tex_to_color_map(options.tex_to_color_map ?? {});
    if (this.organize_left_to_right) this.organize_submobjects_left_to_right();
  }
  break_up_tex_strings(
    input: Input,
    substrings_to_isolate: readonly string[] = [],
  ) {
    return split(input, substrings_to_isolate);
  }
  break_up_by_substrings(
    parts: readonly string[],
    outlines?: ReadonlyMap<string, TextOutlines>,
  ) {
    if (parts.length === 1) {
      this.set_submobjects([this.copy()]);
      return this;
    }
    let offset = 0;
    const groups: SingleStringTex[] = [];
    for (const item of parts) {
      const tex = item.trim();
      if (!tex) continue;
      const fragment = outlines?.get(tex);
      if (!fragment)
        throw new Error("Missing isolated TeX outlines for " + tex);
      const group = new SingleStringTex(tex, fragment, {
        math_mode: this.math_mode,
      });
      const size = group.submobjects.length;
      if (!size) continue;
      group.set_submobjects(this.submobjects.slice(offset, offset + size));
      groups.push(group);
      offset += size;
    }
    this.set_submobjects(groups);
    return this;
  }
  get_parts_by_tex(tex: string, substring = true, case_sensitive = true) {
    const normalize = (s: string) => (case_sensitive ? s : s.toLowerCase());
    const target = normalize(tex);
    return new VGroup(
      ...this.submobjects.filter((m) => {
        if (!(m instanceof SingleStringTex)) return false;
        const source = normalize(m.get_tex());
        return substring ? source.includes(target) : source === target;
      }),
    );
  }
  get_part_by_tex(tex: string, substring = true, case_sensitive = true) {
    const first = this.get_parts_by_tex(tex, substring, case_sensitive)
      .submobjects[0];
    return first instanceof SingleStringTex ? first : null;
  }
  set_color_by_tex(
    tex: string,
    color: string,
    substring = true,
    case_sensitive = true,
  ) {
    this.get_parts_by_tex(tex, substring, case_sensitive).set_color(color);
    return this;
  }
  set_color_by_tex_to_color_map(
    map: Readonly<Record<string, string>>,
    substring = true,
    case_sensitive = true,
  ) {
    for (const [tex, color] of Object.entries(map))
      this.set_color_by_tex(tex, color, substring, case_sensitive);
    return this;
  }
  index_of_part(part: SingleStringTex | null, start = 0) {
    const index = part ? this.submobjects.indexOf(part, start) : -1;
    if (index < 0) throw new RangeError("TeX part not in expression");
    return index;
  }
  index_of_part_by_tex(
    tex: string,
    start = 0,
    substring = true,
    case_sensitive = true,
  ) {
    return this.index_of_part(
      this.get_part_by_tex(tex, substring, case_sensitive),
      start,
    );
  }
  slice_by_tex(
    start_tex: string | null = null,
    stop_tex: string | null = null,
    substring = true,
    case_sensitive = true,
  ) {
    const start =
      start_tex === null
        ? 0
        : this.index_of_part_by_tex(start_tex, 0, substring, case_sensitive);
    const stop =
      stop_tex === null
        ? undefined
        : this.index_of_part_by_tex(stop_tex, start, substring, case_sensitive);
    return new VGroup(...this.submobjects.slice(start, stop));
  }
  sort_alphabetically() {
    this.set_submobjects(
      [...this.submobjects].sort((a, b) => {
        if (!(a instanceof SingleStringTex && b instanceof SingleStringTex))
          throw new TypeError("Expected legacy TeX parts");
        return a.get_tex() < b.get_tex()
          ? -1
          : a.get_tex() > b.get_tex()
            ? 1
            : 0;
      }),
    );
  }
  set_bstroke(color = BLACK, width = 4) {
    return this.set_stroke(color, width, undefined, true);
  }
}
export class OldTexText extends OldTex {
  protected static override readonly mathMode = false;
}
