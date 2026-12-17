import {
  TexText,
  prepareTexOutlines,
  type TexOptions,
  type TexOutlineProvider,
} from "./tex.js";
import type { TextOutlines } from "./text.js";
import { DOWN, UP, LEFT, RIGHT, type Vec3 } from "../../utils/math.js";
import {
  DEFAULT_MOBJECT_COLOR,
  GREY_C,
  FRAME_WIDTH,
  MED_LARGE_BUFF,
  MED_SMALL_BUFF,
  SMALL_BUFF,
} from "../../constants.js";
import { Line, type LineOptions } from "../geometry.js";
import { VGroup, VMobject } from "../types/vector.js";

export interface BulletedListOptions extends Omit<TexOptions, "isolate"> {
  buff?: number;
  aligned_edge?: Vec3;
  numbered?: boolean;
}
function listLayout(
  items: readonly string[],
  {
    numbered = false,
    buff = MED_LARGE_BUFF,
    aligned_edge = LEFT,
    ...options
  }: BulletedListOptions,
) {
  const isolate = items.map((item) => "\\item " + item);
  const env = numbered ? "enumerate" : "itemize";
  const source = [
    "\\begin{" + env + "}",
    ...isolate,
    "\\end{" + env + "}",
  ].join("\n");
  return { source, tex: { ...options, isolate }, buff, aligned_edge };
}
export class BulletedList extends VGroup {
  constructor(
    items: readonly string[],
    outlines: TextOutlines,
    options: BulletedListOptions = {},
  ) {
    const { source, tex, buff, aligned_edge } = listLayout(items, options);
    const text = new TexText(source, outlines, tex);
    super(...tex.isolate.map((label) => text.select_part(label)));
    this.arrange(DOWN, true, buff, aligned_edge);
  }
  static async create(
    items: readonly string[],
    provider: TexOutlineProvider,
    options: BulletedListOptions = {},
    signal?: AbortSignal,
  ) {
    const labels = [...items],
      snapshot = structuredClone(options);
    const { source, tex } = listLayout(labels, snapshot);
    const outlines = await prepareTexOutlines(
      source,
      provider,
      tex,
      TexText.tex_environment,
      signal,
    );
    return new this(labels, outlines, snapshot);
  }
  fade_all_but(index: number, opacity = 0.25, scale_factor = 0.7) {
    if (!this.submobjects.length)
      throw new RangeError("Cannot fade an empty list");
    const parts = this.submobjects.map((part) => {
      const height = part.submobjects[0]?.get_height();
      if (!(part instanceof VMobject) || !height)
        throw new RangeError("List item needs a nonzero bullet");
      return { part, height };
    });
    const max = parts.reduce((h, p) => Math.max(h, p.height), 0);
    parts.forEach(({ part, height }, i) => {
      part.set_fill(undefined, i === index ? 1 : opacity);
      part.scale(
        ((i === index ? 1 : scale_factor) * max) / height,
        part.get_edge_center(LEFT),
      );
    });
  }
}

export class TexTextFromPresetString extends TexText {
  static readonly tex: string = "";
  static readonly default_color: string = DEFAULT_MOBJECT_COLOR;
  constructor(
    input: string | readonly string[],
    outlines: TextOutlines,
    options: TexOptions = {},
  ) {
    if (input !== new.target.tex)
      throw new TypeError("Use the preset TeX string or fromProvider()");
    super(input, outlines, {
      fill_color: new.target.default_color,
      ...options,
    });
  }
  static async fromProvider(
    provider: TexOutlineProvider,
    options: TexOptions = {},
    signal?: AbortSignal,
  ) {
    const snapshot = {
      fill_color: this.default_color,
      ...structuredClone(options),
    };
    const outlines = await prepareTexOutlines(
      this.tex,
      provider,
      snapshot,
      this.tex_environment,
      signal,
    );
    return new this(this.tex, outlines, snapshot);
  }
}

export interface TitleOptions extends TexOptions {
  include_underline?: boolean;
  underline_width?: number;
  match_underline_width_to_text?: boolean;
  underline_buff?: number;
  underline_style?: LineOptions;
}
function titleLayout({
  include_underline = true,
  underline_width = FRAME_WIDTH - 2,
  match_underline_width_to_text = false,
  underline_buff = SMALL_BUFF,
  underline_style = { stroke_width: 2, stroke_color: GREY_C },
  ...tex
}: TitleOptions) {
  return {
    include_underline,
    underline_width,
    match_underline_width_to_text,
    underline_buff,
    underline_style,
    tex: { font_size: 72, ...tex },
  };
}
export class Title extends TexText {
  readonly underline?: Line;
  constructor(
    input: string | readonly string[],
    outlines: TextOutlines,
    options: TitleOptions = {},
  ) {
    const o = titleLayout(options);
    super(input, outlines, o.tex);
    this.to_edge(UP, MED_SMALL_BUFF);
    if (o.include_underline) {
      const line = new Line(LEFT, RIGHT, o.underline_style).next_to(
        this,
        DOWN,
        o.underline_buff,
      );
      if (o.match_underline_width_to_text) line.match_width(this);
      else line.set_width(o.underline_width);
      this.add(line);
      this.underline = line;
    }
  }
  static override async create(
    input: string | readonly string[],
    provider: TexOutlineProvider,
    options: TitleOptions = {},
    signal?: AbortSignal,
  ) {
    const source = structuredClone(input),
      snapshot = structuredClone(options);
    const outlines = await prepareTexOutlines(
      source,
      provider,
      titleLayout(snapshot).tex,
      this.tex_environment,
      signal,
    );
    return new this(source, outlines, snapshot);
  }
}
