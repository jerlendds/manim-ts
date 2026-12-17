// Adapted from manimlib/mobject/interactive.py.
import {
  type Vec3,
  ORIGIN,
  LEFT,
  RIGHT,
  DOWN,
  UP,
  UL,
  DL,
  sub,
  mul,
  dot,
} from "../utils/math.js";
import { ValueTracker } from "./value-tracker.js";
import { Mobject, Group, type Style } from "./mobject.js";
import { VGroup, VMobject } from "./types/vector.js";
import {
  Line,
  Circle,
  Rectangle,
  RoundedRectangle,
  Square,
} from "./geometry.js";
import {
  BLUE,
  RED,
  GREEN,
  BLACK,
  WHITE,
  GREY_A,
  GREY_C,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  MED_LARGE_BUFF,
  MED_SMALL_BUFF,
  SMALL_BUFF,
  DEFAULT_MOBJECT_COLOR,
} from "../constants.js";
import { Keys, Mods } from "../event-keys.js";
import { type EventPayload, EventType } from "../event_handler/event-type.js";
import { rgb_to_hex } from "../utils/color.js";

type Drag = EventPayload[EventType.MouseDragEvent];
type RectStyle = ConstructorParameters<typeof Rectangle>[0];
type LineStyle = ConstructorParameters<typeof Line>[2];
export class MotionMobject extends Mobject {
  constructor(
    readonly mobject: Mobject,
    options: Style = {},
  ) {
    super(options);
    this.add(mobject);
    mobject.add_mouse_drag_listner((m, e) => this.mob_on_mouse_drag(m, e));
  }
  override is_changing() {
    return true;
  }
  mob_on_mouse_drag(m: Mobject, event: Drag) {
    m.move_to(event.point);
    return false;
  }
}
export class Button extends Mobject {
  constructor(
    readonly mobject: Mobject,
    readonly on_click: (m: Mobject) => void,
    options: Style = {},
  ) {
    super(options);
    this.add(mobject);
    mobject.add_mouse_press_listner((m) => this.mob_on_mouse_press(m));
  }
  mob_on_mouse_press(m: Mobject) {
    this.on_click(m);
    return false;
  }
}
// Numeric controls use the same channel as any other tracker. Text and
// toggle state have a discrete representation instead.
export abstract class ControlMobject<
  T extends number | string | boolean,
