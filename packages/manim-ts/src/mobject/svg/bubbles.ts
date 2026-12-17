// manimlib/mobject/svg/drawings.py. PathKit is supplied via installPathOps.
import { pythonRandom } from "../../utils/random.js";
import { Mobject } from "../mobject.js";
import { VMobject, VGroup } from "../types/vector.js";
import { SVGMobject } from "./svg.js";
import { Rectangle, Circle, Polygon } from "../geometry.js";
import { SurroundingRectangle } from "../shape-matchers.js";
import { Union } from "../boolean-ops.js";
import {
  add,
  sub,
  mul,
  get_norm,
  LEFT,
  UP,
  DOWN,
  DL,
  DR,
  UL,
  UR,
  type Vec3,
} from "../../utils/math.js";
import {
  BLACK,
  WHITE,
  GREEN_SCREEN,
  MED_LARGE_BUFF,
  MED_SMALL_BUFF,
  SMALL_BUFF,
} from "../../constants.js";
type Pair = readonly [number, number];
export interface BubbleOptions {
  buff?: number;
  filler_shape?: Pair;
  pin_point?: Mobject;
  direction?: Vec3;
  add_content?: boolean;
  fill_color?: string;
  fill_opacity?: number;
  stroke_color?: string;
  stroke_width?: number;
  svg_string?: string;
  textFactory?: (text: string) => VMobject;
}
type Content = string | VMobject | null;
function between(a: Vec3, b: Vec3, t: number) {
  return add(mul(a, 1 - t), mul(b, t));
}
export class Bubble extends VGroup {
  static readonly file_name: string = "Bubbles_speech.svg";
  readonly bubble_center_adjustment_factor = 0.125;
  direction: Vec3;
  content: VMobject;
  readonly body: VMobject;
  constructor(
    content: Content = null,
    protected readonly bubbleOptions: BubbleOptions = {},
  ) {
    super();
    const {
      buff = 1,
      filler_shape: [width, height] = [3, 2],
      direction = LEFT,
      fill_color = BLACK,
      fill_opacity = 0.8,
      stroke_color = WHITE,
      stroke_width = 3,
      add_content = true,
      pin_point,
    } = bubbleOptions;
    this.direction = direction;
    this.content =
      typeof content === "string"
        ? this.text(content)
        : (content ??
          new Rectangle({ width, height, fill_opacity: 0, stroke_width: 0 }));
    this.body = this.get_body(this.content, direction, buff);
    this.body
      .set_fill(fill_color, fill_opacity)
      .set_stroke(stroke_color, stroke_width);
    this.add(this.body);
    if (add_content) this.add(this.content);
    if (pin_point) this.pin_to(pin_point);
  }
  private text(source: string) {
    if (!this.bubbleOptions.textFactory)
      throw new Error("String bubbles require a prepared textFactory");
    return this.bubbleOptions.textFactory(source);
  }
  get_body(content: VMobject, direction: Vec3, buff: number): VMobject {
    const svg_string = this.bubbleOptions.svg_string;
    if (!svg_string)
      throw new Error("Supply svg_string for an asset-backed bubble");
    const body = new SVGMobject({ svg_string });
    if (direction[0] > 0) body.flip();
    const h = content.get_height();
    body
      .set_shape(content.get_width() + Math.min(buff, h), 1.35 * (h + buff))
      .move_to(content);
    return body.shift(
      mul(DOWN, this.bubble_center_adjustment_factor * body.get_height()),
    );
  }
  get_tip() {
    return this.get_corner(add(DOWN, this.direction));
  }
  get_bubble_center() {
    return add(
      this.get_center(),
      mul(UP, this.bubble_center_adjustment_factor * this.get_height()),
    );
  }
  move_tip_to(point: Vec3) {
    return this.shift(sub(point, this.get_tip()));
  }
  override flip(axis: Vec3 = UP, about?: Vec3, only_body = true) {
    super.flip(axis, about);
    if (only_body) this.content.flip(axis);
    if (Math.abs(axis[1]) > 0) this.direction = mul(this.direction, -1);
    return this;
  }
  pin_to(mobject: Mobject, auto_flip = false) {
    const center = mobject.get_center();
    if (auto_flip && Math.sign(center[0]) !== Math.sign(this.direction[0]))
      this.flip();
    return this.move_tip_to(
      mobject.get_bounding_box_point(sub(UP, this.direction)),
    );
  }
  position_mobject_inside<T extends Mobject>(m: T, buff = MED_LARGE_BUFF) {
    m.set_max_width(this.body.get_width() - 2 * buff);
    m.set_max_height(this.body.get_height() / 1.5 - 2 * buff);
    m.shift(sub(this.get_bubble_center(), m.get_center()));
    return m;
  }
  add_content(m: VMobject) {
    // The pinned method changes the content reference but not membership.
    this.content = this.position_mobject_inside(m);
    return this.content;
  }
  write(text: string) {
    this.add_content(this.text(text));
    return this;
  }
  resize_to_content(buff = 1) {
    this.body.match_points(this.get_body(this.content, this.direction, buff));
  }
  override clear() {
    return this.remove(this.content);
  }
}
export interface SpeechBubbleOptions extends BubbleOptions {
  stem_height_to_bubble_height?: number;
  stem_top_x_props?: Pair;
}
export class SpeechBubble extends Bubble {
  constructor(content: Content = null, options: SpeechBubbleOptions = {}) {
    super(content, { buff: MED_SMALL_BUFF, filler_shape: [2, 1], ...options });
  }
  get stem_height_to_bubble_height() {
    const o: SpeechBubbleOptions = this.bubbleOptions;
    return o.stem_height_to_bubble_height ?? 0.5;
  }
  get stem_top_x_props(): Pair {
    const o: SpeechBubbleOptions = this.bubbleOptions;
    return o.stem_top_x_props ?? [0.2, 0.3];
  }
  override get_body(content: VMobject, direction: Vec3, buff: number) {
    const rect = new SurroundingRectangle(content, { buff }).round_corners();
    const a = rect.get_corner(DL),
      b = rect.get_corner(DR),
      [lo, hi] = this.stem_top_x_props;
    const tip = add(
      a,
      mul(DOWN, this.stem_height_to_bubble_height * rect.get_height()),
    );
    const triangle = new Polygon([between(a, b, lo), between(a, b, hi), tip]);
    const body = new Union(rect, triangle).insert_n_curves(20);
    return direction[0] > 0 ? body.flip() : body;
  }
}

