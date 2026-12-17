// Port of manimlib/scene/interactive_scene.py. The editor uses the same
// simulation clock, family identities and draw ordering as an ordinary Scene.
import { Camera, type Frame } from "../camera/camera.js";
import { Scene, SceneState } from "./scene.js";
import { Mobject, Group } from "../mobject/mobject.js";
import { DotCloud } from "../mobject/types/dot-cloud.js";
import { VMobject, VGroup } from "../mobject/types/vector.js";
import { Rectangle, Square } from "../mobject/geometry.js";
import { DecimalNumber, type DecimalGlyphs } from "../mobject/numbers.js";
import { FadeIn } from "../animation/fading.js";
import { EVENT_DISPATCHER } from "../event_handler/event-dispatcher.js";
import { Keys, Mods } from "../event-keys.js";
import {
  add,
  mul,
  sub,
  get_norm,
  ORIGIN,
  LEFT,
  RIGHT,
  DOWN,
  UP,
  UL,
  UR,
  DL,
  DR,
  DEG,
  type Vec3,
} from "../utils/math.js";
import {
  WHITE,
  GREY_A,
  GREY_C,
  GREY_E,
  MANIM_COLORS,
  FRAME_WIDTH,
  FRAME_HEIGHT,
  SMALL_BUFF,
} from "../constants.js";
import { color_gradient } from "../utils/color.js";

