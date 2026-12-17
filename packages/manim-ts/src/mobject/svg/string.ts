import {
  markupCommand,
  plainCommands,
  escapeMarkup,
  matchingReplacement,
  type MarkupCommand,
} from "./markup.js";
import type { TextRun } from "./text.js";
type StringCommand = LabelCommand<TextRun> & { text: string };
import { parseLabels, type LabelCommand } from "./string-labels.js";
import { glyphAssignment } from "./glyph-assignment.js";
import { SVGMobject, type SVGOptions } from "./svg.js";
import { VGroup, VMobject } from "../types/vector.js";

export type Span = readonly [number, number];
type RangeSelector = readonly [number | null, number | null];
type SingleSelector = string | RegExp | RangeSelector;
export type Selector = SingleSelector | readonly SingleSelector[];

function range(value: unknown): value is RangeSelector {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => n === null || Number.isSafeInteger(n))
  );
}
// Python str.isspace includes information separators but not the BOM.
function whitespace(c: string) {
  return /[\p{White_Space}\u001c-\u001f]/u.test(c);
}

export function findSpans(source: string, selector: Selector): Span[] {
  const offsets = new Map<number, number>();
  let units = 0,
    count = 0;
  offsets.set(0, 0);
  for (const c of source) {
    units += c.length;
    offsets.set(units, ++count);
  }
  const index = (n: number | null, fallback: number) =>
    n === null ? fallback : n < 0 ? Math.max(0, count + n) : Math.min(count, n);
  const result: Span[] = [];
  const selectors =
    typeof selector === "string" ||
    selector instanceof RegExp ||
    range(selector)
      ? [selector]
      : selector;
  for (const sel of selectors) {
    if (range(sel)) {
      const a = index(sel[0], 0),
        b = index(sel[1], count);
      if (a <= b) result.push([a, b]);
      continue;
    }
    if (typeof sel !== "string" && !(sel instanceof RegExp))
      throw new TypeError("Invalid selector");
    if (sel instanceof RegExp && sel.sticky)
      throw new TypeError("Sticky selector unsupported");
    const re =
      typeof sel === "string"
        ? new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gu")
        : new RegExp(
            sel.source,
            sel.flags +
              (sel.global ? "" : "g") +
              (/[uv]/.test(sel.flags) ? "" : "u"),
          );
    for (const match of source.matchAll(re)) {
      const a = offsets.get(match.index),
        b = offsets.get(match.index + match[0].length);
      if (a === undefined || b === undefined)
        throw new RangeError("Selector splits a Unicode character");
      result.push([a, b]);
    }
  }
  return result;
}

