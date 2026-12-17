// manimlib/mobject/svg/brace.py
import {
  type Vec3,
  DOWN,
  UP,
  LEFT,
  RIGHT,
  UL,
  DL,
  DR,
  add,
  mul,
  sub,
  normalize,
} from "../../utils/math.js";
import {
  SMALL_BUFF,
  DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
} from "../../constants.js";
import type { Mobject } from "../mobject.js";
import type { Line } from "../geometry.js";
import { VMobject, VGroup } from "../types/vector.js";
import { nearestEven } from "../../utils/rounding.js";
import { Tex, type TexFactory } from "./tex.js";
import { AnimationGroup } from "../../animation/composition.js";
import { type Animation } from "../../animation/animation.js";
import { FadeIn } from "../../animation/fading.js";
import { GrowFromCenter } from "../../animation/growing.js";

export const BRACE_TEX = "\\underbrace{\\qquad}";
export interface BraceOptions {
  tex: TexFactory;
  direction?: Vec3;
  buff?: number;
  tex_string?: string;
}
export class Brace extends Tex {
  readonly tip_point_index: number;
  readonly tex: TexFactory;
  constructor(
    target: Mobject,
    {
      tex,
      direction = DOWN,
      buff = 0.2,
      tex_string = BRACE_TEX,
      ...rest
    }: BraceOptions,
  ) {
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported brace option");
    super(tex(tex_string));
    this.tex = tex;
    const angle = Math.PI - Math.atan2(direction[0], direction[1]);
    const oriented = target.copy().rotate_about_origin(-angle);
    const left = oriented.get_corner(DL),
      right = oriented.get_corner(DR);
    let min = Infinity,
      tip = -1;
    this.get_all_points().forEach((p, i) => {
      if (p[1] < min) {
        min = p[1];
        tip = i;
      }
    });
    if (tip < 0) throw new RangeError("Brace has no outlines");
    this.tip_point_index = tip;
    this.set_initial_width(right[0] - left[0]);
    this.shift(
      add(sub(left, this.get_corner(UL)), mul(DOWN, buff)),
    ).rotate_about_origin(angle);
  }
  set_initial_width(width: number) {
    const diff = width - this.get_width();
    if (diff <= 0) return this.set_width(width, true);
    for (const [i, j, v] of [
      [0, 1, RIGHT],
      [5, 4, LEFT],
    ] as const) {
      const tip = this.submobjects[i],
        bar = this.submobjects[j];
      if (!tip || !bar)
        throw new RangeError("Stretching requires six TeX brace pieces");
      bar.set_width(bar.get_width() + diff / 2, true, bar.get_edge_center(v));
      tip.shift(mul(v, -diff / 2));
    }
    return this;
  }
  get_tip() {
    const point = this.get_all_points()[this.tip_point_index];
    if (!point) throw new RangeError("Missing brace tip");
    return point;
  }
  get_direction() {
    return normalize(sub(this.get_tip(), this.get_center()));
  }
  put_at_tip(
    mob: Mobject,
    use_next_to = true,
    buff = DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
  ) {
    const dir = this.get_direction();
    if (use_next_to)
      mob.next_to(
        this.get_tip(),
        [nearestEven(dir[0]), nearestEven(dir[1]), nearestEven(dir[2])],
        buff,
      );
    else
      mob.move_to(this.get_tip()).shift(mul(dir, mob.get_width() / 2 + buff));
    return this;
  }
  get_text<T extends VMobject>(
    source: string,
    create: (s: string) => T,
    buff = SMALL_BUFF,
  ) {
    const m = create(source);
    this.put_at_tip(m, true, buff);
    return m;
  }
  override get_tex(): string;
  override get_tex(source: string, buff?: number): Tex;
  override get_tex(source?: string, buff = SMALL_BUFF) {
    if (source === undefined) return super.get_tex();
    return this.get_text(source, this.tex, buff);
  }
}
export class LineBrace extends Brace {
  constructor(line: Line, options: BraceOptions) {
    const angle = line.get_angle();
    super(line.copy().rotate(-angle), { direction: UP, ...options });
    this.rotate(angle, undefined, line.get_center());
  }
}
export interface BraceLabelOptions extends Omit<BraceOptions, "direction"> {
  brace_direction?: Vec3;
  label_scale?: number;
  label_buff?: number;
  label_constructor?: TexFactory;
}
type Subject = VMobject | readonly VMobject[];
function subject(obj: Subject) {
  return obj instanceof VMobject ? obj : new VGroup(...obj);
}
export class BraceLabel extends VMobject {
  readonly brace_direction: Vec3;
  readonly label_scale: number;
  readonly label_buff: number;
  readonly label_constructor: TexFactory;
  private readonly options: BraceOptions;
  get brace() {
    const b = this.submobjects[0];
    if (!(b instanceof Brace)) throw new TypeError("Missing brace");
    return b;
  }
  declare label: VMobject;
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    const label = result.submobjects[1];
    if (!(label instanceof VMobject)) throw new Error("Missing label");
    result.label = label;
    return result;
  }
  constructor(
    obj: Subject,
    text: string,
    {
      brace_direction = DOWN,
      label_scale = 1,
      label_buff = DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
      label_constructor,
      ...opts
    }: BraceLabelOptions,
  ) {
    super();
    this.brace_direction = brace_direction;
    this.label_scale = label_scale;
    this.label_buff = label_buff;
    this.label_constructor = label_constructor ?? opts.tex;
    this.options = { ...opts, direction: brace_direction };
    const brace = new Brace(subject(obj), this.options);
    const label = this.label_constructor(text).scale(label_scale);
    brace.put_at_tip(label, true, label_buff);
    this.label = label;
    this.add(brace, label);
  }
  creation_anim(
    label_anim: (m: VMobject) => Animation = (m) => new FadeIn(m),
    brace_anim: (m: Brace) => Animation = (m) => new GrowFromCenter(m),
  ) {
    return new AnimationGroup([brace_anim(this.brace), label_anim(this.label)]);
  }
  shift_brace(obj: Subject) {
    const brace = new Brace(subject(obj), this.options);
    brace.put_at_tip(this.label);
    return this.replace_submobject(0, brace);
  }
  change_label(text: string) {
    const label = this.label_constructor(text).scale(this.label_scale);
    this.brace.put_at_tip(label);
    this.label = label;
    return this.replace_submobject(1, label);
  }
  change_brace_label(obj: Subject, text: string) {
    return this.shift_brace(obj).change_label(text);
  }
}
export class BraceText extends BraceLabel {
  constructor(
    obj: Subject,
    text: string,
    options: BraceLabelOptions & { label_constructor: TexFactory },
  ) {
    super(obj, text, options);
  }
}