> extends ValueTracker<number, T, T> {
  protected static override readonly initialization = "manual" as const;
  private discrete?: string | boolean;
  constructor(value: T, ...objects: Mobject[]) {
    super(typeof value === "number" ? value : 0);
    if (typeof value !== "number") this.discrete = value;
    this.initialize_mobject();
    this.add(...objects).fix_in_frame();
  }
  override is_changing() {
    return true;
  }
  abstract assert_value(value: T): void;
  abstract set_value_anim(value: T): void;
  override get_value(): T;
  override get_value(): number | string | boolean {
    return this.discrete ?? super.get_value();
  }
  override increment_value(delta: number) {
    const value = this.get_value();
    if (typeof value !== "number" || typeof delta !== "number")
      throw new TypeError("Numeric control and increment required");
    this.set_value((value + delta) as T);
  }
  override set_value(value: T) {
    this.assert_value(value);
    this.set_value_anim(value);
    if (typeof value === "number") this.value[0] = value;
    else this.discrete = value;
    return this;
  }
  private compatible(other: Mobject): other is ControlMobject<T> {
    return (
      other instanceof ControlMobject &&
      other.constructor === this.constructor &&
      typeof other.get_value() === typeof this.get_value()
    );
  }
  protected override copy_data(other: Mobject) {
    if (!this.compatible(other)) throw new TypeError("Control state mismatch");
    super.copy_data(other);
    this.discrete = other.discrete;
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../utils/math.js").PathFunction,
  ) {
    if (!this.compatible(a) || !this.compatible(b))
      throw new TypeError("Control endpoints required");
    super.interpolate(a, b, t, path_func);
    this.discrete = t < 0.5 ? a.discrete : b.discrete;
    return this;
  }
}
abstract class Toggle extends ControlMobject<boolean> {
  constructor(
    value: boolean,
    readonly box: Rectangle,
    ...parts: Mobject[]
  ) {
    super(value, box, ...parts);
    this.add_mouse_press_listner(() => this.on_mouse_press());
  }
  assert_value(value: boolean) {
    if (typeof value !== "boolean") throw new TypeError("Boolean required");
  }
  toggle_value() {
    this.set_value(!this.get_value());
  }
  on_mouse_press() {
    this.toggle_value();
    return false;
  }
}
export class EnableDisableButton extends Toggle {
  readonly enable_color: string;
  readonly disable_color: string;
  constructor(
    value = true,
    {
      rect_kwargs,
      enable_color = GREEN,
      disable_color = RED,
    }: {
      rect_kwargs?: RectStyle;
      enable_color?: string;
      disable_color?: string;
    } = {},
  ) {
    super(
      value,
      new Rectangle(
        rect_kwargs ?? { width: 0.5, height: 0.5, fill_opacity: 1 },
      ),
    );
    this.enable_color = enable_color;
    this.disable_color = disable_color;
  }
  set_value_anim(value: boolean) {
    this.box.set_fill(value ? this.enable_color : this.disable_color);
  }
}
interface CheckboxOptions {
  rect_kwargs?: RectStyle;
  checkmark_kwargs?: LineStyle;
  cross_kwargs?: LineStyle;
  box_content_buff?: number;
}
function mark(box: Rectangle, checked: boolean, options: LineStyle) {
  const pair = checked
    ? new VGroup(
        new Line([-2, 0.5, 0], [-1, -1, 0], options),
        new Line([-1, -1, 0], [1, 1, 0], options),
      )
    : new VGroup(
        new Line([-1, 1, 0], [1, -1, 0], options),
        new Line([1, 1, 0], [-1, -1, 0], options),
      );
  return pair
    .stretch_to_fit_width(box.get_width())
    .stretch_to_fit_height(box.get_height())
    .scale(0.5)
    .move_to(box);
}
export class Checkbox extends Toggle {
  readonly box_content: VGroup;
  readonly checkmark_kwargs: LineStyle;
  readonly cross_kwargs: LineStyle;
  readonly box_content_buff: number;
  constructor(
    value = true,
    {
      rect_kwargs,
      checkmark_kwargs = { stroke_color: GREEN, stroke_width: 6 },
      cross_kwargs = { stroke_color: RED, stroke_width: 6 },
      box_content_buff = SMALL_BUFF,
    }: CheckboxOptions = {},
  ) {
    const box = new Rectangle(
      rect_kwargs ?? { width: 0.5, height: 0.5, fill_opacity: 0 },
    );
    const content = mark(box, value, value ? checkmark_kwargs : cross_kwargs);
    super(value, box, content);
    this.box_content = content;
    this.checkmark_kwargs = checkmark_kwargs;
    this.cross_kwargs = cross_kwargs;
    this.box_content_buff = box_content_buff;
  }
  get_checkmark() {
    return mark(this.box, true, this.checkmark_kwargs);
  }
  get_cross() {
    return mark(this.box, false, this.cross_kwargs);
  }
  set_value_anim(value: boolean) {
    this.box_content.become(value ? this.get_checkmark() : this.get_cross());
  }
}
export interface SliderOptions {
  min_value?: number;
  max_value?: number;
  step?: number;
  rounded_rect_kwargs?: ConstructorParameters<typeof RoundedRectangle>[0];
  circle_kwargs?: ConstructorParameters<typeof Circle>[0];
}
export class LinearNumberSlider extends ControlMobject<number> {
  readonly bar: RoundedRectangle;
  readonly slider: Circle;
  readonly slider_axis: Line;
  readonly min_value: number;
  readonly max_value: number;
  readonly step: number;
  constructor(
    value = 0,
    {
      min_value = -10,
      max_value = 10,
      step = 1,
      rounded_rect_kwargs = { height: 0.075, width: 2, corner_radius: 0.0375 },
      circle_kwargs = {
        radius: 0.1,
        stroke_color: GREY_A,
        fill_color: GREY_A,
        fill_opacity: 1,
      },
      ...rest
    }: SliderOptions = {},
  ) {
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported slider option");
    if (!(max_value > min_value && step > 0))
      throw new RangeError("Invalid slider interval");
    const bar = new RoundedRectangle(rounded_rect_kwargs),
      slider = new Circle(circle_kwargs);
    const axis = new Line(
      bar.get_edge_center(LEFT),
      bar.get_edge_center(RIGHT),
    ).set_opacity(0);
    slider.move_to(axis);
    super(value, bar, slider, axis);
    this.min_value = min_value;
    this.max_value = max_value;
    this.step = step;
    this.bar = bar;
    this.slider = slider;
    this.slider_axis = axis;
    slider.add_mouse_drag_listner((m, e) => this.slider_on_mouse_drag(m, e));
  }
  assert_value(value: number) {
    if (!(value >= this.min_value && value <= this.max_value))
      throw new RangeError("Slider value outside interval");
  }
  set_value_anim(value: number) {
    this.slider.move_to(
      this.slider_axis.point_from_proportion(
        (value - this.min_value) / (this.max_value - this.min_value),
      ),
    );
  }
  slider_on_mouse_drag(_m: Mobject, event: Drag) {
    this.set_value(this.get_value_from_point(event.point));
    return false;
  }
  get_value_from_point(point: Vec3) {
    const a = this.slider_axis.get_start(),
      v = sub(this.slider_axis.get_end(), a);
    const denom = dot(v, v);
    if (!denom) throw new RangeError("Collapsed slider");
    const t = Math.max(0, Math.min(1, dot(sub(point, a), v) / denom));
    const value = this.min_value + t * (this.max_value - this.min_value);
    return (
      this.min_value +
      Math.trunc((value - this.min_value) / this.step) * this.step
    );
  }
}
export interface ColorSliderOptions {
  sliders_kwargs?: Omit<SliderOptions, "min_value" | "max_value" | "step">;
  rect_kwargs?: RectStyle;
  background_grid_kwargs?: {
    colors: readonly string[];
    single_square_len: number;
  };
  sliders_buff?: number;
  default_rgb_value?: number;
  default_a_value?: number;
}
export class ColorSliders extends Group {
  readonly r_slider: LinearNumberSlider;
  readonly g_slider: LinearNumberSlider;
  readonly b_slider: LinearNumberSlider;
  readonly a_slider: LinearNumberSlider;
  readonly sliders: Group;
  readonly selected_color_box: Rectangle;
  readonly background: VGroup;
  readonly background_grid_kwargs: {
    colors: readonly string[];
    single_square_len: number;
  };
  constructor({
    sliders_kwargs,
    rect_kwargs = { width: 2, height: 0.5, stroke_opacity: 1 },
    background_grid_kwargs = {
      colors: [GREY_A, GREY_C],
      single_square_len: 0.1,
    },
    sliders_buff = MED_LARGE_BUFF,
    default_rgb_value = 255,
    default_a_value = 1,
  }: ColorSliderOptions = {}) {
    super();
    this.background_grid_kwargs = background_grid_kwargs;
    this.selected_color_box = new Rectangle(rect_kwargs);
    this.background = this.get_background();
    const rgb = () =>
      new LinearNumberSlider(default_rgb_value, {
        ...sliders_kwargs,
        min_value: 0,
        max_value: 255,
      });
    this.r_slider = rgb();
    this.g_slider = rgb();
    this.b_slider = rgb();
    this.a_slider = new LinearNumberSlider(default_a_value, {
      ...sliders_kwargs,
      min_value: 0,
      max_value: 1,
      step: 0.04,
    });
    this.sliders = new Group(
      this.r_slider,
      this.g_slider,
      this.b_slider,
      this.a_slider,
    ).arrange(DOWN, true, sliders_buff);
    this.r_slider.slider.set_color(RED);
    this.g_slider.slider.set_color(GREEN);
    this.b_slider.slider.set_color(BLUE);
    this.a_slider.slider.set_color_by_gradient(BLACK, WHITE);
    this.selected_color_box.add_updater((m) => {
      if (m instanceof Rectangle)
        m.set_fill(this.get_picked_color(), this.get_picked_opacity());
    });
    this.add(
      new Group(this.background, this.selected_color_box).fix_in_frame(),
      this.sliders,
    ).arrange(DOWN);
  }
  get_background() {
    const { colors, single_square_len: s } = this.background_grid_kwargs;
    const w = this.selected_color_box.get_width(),
      h = this.selected_color_box.get_height();
    const rows = Math.trunc(h / s),
      n = Math.trunc(w / s),
      cols = n % 2 === 0 ? n + 1 : n;
    if (!colors.length || rows * cols > 16384 || !(s > 0))
      throw new RangeError("Invalid checkerboard");
    const grid = new Square({ side_length: s }).get_grid(rows, cols, {
      buff: 0,
    });
    if (!(grid instanceof VGroup)) throw new TypeError("Expected square grid");
    grid
      .stretch_to_fit_width(w)
      .stretch_to_fit_height(h)
      .move_to(this.selected_color_box);
    grid.submobjects.forEach((m, i) => {
      if (m instanceof VMobject)
        m.set_stroke(undefined, 0, 0).set_fill(colors[i % colors.length], 1);
    });
    return grid;
  }
  set_value(r: number, g: number, b: number, a: number) {
    this.r_slider.set_value(r);
    this.g_slider.set_value(g);
    this.b_slider.set_value(b);
    this.a_slider.set_value(a);
  }
  get_value() {
    return [
      this.r_slider.get_value() / 255,
      this.g_slider.get_value() / 255,
      this.b_slider.get_value() / 255,
      this.a_slider.get_value(),
    ] as const;
  }
  get_picked_color() {
    const [r, g, b] = this.get_value();
    return rgb_to_hex([r, g, b]);
  }
  get_picked_opacity() {
    return this.get_value()[3];
  }
}
export interface TextboxOptions {
  text_factory: (text: string) => VMobject;
  box_kwargs?: RectStyle;
  text_buff?: number;
  isInitiallyActive?: boolean;
  active_color?: string;
  deactive_color?: string;
}
export class Textbox extends ControlMobject<string> {
  readonly box: Rectangle;
  text: VMobject;
  isActive: boolean;
  readonly active_color: string;
  readonly deactive_color: string;
  readonly text_buff: number;
  private readonly factory: (text: string) => VMobject;
  constructor(
    value: string,
    {
      text_factory,
      box_kwargs = {
        width: 2,
        height: 1,
        fill_color: DEFAULT_MOBJECT_COLOR,
        fill_opacity: 1,
      },
      text_buff = MED_SMALL_BUFF,
      isInitiallyActive = false,
      active_color = BLUE,
      deactive_color = RED,
    }: TextboxOptions,
  ) {
    const box = new Rectangle(box_kwargs);
    super(value, box);
    this.box = box;
    this.text_buff = text_buff;
    this.isActive = isInitiallyActive;
    this.active_color = active_color;
    this.deactive_color = deactive_color;
    this.factory = text_factory;
    this.text = this.makeText(value);
    this.add(this.text);
    this.active_anim(this.isActive);
    box.add_mouse_press_listner(() => this.box_on_mouse_press());
    this.add_key_press_listner((m, e) => this.on_key_press(m, e));
  }
  assert_value(value: string) {
    if (typeof value !== "string") throw new TypeError("Textbox requires text");
  }
  set_value_anim(value: string) {
    this.update_text(value);
  }
  private makeText(value: string) {
    const m = this.factory(value);
    return m
      .set_max_width(this.box.get_width() - 2 * this.text_buff)
      .add_updater((t) => t.move_to(this.box))
      .fix_in_frame();
  }
  update_text(value: string) {
    const next = this.makeText(value);
    this.replace_submobject(1, next);
    this.text = next;
  }
  active_anim(active: boolean) {
    this.box.set_stroke(active ? this.active_color : this.deactive_color);
  }
  box_on_mouse_press() {
    this.isActive = !this.isActive;
    this.active_anim(this.isActive);
    return false;
  }
  on_key_press(
    _m: Mobject,
    { symbol, modifiers }: EventPayload[EventType.KeyPressEvent],
  ) {
    if (!this.isActive) return;
    const char = String.fromCodePoint(symbol);
    let value = this.get_value();
    if (/^[\p{L}\p{N}]$/u.test(char))
      value += modifiers & Mods.SHIFT ? char.toUpperCase() : char.toLowerCase();
    else if (symbol === Keys.SPACE || symbol === Keys.TAB) value += char;
    else if (symbol === Keys.BACKSPACE)
      value = Array.from(value).slice(0, -1).join("");
    this.set_value(value);
    return false;
  }
}
export class ControlPanel extends Group {
  readonly panel: Rectangle;
  readonly panel_opener_rect: Rectangle;
  readonly panel_opener: Group;
  readonly controls: Group;
  constructor(
    controls: readonly Mobject[],
    readonly panel_info_text: VMobject,
    options: { panel_kwargs?: RectStyle; opener_kwargs?: RectStyle } = {},
  ) {
    super();
    this.panel = new Rectangle(
      options.panel_kwargs ?? {
        width: FRAME_WIDTH / 4,
        height: FRAME_HEIGHT + MED_SMALL_BUFF,
        fill_color: GREY_C,
        fill_opacity: 1,
        stroke_width: 0,
      },
    );
    this.panel.to_corner(UL, 0).shift(mul(UP, this.panel.get_height()));
    this.panel_opener_rect = new Rectangle(
      options.opener_kwargs ?? {
        width: FRAME_WIDTH / 8,
        height: 0.5,
        fill_color: GREY_C,
        fill_opacity: 1,
      },
    );
    panel_info_text.move_to(this.panel_opener_rect);
    this.panel_opener = new Group(
      this.panel_opener_rect,
      panel_info_text,
    ).next_to(this.panel, DOWN, undefined, DOWN);
    this.controls = new Group(...controls)
      .arrange(DOWN, false, undefined, ORIGIN)
      .move_to(this.panel);
    this.add(this.panel, this.panel_opener, this.controls);
    this.move_panel_and_controls_to_panel_opener();
    this.fix_in_frame();
    this.panel.add_mouse_scroll_listner((m, e) =>
      this.panel_on_mouse_scroll(m, e),
    );
    this.panel_opener.add_mouse_drag_listner((m, e) =>
      this.panel_opener_on_mouse_drag(m, e),
    );
  }
  move_panel_and_controls_to_panel_opener() {
    this.panel.next_to(this.panel_opener_rect, UP, 0);
    const x = this.controls.get_x();
    this.controls.next_to(this.panel_opener_rect, UP, MED_SMALL_BUFF).set_x(x);
  }
  add_controls(...controls: Mobject[]) {
    this.controls.add(...controls);
    this.move_panel_and_controls_to_panel_opener();
  }
  remove_controls(...controls: Mobject[]) {
    this.controls.remove(...controls);
    this.move_panel_and_controls_to_panel_opener();
  }
  private place(corner: Vec3) {
    const x = this.panel_opener.get_x();
    this.panel_opener.to_corner(corner, 0).set_x(x);
    this.move_panel_and_controls_to_panel_opener();
    return this;
  }
  open_panel() {
    return this.place(DL);
  }
  close_panel() {
    return this.place(UL);
  }
  panel_opener_on_mouse_drag(_m: Mobject, event: Drag) {
    this.panel_opener.set_y(event.point[1]);
    this.move_panel_and_controls_to_panel_opener();
    return false;
  }
  panel_on_mouse_scroll(
    _m: Mobject,
    { offset }: EventPayload[EventType.MouseScrollEvent],
  ) {
    this.controls.set_y(this.controls.get_y() + 10 * offset[1]);
    return false;
  }
}