/** Source coordinates count Unicode code points, never UTF-16 units or glyphs. */
function asGlyph(value: unknown) {
  if (!(value instanceof VMobject))
    throw new TypeError("Expected a vector glyph");
  return value;
}
export abstract class StringMobject<Provider = unknown> extends SVGMobject {
  static parse = parseLabels;
  // Default to escaped plain text. MarkupText supplies tag parsing; Tex
  // overrides the command grammar, escaping and surrounding label syntax.
  static get_command_matches(source: string): StringCommand[] {
    return plainCommands(source);
  }
  static replace_for_content(command: StringCommand) {
    if ("kind" in command && command.kind === "tag") return "";
    return escapeMarkup(command.text);
  }
  static replace_for_matching(command: StringCommand) {
    return "kind" in command
      ? matchingReplacement(command as MarkupCommand)
      : command.flag === 0
        ? command.text
        : "";
  }
  static get_attr_dict_from_command_pair(
    open: StringCommand,
    _close: StringCommand,
  ): TextRun | undefined {
    return open.attributes && { ...open.attributes };
  }
  static get_command_string(
    attrs: TextRun,
    end: boolean,
    label: string | null,
  ) {
    return markupCommand(attrs, end, label);
  }
  static get_command_flag(command: LabelCommand<unknown>) {
    return command.flag;
  }
  abstract get_content(is_labelled: boolean): string;
  abstract get_content_prefix_and_suffix(
    is_labelled: boolean,
  ): readonly [string, string];
  abstract get_configured_items(): readonly (readonly [Span, unknown])[];
  abstract get_svg_string_by_content(
    content: string,
    provider: Provider,
    signal?: AbortSignal,
  ): Promise<string>;
  readonly labels: readonly number[];
  readonly labelled_spans: readonly Span[];
  readonly use_labelled_svg: boolean;
  readonly labelled_submobs?: readonly VMobject[];
  readonly unlabelled_submobs?: readonly VMobject[];
  private readonly labelSource: string;
  protected constructor(
    public string: string,
    options: SVGOptions | StringMobject,
    spans: readonly Span[],
    painted?: string,
  ) {
    super(
      options instanceof StringMobject
        ? options
        : { ...options, svg_string: painted ?? options.svg_string },
    );
    if (options instanceof StringMobject) {
      this.use_labelled_svg = options.use_labelled_svg;
      this.labelSource = options.labelSource;
      this.labelled_spans = options.labelled_spans;
      this.labels = options.labels;
      this.labelled_submobs = options.labelled_submobs?.map((g) => g.copy());
      if (options.unlabelled_submobs)
        this.unlabelled_submobs = this.submobjects.map(asGlyph);
      this.draw_fills_together();
      return;
    }
    this.use_labelled_svg = painted === undefined;
    this.labelSource = options.svg_string;
    this.labelled_spans = Object.freeze(
      spans.map((span) => Object.freeze(span)),
    );
    const glyphs = this.submobjects.map(asGlyph);
    if (this.use_labelled_svg) this.assign_labels_by_color(glyphs);
    else {
      const labels = new SVGMobject({
        ...options,
        height: null,
        should_center: true,
      });
      const labelled = labels.submobjects.map(asGlyph);
      labels.clear();
      this.assign_labels_by_color(labelled);
      this.rearrange_submobjects_by_positions(labelled, glyphs);
      this.labelled_submobs = labelled;
      this.unlabelled_submobs = glyphs;
      const matched = labelled.length === glyphs.length;
      if (!matched)
        console.warn("Cannot align labelled SVG glyphs; using label zero");
      glyphs.forEach((g, i) => {
        g.label = matched ? labelled[i]?.label : 0;
      });
    }
    this.labels = Object.freeze(
      glyphs.map((g) => (typeof g.label === "number" ? g.label : 0)),
    );
    this.draw_fills_together();
  }
  get_svg_string(is_labelled = false) {
    return is_labelled || this.use_labelled_svg
      ? this.labelSource
      : this.svg_string;
  }
  assign_labels_by_color(glyphs: readonly VMobject[]) {
    const count = this.labelled_spans.length;
    const unknown = new Set<string>();
    for (const glyph of glyphs) {
      const color = glyph.get_fill_color();
      const n = count === 1 ? 0 : Number.parseInt(color.slice(1), 16);
      if (!Number.isInteger(n) || n >= count) {
        unknown.add(color);
        glyph.label = 0;
      } else glyph.label = n;
    }
    if (unknown.size)
      console.warn(
        "Unrecognizable SVG label colors; using label zero:",
        [...unknown].slice(0, 16),
      );
  }
  rearrange_submobjects_by_positions(
    labelled: VMobject[],
    unlabelled: readonly VMobject[],
  ) {
    if (!labelled.length) return;
    if (!unlabelled.length) {
      labelled.length = 0;
      return;
    }
    const source = new VGroup(...labelled),
      target = new VGroup(...unlabelled);
    try {
      source.replace(target);
      const indices = glyphAssignment(
        unlabelled.map((g) => g.get_center()),
        labelled.map((g) => g.get_center()),
      );
      const ordered = indices.map((i) => asGlyph(labelled[i]));
      labelled.length = ordered.length;
      ordered.forEach((g, i) => {
        labelled[i] = g;
      });
    } finally {
      source.clear();
      target.clear();
    }
  }
  protected override get default_height() {
    return undefined;
  }
  get_string() {
    return this.string;
  }
  static span_contains(outer: Span, inner: Span) {
    return outer[0] <= inner[0] && outer[1] >= inner[1];
  }
  find_spans_by_selector(selector: Selector) {
    return findSpans(this.string, selector);
  }
  get_symbol_substrings() {
    return Array.from(this.string).filter((c) => !whitespace(c));
  }
  substr_to_path_count(substr: string) {
    return Array.from(substr).filter((c) => !whitespace(c)).length;
  }
  /** Preserve upstream fallback even when shaping merges adjacent characters. */
  private unisolatedIndices(pattern: string | RegExp) {
    const chars = Array.from(this.string);
    const parts: number[][] = [];
    // For the plain count, non-overlapping matches let us consume each gap once.
    // Overrides may not be additive (e.g. macro expansion), so keep the full prefix there.
    const additive =
      this.substr_to_path_count ===
      StringMobject.prototype.substr_to_path_count;
    let previous = 0,
      consumed = 0;
    for (const [a, b] of this.find_spans_by_selector(pattern)) {
      const start =
        consumed + this.substr_to_path_count(chars.slice(previous, a).join(""));
      const end = start + this.substr_to_path_count(chars.slice(a, b).join(""));
      if (additive) {
        previous = b;
        consumed = end;
      }
      parts.push(
        Array.from(
          {
            length: Math.max(0, Math.min(end, this.submobjects.length) - start),
          },
          (_, i) => start + i,
        ),
      );
    }
    return parts;
  }
  private span(label: number) {
    const s = this.labelled_spans[label];
    if (!s) throw new RangeError("Invalid label");
    return s;
  }
  get_submob_indices_list_by_span(span: Span) {
    return this.labels.flatMap((label, i) =>
      StringMobject.span_contains(span, this.span(label)) ? [i] : [],
    );
  }
  get_specified_part_items(): [string, number[]][] {
    const chars = Array.from(this.string);
    return this.labelled_spans
      .slice(1)
      .map((s) => [
        chars.slice(...s).join(""),
        this.get_submob_indices_list_by_span(s),
      ]);
  }
  get_specified_substrings() {
    const chars = Array.from(this.string);
    return [
      ...new Set(
        this.labelled_spans.slice(1).map((s) => chars.slice(...s).join("")),
      ),
    ];
  }
  protected matching_characters() {
    return Array.from(this.string);
  }
  get_group_part_items(): [string, number[]][] {
    const chars = this.matching_characters();
    const runs: { label: number; indices: number[] }[] = [];
    this.labels.forEach((label, i) => {
      const last = runs.at(-1);
      if (last?.label === label) last.indices.push(i);
      else runs.push({ label, indices: [i] });
    });
    return runs.map(({ label, indices }, i) => {
      const prev = runs[i - 1],
        next = runs[i + 1],
        here = this.span(label);
      const a =
        prev && !StringMobject.span_contains(this.span(prev.label), here)
          ? this.span(prev.label)[1]
          : here[0];
      const b =
        next && !StringMobject.span_contains(this.span(next.label), here)
          ? this.span(next.label)[0]
          : here[1];
      return [
        chars
          .slice(a, b)
          .filter((c) => !whitespace(c))
          .join(""),
        indices,
      ];
    });
  }
  get_submob_indices_lists_by_selector(selector: Selector) {
    return this.find_spans_by_selector(selector)
      .map((s) => this.get_submob_indices_list_by_span(s))
      .filter((indices) => indices.length > 0);
  }
  private glyph(index: number) {
    const glyph = this.submobjects[index];
    if (!(glyph instanceof VMobject))
      throw new RangeError("Invalid glyph index");
    return glyph;
  }
  build_parts_from_indices_lists(lists: readonly (readonly number[])[]) {
    return new VGroup(
      ...lists.map(
        (indices) => new VGroup(...indices.map((i) => this.glyph(i))),
      ),
    );
  }
  build_groups() {
    return this.build_parts_from_indices_lists(
      this.get_group_part_items().map(([, indices]) => indices),
    );
  }
  select_unisolated_substring(pattern: string | RegExp) {
    return this.build_parts_from_indices_lists(this.unisolatedIndices(pattern));
  }
  private selectedIndices(selector: Selector) {
    if (
      selector instanceof RegExp ||
      (typeof selector === "string" &&
        !this.get_specified_substrings().includes(selector))
    )
      return this.unisolatedIndices(selector);
    return this.get_submob_indices_lists_by_selector(selector);
  }
  select_parts(selector: Selector) {
    return this.build_parts_from_indices_lists(this.selectedIndices(selector));
  }
  select_part(selector: Selector, index = 0) {
    if (!Number.isSafeInteger(index))
      throw new RangeError("Invalid part index");
    const indices = this.selectedIndices(selector).at(index);
    if (!indices) throw new RangeError("No matching part");
    return new VGroup(...indices.map((i) => this.glyph(i)));
  }
  set_parts_color(selector: Selector, color: string) {
    for (const indices of this.selectedIndices(selector))
      for (const i of indices) this.glyph(i).set_color(color);
    return this;
  }
  set_parts_color_by_dict(colors: Readonly<Record<string, string>>) {
    for (const [selector, color] of Object.entries(colors))
      this.set_parts_color(selector, color);
    return this;
  }
}