export interface ThoughtBubbleOptions extends BubbleOptions {
  bulge_radius?: number;
  bulge_overlap?: number;
  noise_factor?: number;
  circle_radii?: readonly number[];
  random?: () => number;
}
export class ThoughtBubble extends Bubble {
  constructor(content: Content = null, options: ThoughtBubbleOptions = {}) {
    super(content, { buff: SMALL_BUFF, filler_shape: [2, 1], ...options });
  }
  private get config(): ThoughtBubbleOptions {
    return this.bubbleOptions;
  }
  get bulge_radius() {
    return this.config.bulge_radius ?? 0.35;
  }
  get bulge_overlap() {
    return this.config.bulge_overlap ?? 0.25;
  }
  get noise_factor() {
    return this.config.noise_factor ?? 0.1;
  }
  get circle_radii() {
    return this.config.circle_radii ?? [0.1, 0.15, 0.2];
  }
  override get_body(content: VMobject, direction: Vec3, buff: number) {
    const rect = new SurroundingRectangle(content, { buff });
    const radius = this.bulge_radius,
      step = (1 - this.bulge_overlap) * 2 * radius,
      nf = this.noise_factor;
    const random = this.config.random ?? pythonRandom;
    if (!Number.isFinite(step) || step <= 0 || radius <= 0)
      throw new RangeError("Expected positive bulge radius and spacing");
    const corners = [DL, UL, UR, DR].map((v) => rect.get_corner(v));
    const points: Vec3[] = [];
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4];
      if (!b) throw new RangeError("Missing corner");
      const n = Math.floor(get_norm(sub(a, b)) / step) + 1;
      if (!Number.isSafeInteger(n) || points.length + n > 4096)
        throw new RangeError("Thought bubble exceeds 4096 bulges");
      for (let j = 0; j < n; j++)
        points.push(
          between(
            a,
            b,
            j / Math.max(1, n - 1) + nf * (step / n) * (random() - 0.5),
          ),
        );
    });
    const cloud = new Union([
      rect,
      ...points.map((p) =>
        new Circle({ radius: radius * (1 + nf * random()) }).move_to(p),
      ),
    ]).set_stroke(WHITE, 2);
    const radii = this.circle_radii,
      first = radii[0];
    const circles = new VGroup(
      ...radii.map((radius) => new Circle({ radius })),
    );
    const second = circles.submobjects[1];
    if (first === undefined || !second)
      throw new RangeError("Expected at least two thought circles");
    const gap = 0.25 * first;
    circles.arrange(UR, true, gap);
    second.shift(mul(DR, gap));
    circles.next_to(cloud, DOWN, 4 * gap, LEFT).set_stroke(WHITE, 2);
    const body = new VGroup(...circles.submobjects, cloud);
    return direction[0] > 0 ? body.flip() : body;
  }
}
export class OldSpeechBubble extends Bubble {
  static override readonly file_name = "Bubbles_speech.svg";
}
export class DoubleSpeechBubble extends Bubble {
  static override readonly file_name = "Bubbles_double_speech.svg";
}
export class OldThoughtBubble extends Bubble {
  static override readonly file_name = "Bubbles_thought.svg";
  override get_body(content: VMobject, direction: Vec3, buff: number) {
    return super.get_body(content, direction, buff).sort((p) => p[1]);
  }
  make_green_screen() {
    const last = this.body.submobjects.at(-1);
    if (!(last instanceof VMobject))
      throw new RangeError("Missing green screen path");
    last.set_fill(GREEN_SCREEN, 1);
    return this;
  }
}