export class VHighlight extends VGroup {
  constructor(
    source: VMobject,
    {
      n_layers = 5,
      color_bounds = [GREY_C, GREY_E],
      max_stroke_addition = 5,
    }: {
      n_layers?: number;
      color_bounds?: readonly string[];
      max_stroke_addition?: number;
    } = {},
  ) {
    if (!Number.isSafeInteger(n_layers) || n_layers < 0 || n_layers > 1024)
      throw new RangeError("Invalid highlight layer count");
    const colors = color_gradient(color_bounds, n_layers);
    const layers = Array.from({ length: n_layers }, (_, i) => {
      const layer = source.copy().set_fill(undefined, 0);
      for (const part of layer.family_members_with_points()) {
        if (!(part instanceof VMobject))
          throw new TypeError("Expected vector highlight member");
        part.set_stroke(
          colors[i],
          part.get_stroke_width() + ((i + 1) * max_stroke_addition) / n_layers,
        );
      }
      return layer;
    });
    super(...layers.reverse());
  }
}
class SelectionBox extends Rectangle {
  fixed_corner: Vec3 = ORIGIN;
}
class Highlights extends Group {
  tracked_mobjects: Mobject[] = [];
}
export interface EditorOptions {
  glyphs?: DecimalGlyphs;
  text?: (source: string) => Mobject;
  tex?: (source: string) => Mobject;
  clipboard?: { read(): string; write(value: string): void };
}
function pressed(char: string) {
  return EVENT_DISPATCHER.is_key_pressed(char.charCodeAt(0));
}
function tuple(point: Vec3) {
  return "(" + point.map((x) => x.toFixed(2)).join(", ") + ")";
}
export class InteractiveScene extends Scene {
  selection = new Group();
  selection_nudge_size = 0.05;
  select_top_level_mobs = true;
  is_selecting = false;
  is_grabbing = false;
  private highlight?: Highlights;
  private rectangle?: SelectionBox;
  private cursor?: VGroup;
  private palette?: VGroup;
  // Direct editor users may access tools before run(); never dispatch a
  // subclass factory during the base constructor.
  get selection_highlight() {
    return (this.highlight ??= this.get_selection_highlight());
  }
  get selection_rectangle() {
    return (this.rectangle ??= this.get_selection_rectangle());
  }
  get crosshair() {
    return (this.cursor ??= this.get_crosshair());
  }
  get color_palette() {
    return (this.palette ??= this.get_color_palette());
  }
  readonly unselectables: Mobject[] = [this.selection, this.frame];
  selection_search_set: Mobject[] = [];
  private info?: VGroup;
  private clipboardText = "";
  private mouse_to_selection: Vec3 = ORIGIN;
  private resize?: {
    pivot: Vec3;
    reference: Vec3;
    width: number;
    height: number;
  };
  constructor(
    camera?: Camera,
    fps?: number,
    emit?: (frame: Frame, time: number) => void,
    private readonly options: EditorOptions = {},
  ) {
    super(camera, fps, emit);
  }
  private toolsInitialized = false;
  override setup(): void | Promise<void> {
    if (this.toolsInitialized) {
      for (const tool of [
        this.highlight,
        this.rectangle,
        this.cursor,
        this.info,
        this.palette,
      ])
        if (tool) this.remove(tool);
      this.selection = new Group();
      this.highlight =
        this.rectangle =
        this.cursor =
        this.info =
        this.palette =
          undefined;
      this.resize = undefined;
    }
    this.toolsInitialized = true;
    const tools = [
      this.selection,
      this.selection_highlight,
      this.selection_rectangle,
      this.crosshair,
    ];
    if (
      this.options.glyphs ||
      this.get_information_label !==
        InteractiveScene.prototype.get_information_label
    )
      tools.push(this.information_label);
    void this.color_palette;
    this.unselectables.splice(
      0,
      this.unselectables.length,
      ...tools,
      this.frame,
    );
    this.select_top_level_mobs = true;
    this.regenerate_selection_search_set();
    this.is_selecting = this.is_grabbing = false;
    this.add(this.selection_highlight);
  }
  get_selection_rectangle() {
    const rect = new SelectionBox({
      stroke_color: WHITE,
      stroke_width: 1,
    }).fix_in_frame();
    rect.add_updater((m) => {
      if (m instanceof SelectionBox) this.update_selection_rectangle(m);
    });
    return rect;
  }
  update_selection_rectangle(rect = this.selection_rectangle) {
    const a = rect.fixed_corner,
      b = this.frame.to_fixed_frame_point(this.mouse_point.get_center());
    return rect.set_points_as_corners([
      a,
      [b[0], a[1], 0],
      b,
      [a[0], b[1], 0],
      a,
    ]);
  }
  get_selection_highlight() {
    return new Highlights().add_updater((m) => {
      if (m instanceof Highlights) this.update_selection_highlight(m);
    });
  }
  update_selection_highlight(highlight = this.selection_highlight) {
    const selected = this.selection.submobjects;
    if (
      selected.length === highlight.tracked_mobjects.length &&
      selected.every((m) => highlight.tracked_mobjects.includes(m))
    )
      return;
    highlight.tracked_mobjects = selected.slice();
    highlight.set_submobjects(selected.map((m) => this.get_highlight(m)));
    const index = this.mobjects.findIndex((root) =>
      root.get_family().some((m) => selected.includes(m)),
    );
    const old = this.mobjects.indexOf(highlight);
    if (index >= 0 && old >= 0) {
      this.mobjects.splice(old, 1);
      this.mobjects.splice(index - 1, 0, highlight);
    }
  }
  get_crosshair() {
    return new VGroup(
      new VMobject().set_points([LEFT, ORIGIN, RIGHT]),
      new VMobject().set_points([UP, ORIGIN, DOWN]),
    )
      .set_width(0.2)
      .set_stroke(GREY_A, [3, 0, 3])
      .set_animating_status(true)
      .fix_in_frame();
  }
  get_color_palette() {
    return new VGroup(
      ...MANIM_COLORS.map(
        (fill_color) =>
          new Square({ fill_color, fill_opacity: 1, side_length: 1 }),
      ),
    )
      .set_stroke(undefined, 0)
      .arrange(RIGHT, true, 0.5)
      .set_width(FRAME_WIDTH - 0.5)
      .to_edge(DOWN, SMALL_BUFF)
      .fix_in_frame();
  }
  get_information_label() {
    const glyphs = this.options.glyphs;
    if (!glyphs)
      throw new Error(
        "Interactive information labels require prepared decimal glyphs",
      );
    const label = (n: number) =>
      new DecimalNumber(0, glyphs, {
        font_size: 24,
        color: GREY_C,
        num_decimal_places: n,
      });
    const coords = new VGroup(label(3), label(3), label(3));
    coords.add_updater((group) => {
      this.mouse_point.get_location().forEach((v, i) => {
        const digit = group.submobjects[i];
        if (digit instanceof DecimalNumber) digit.set_value(v);
      });
      group
        .arrange(RIGHT, true, group.get_height())
        .to_corner(DR, SMALL_BUFF)
        .fix_in_frame();
    });
    const time = label(1).to_corner(DL, SMALL_BUFF).fix_in_frame();
    time.add_updater((m, dt) => {
      if (m instanceof DecimalNumber) m.increment_value(dt);
    });
    return new VGroup(coords, time);
  }
  get information_label() {
    if (!this.info) {
      this.info = this.get_information_label();
      this.unselectables.push(this.info);
    }
    return this.info;
  }
  override get_state() {
    return new SceneState(this, [
      this.selection_highlight,
      this.selection_rectangle,
      this.crosshair,
    ]);
  }
  override restore_state(state: SceneState) {
    super.restore_state(state);
    this.mobjects.unshift(this.selection_highlight);
    this.regenerate_selection_search_set();
  }
  override add(...roots: Mobject[]) {
    super.add(...roots);
    this.regenerate_selection_search_set();
    return this;
  }
  override remove(...roots: Mobject[]) {
    super.remove(...roots);
    this.regenerate_selection_search_set();
    return this;
  }
  override clear() {
    super.clear();
    this.regenerate_selection_search_set();
    return this;
  }
  override replace(m: Mobject, ...roots: Mobject[]) {
    super.replace(m, ...roots);
    this.regenerate_selection_search_set();
    return this;
  }
  override bring_to_back(...roots: Mobject[]) {
    super.bring_to_back(...roots);
    this.regenerate_selection_search_set();
    return this;
  }
  get_selection_search_set() {
    return this.selection_search_set;
  }
  regenerate_selection_search_set() {
    const selectable = this.mobjects.filter(
      (m) => !this.unselectables.includes(m),
    );
    this.selection_search_set = this.select_top_level_mobs
      ? selectable
      : selectable.flatMap((m) => m.family_members_with_points());
  }
  toggle_selection_mode() {
    this.select_top_level_mobs = !this.select_top_level_mobs;
    this.refresh_selection_scope();
    this.regenerate_selection_search_set();
  }
  refresh_selection_scope() {
    const current = this.selection.submobjects;
    this.selection.set_submobjects(
      this.select_top_level_mobs
        ? this.mobjects.filter((m) =>
            m.get_family().some((child) => current.includes(child)),
          )
        : current.flatMap((m) => m.family_members_with_points()),
    );
  }
  get_corner_dots(m: Mobject) {
    const corners: Vec3[] = [];
    if (m.get_depth() < 0.01) corners.push(DL, UL, UR, DR);
    else
      for (const x of [-1, 1])
        for (const y of [-1, 1])
          for (const z of [-1, 1]) corners.push([x, y, z]);
    return new DotCloud([], {
      color: WHITE,
      radius: 0.05,
      glow_factor: 2,
    }).add_updater((dots) =>
      dots.set_points(corners.map((v) => add(m.get_corner(v), mul(v, 0.05)))),
    );
  }
  get_highlight(m: Mobject): Mobject {
    if (m instanceof VMobject && m.has_points() && !this.select_top_level_mobs)
      return new VHighlight(m, {
        max_stroke_addition: Math.min(
          50 * Math.max(m.get_height(), m.get_width()),
          10,
        ),
      }).add_updater((h) => h.replace(m, 0, true));
    return m instanceof DotCloud ? new Mobject() : this.get_corner_dots(m);
  }
  add_to_selection(...objects: Mobject[]) {
    for (const m of objects)
      if (
        !this.unselectables.includes(m) &&
        !this.selection.submobjects.includes(m)
      ) {
        this.selection.add(m);
        m.set_animating_status(true);
      }
  }
  toggle_from_selection(...objects: Mobject[]) {
    for (const m of objects) {
      if (this.selection.submobjects.includes(m)) {
        this.selection.remove(m);
        m.set_animating_status(false);
      } else this.add_to_selection(m);
    }
  }
  clear_selection() {
    for (const m of this.selection) m.set_animating_status(false);
    this.selection.clear();
  }
  disable_interaction(...objects: Mobject[]) {
    for (const m of objects) this.unselectables.push(...m.get_family());
    this.regenerate_selection_search_set();
  }
  enable_interaction(...objects: Mobject[]) {
    for (const m of objects)
      for (const part of m.get_family()) {
        const i = this.unselectables.indexOf(part);
        if (i >= 0) this.unselectables.splice(i, 1);
      }
    this.regenerate_selection_search_set();
  }
  private write(value: string) {
    this.clipboardText = value;
    this.options.clipboard?.write(value);
    return value;
  }
  copy_selection() {
    return this.write(
      this.selection.submobjects.map((m) => this.object_id(m)).join(", "),
    );
  }
  paste_selection(
    source = this.options.clipboard?.read() ?? this.clipboardText,
  ) {
    if (/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(source)) {
      const copies = source
        .split(",")
        .map((id) => this.id_to_mobject(Number(id)).copy());
      this.clear_selection();
      this.play(
        ...copies.map((m) => new FadeIn(m, { run_time: 0.5, scale: 1.5 })),
      );
      this.add_to_selection(...copies);
      return;
    }
    const create = /[\\^=+]/.test(source)
      ? this.options.tex
      : this.options.text;
    if (!create)
      throw new Error("Paste requires a prepared text or TeX factory");
    const item = create(source);
    this.clear_selection();
    this.add(item);
    this.add_to_selection(item);
  }
  delete_selection() {
    this.remove(...this.selection);
    this.clear_selection();
  }
  enable_selection() {
    this.is_selecting = true;
    this.add(this.selection_rectangle);
    this.selection_rectangle.fixed_corner = this.frame.to_fixed_frame_point(
      this.mouse_point.get_center(),
    );
    this.update_selection_rectangle();
  }
  gather_new_selection() {
    this.is_selecting = false;
    const rect = this.selection_rectangle;
    if (!this.mobjects.includes(rect)) return;
    this.update_selection_rectangle();
    this.remove(rect);
    const [low, , high] = rect.get_bounding_box(),
      click = rect.get_arc_length() < 0.01;
    const hits: Mobject[] = [];
    for (const m of [...this.get_selection_search_set()].reverse()) {
      const [a, , b] = m.get_bounding_box(),
        min = this.frame.to_fixed_frame_point(a),
        max = this.frame.to_fixed_frame_point(b);
      if (
        max[0] < low[0] - 0.01 ||
        max[1] < low[1] - 0.01 ||
        max[2] < low[2] - 0.01 ||
        min[0] > high[0] + 0.01 ||
        min[1] > high[1] + 0.01 ||
        min[2] > high[2] + 0.01
      )
        continue;
      hits.push(m);
      if (click) break;
    }
    this.toggle_from_selection(...hits);
  }
  prepare_grab() {
    this.mouse_to_selection = sub(
      this.mouse_point.get_center(),
      this.selection.get_center(),
    );
    this.is_grabbing = true;
  }
  prepare_resizing(about_corner = false) {
    const center = this.selection.get_center(),
      mouse = this.mouse_point.get_center();
    const pivot = about_corner
      ? this.selection.get_corner(sub(center, mouse))
      : center;
    this.resize = {
      pivot,
      reference: sub(mouse, pivot),
      width: this.selection.get_width(),
      height: this.selection.get_height(),
    };
  }
  toggle_color_palette() {
    if (!this.selection.submobjects.length) return;
    if (this.mobjects.includes(this.color_palette))
      this.remove(this.color_palette);
    else {
      this.save_state();
      this.add(this.color_palette);
    }
  }
  display_information(show = true) {
    if (show) this.add(this.information_label);
    else if (this.info) this.remove(this.info);
  }
  group_selection() {
    const group = this.get_group(...this.selection);
    this.add(group);
    this.clear_selection();
    this.add_to_selection(group);
  }
  ungroup_selection() {
    const pieces = this.selection.submobjects.flatMap((m) => m.split());
    for (const m of this.selection) this.remove(m);
    this.clear_selection();
    this.add(...pieces);
    this.add_to_selection(...pieces);
  }
  nudge_selection(v: Vec3, large = false) {
    this.selection.shift(mul(v, this.selection_nudge_size * (large ? 10 : 1)));
  }
  handle_grabbing(point: Vec3) {
    const p = sub(point, this.mouse_to_selection),
      k = this.key_bindings;
    if (pressed(k.grab)) this.selection.move_to(p);
    else if (pressed(k.x_grab)) this.selection.set_x(p[0]);
    else if (pressed(k.y_grab)) this.selection.set_y(p[1]);
    else if (pressed(k.z_grab)) this.selection.set_z(p[2]);
  }
  handle_resizing(point: Vec3) {
    if (!this.resize) return;
    const { pivot, reference, width, height } = this.resize,
      v = sub(point, pivot);
    if (EVENT_DISPATCHER.is_key_pressed(Keys.CTRL)) {
      if (reference[0])
        this.selection.set_width((width * v[0]) / reference[0], true, pivot);
      if (reference[1])
        this.selection.set_height((height * v[1]) / reference[1], true, pivot);
    } else if (get_norm(reference))
      this.selection.set_width(
        (width * get_norm(v)) / get_norm(reference),
        false,
        pivot,
      );
  }
  handle_sweeping_selection(point: Vec3) {
    const mob = this.point_to_mobject(
      point,
      this.get_selection_search_set(),
      SMALL_BUFF,
    );
    if (mob) this.add_to_selection(mob);
  }
  choose_color(point: Vec3) {
    const objects = this.mobjects
      .filter((m) => !this.unselectables.includes(m))
      .flatMap((m) => m.family_members_with_points());
    const mob = this.point_to_mobject(point, objects);
    if (mob) this.selection.set_color(mob.get_color());
    this.remove(this.color_palette);
  }
  override on_key_press(symbol: number, modifiers: number) {
    super.on_key_press(symbol, modifiers);
    const char = String.fromCodePoint(symbol),
      k = this.key_bindings;
    const grab = [k.grab, k.x_grab, k.y_grab, k.z_grab].includes(char);
    const plain = !(modifiers & Mods.ANY),
      command = !!(modifiers & Mods.CTRL_OR_CMD),
      shift = !!(modifiers & Mods.SHIFT);
    if (char === k.select && plain) this.enable_selection();
    if (char === k.unselect) this.clear_selection();
    else if (grab && plain) this.prepare_grab();
    else if (char === k.resize && shift) this.prepare_resizing(true);
    else if (symbol === Keys.SHIFT) {
      if (pressed("t")) this.prepare_resizing(true);
    } else if (char === k.color && plain) this.toggle_color_palette();
    else if (char === k.information && plain) this.display_information();
    else if (char === "c" && command) this.copy_selection();
    else if (char === "v" && command) this.paste_selection();
    else if (char === "x" && command) {
      this.copy_selection();
      this.delete_selection();
    } else if (symbol === Keys.BACKSPACE) this.delete_selection();
    else if (char === "a" && command) {
      this.clear_selection();
      this.add_to_selection(...this.mobjects);
    } else if (char === "g" && command) this.group_selection();
    else if (char === "g" && shift) this.ungroup_selection();
    else if (char === "t" && command) this.toggle_selection_mode();
    else if (char === "d" && shift) this.copy_frame_positioning();
    else if (char === "c" && shift) this.copy_cursor_position();
    else if (symbol === Keys.LEFT) this.nudge_selection(LEFT, shift);
    else if (symbol === Keys.UP) this.nudge_selection(UP, shift);
    else if (symbol === Keys.RIGHT) this.nudge_selection(RIGHT, shift);
    else if (symbol === Keys.DOWN) this.nudge_selection(DOWN, shift);
    if (char === k.cursor) {
      if (this.mobjects.includes(this.crosshair)) this.remove(this.crosshair);
      else this.add(this.crosshair);
    }
    if (char === k.select) this.add(this.crosshair);
    if (grab || char === k.resize) this.save_state();
  }
  override on_key_release(symbol: number, modifiers: number) {
    super.on_key_release(symbol, modifiers);
    const char = String.fromCodePoint(symbol),
      k = this.key_bindings;
    if (char === k.select) this.gather_new_selection();
    if ([k.grab, k.x_grab, k.y_grab, k.z_grab].includes(char))
      this.is_grabbing = false;
    else if (char === k.information) this.display_information(false);
    else if (symbol === Keys.SHIFT && pressed(k.resize))
      this.prepare_resizing(false);
  }
  override on_mouse_motion(point: Vec3, d: Vec3) {
    super.on_mouse_motion(point, d);
    this.crosshair.move_to(this.frame.to_fixed_frame_point(point));
    if (this.is_grabbing) this.handle_grabbing(point);
    else if (pressed(this.key_bindings.resize)) this.handle_resizing(point);
    else if (
      pressed(this.key_bindings.select) &&
      EVENT_DISPATCHER.is_key_pressed(Keys.SHIFT)
    )
      this.handle_sweeping_selection(point);
  }
  override on_mouse_drag(
    point: Vec3,
    d: Vec3,
    buttons: number,
    modifiers: number,
  ) {
    super.on_mouse_drag(point, d, buttons, modifiers);
    this.crosshair.move_to(this.frame.to_fixed_frame_point(point));
  }
  override on_mouse_release(point: Vec3, button: number, mods: number) {
    super.on_mouse_release(point, button, mods);
    if (this.mobjects.includes(this.color_palette)) this.choose_color(point);
    else this.clear_selection();
  }
  copy_frame_positioning() {
    const center = this.frame.get_center(),
      height = this.frame.get_height();
    const args = this.frame
      .get_euler_angles()
      .map((v) => String(Math.trunc(v / DEG)));
    if (center.some((v) => v !== 0)) args.push(tuple(center));
    if (height !== FRAME_HEIGHT) args.push(height.toFixed(2));
    return this.write("reorient(" + args.join(", ") + ")");
  }
  copy_cursor_position() {
    return this.write(tuple(this.mouse_point.get_center()));
  }
}
