import { encodeSnapshot, decodeSnapshot } from "../utils/snapshot.js";
import { Drawing } from "../renderer/drawing.js";
import type { TextureSource } from "../renderer/texture-source.js";
import { shuffleInPlace } from "../utils/random.js";
import {
  type Vec3,
  dot,
  RIGHT,
  LEFT,
  UP,
  DOWN,
  ORIGIN,
  integer_interpolate,
  add,
  mul,
  DL,
  OUT,
  IN,
  sub,
  get_norm,
  angle_of_vector,
  matvec,
  rotate_vector,
  type PathFunction,
  straight_path,
  interpolate,
} from "../utils/math.js";
import { accepts_two_arguments } from "../utils/signature.js";
import {
  uniform_block_dtype,
  COMMON_UNIFORMS,
  type UniformLayout,
  Uniforms,
} from "../renderer/shader-source.js";
import { record_dtype, StructuredArray } from "../utils/structured-array.js";
import {
  type ColorTarget,
  type ColorProgram,
  COLOR_INSERT,
  ShaderExpressionError,
  compileColorProgram,
  xyzProgram,
} from "../shaders/inserts/color-program.js";
import {
  type ListenerRecord,
  type EventCallback,
  EventListener,
} from "../event_handler/event-listener.js";
import { EventType } from "../event_handler/event-type.js";
import { EVENT_DISPATCHER } from "../event_handler/event-dispatcher.js";
import {
  DEFAULT_MOBJECT_TO_EDGE_BUFF,
  FRAME_X_RADIUS,
  FRAME_Y_RADIUS,
  MED_SMALL_BUFF,
  DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
} from "../constants.js";
import { color_gradient, color_to_rgb, rgb_gradient } from "../utils/color.js";
import { resize_with_interpolation } from "../utils/iterables.js";
import { copyGraph } from "../utils/deep-copy.js";
import type { ComplexValues } from "./value-tracker.js";

export type RGBA = readonly [number, number, number, number];
export interface GridLayout {
  buff?: number;
  h_buff?: number;
  v_buff?: number;
  buff_ratio?: number;
  h_buff_ratio?: number;
  v_buff_ratio?: number;
  aligned_edge?: Vec3;
  fill_rows_first?: boolean;
}
export interface GridOptions extends GridLayout {
  height?: number;
  width?: number;
  group_by_rows?: boolean;
  group_by_cols?: boolean;
}
export type Box = readonly [Vec3, Vec3, Vec3];
export type ComplexValue = Readonly<{ real: number; imag: number }>;
export type ComplexMap = (value: ComplexValue) => ComplexValue | number;
type LinearMap = readonly (readonly number[])[];
export type Updater = (object: Mobject, dt: number) => void;
export const Updater = class UpdateCallback {
  static func_takes_dt(fn: Updater) {
    return accepts_two_arguments(fn);
  }
  constructor(
    readonly func: Updater,
    readonly takes_dt = UpdateCallback.func_takes_dt(func),
  ) {}
  call(m: Mobject, dt = 0, frame_rate?: number) {
    if (!this.takes_dt) {
      Reflect.apply(this.func, undefined, [m]);
      return;
    }
    const n =
      frame_rate === undefined ? 1 : Math.max(1, Math.trunc(dt * frame_rate));
    if (!Number.isSafeInteger(n))
      throw new RangeError("Invalid updater step count");
    const fn = this.func;
    for (let i = 0; i < n; i++) fn(m, dt / n);
  }
};
type BoundUpdater = InstanceType<typeof Updater>;
export interface RenderOptions {
  depth_test?: boolean;
  z_index?: number;
  is_fixed_in_frame?: boolean;
}
export type Style = RenderOptions & {
  color?: string;
  opacity?: number;
  shading?: Vec3;
  texture_filter?: "linear" | "nearest";
};

export function at<T>(items: ArrayLike<T>, i: number): T {
  const item = items[i];
  if (item === undefined) throw new RangeError("unaligned records");
  return item;
}

export function rgba(color: string, alpha: number): RGBA {
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new TypeError("Expected #RRGGBB");
  const channel = (i: number) =>
    Math.fround(parseInt(color.slice(i, i + 2), 16) / 255);
  return [channel(1), channel(3), channel(5), Math.fround(alpha)];
}

export function rgba32([r, g, b, a]: RGBA): RGBA {
  return [Math.fround(r), Math.fround(g), Math.fround(b), Math.fround(a)];
}
function point([x, y, z]: Vec3): Vec3 {
  return [Math.fround(x), Math.fround(y), Math.fround(z)];
}
export function resize<T>(items: readonly T[], length: number, initial: T) {
  return Array.from({ length }, (_, i) =>
    items.length ? at(items, Math.floor((i * items.length) / length)) : initial,
  );
}
export function checkKeys(options: object, keys: readonly string[]) {
  for (const key of Object.keys(options))
    if (!keys.includes(key)) throw new TypeError("Unsupported option: " + key);
}

export type ClipPlane = readonly [Vec3, number];
const noPlanes: readonly ClipPlane[] = Object.freeze([]);
export function check_texture_filter(mode: string): "linear" | "nearest" {
  if (mode !== "linear" && mode !== "nearest")
    throw new RangeError("Unknown texture filter: " + mode);
  return mode;
}
const commonLayout = uniform_block_dtype(...COMMON_UNIFORMS);
// Per-live-object decisions, never inherited by a prototype copy.
const skips = new WeakMap<
  Mobject,
  { data: boolean; uniforms: boolean; box: boolean }
>();
export function equalComponents(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
// Keep derived state out of shallow and deep copies. A shared descendant
// invalidates every owner, not merely the first path to the root.
const familyCache = new WeakMap<Mobject, readonly Mobject[]>();
const boundsCache = new WeakMap<Mobject, Box>();
const updaterCache = new WeakMap<
  Mobject,
  { anyUpdater: boolean; timed: boolean }
>();
const noTextures: ReadonlyMap<string, TextureSource> = new Map();
const pointLayout = record_dtype(["point", 3], ["rgba", 4]);
export class Mobject {
  readonly shader_file: string = "";
  readonly verts_per_record: number = 0;
  get drawing_class(): typeof Drawing {
    return Drawing;
  }
  get textures(): ReadonlyMap<string, TextureSource> {
    return noTextures;
  }
  get_draw_uniforms(): Uniforms {
    return this.get_uniforms();
  }
  protected get uniform_layout(): UniformLayout {
    return commonLayout;
  }
  get_uniforms(): Uniforms {
    const result = new Uniforms(this.uniform_layout)
      .set("is_fixed_in_frame", this.fixed)
      .set("shading", this.shading);
    this.planes.forEach(([v, t], i) => result.set("clip_plane" + i, [...v, t]));
    return result;
  }
  set_uniform(
    values: Readonly<Record<string, number | ArrayLike<number>>>,
    recurse = true,
  ) {
    const members = this.get_family(recurse);
    const blocks = members.map((m) => m.get_uniforms());
    for (const name of Object.keys(values))
      if (name.startsWith("_") || !blocks.some((u) => u.has(name)))
        throw new RangeError("Unknown uniform: " + name);
    for (const u of blocks) u.update(values);
    members.forEach((m, i) => m.set_uniforms(at(blocks, i)));
    return this;
  }
  set_uniforms(source: Uniforms) {
    const u = this.get_uniforms().match(source);
    if (!u.array.every(Number.isFinite))
      throw new RangeError("Nonfinite uniform");
    const planes: ClipPlane[] = [];
    for (let i = 0; i < 4; i++) {
      const name = "clip_plane" + i;
      planes.push([u.vector(name), u.component(name, 3)]);
    }
    while (planes.length) {
      const [v, t] = at(planes, planes.length - 1);
      if (t !== 0 || v.some((x) => x !== 0)) break;
      planes.pop();
    }
    this.fixed = u.component("is_fixed_in_frame");
    this.shading = Object.freeze(u.vector("shading"));
    this.set_clip_planes_for_family(planes, false);
    this.apply_specific_uniforms?.(u);
    return this;
  }
  protected apply_specific_uniforms?(block: Uniforms): void;

  private replacements: Readonly<Record<string, string>> = Object.freeze({});
  private colorTarget?: ColorTarget;
  private colorProgram?: ColorProgram;
  get shader_code_replacements() {
    return this.replacements;
  }
  get shader_code_target() {
    return this.colorTarget;
  }
  private install_color(
    source: string,
    program: ColorProgram | undefined,
    target?: ColorTarget,
  ) {
    if (target !== undefined && target !== "fill" && target !== "stroke")
      throw new TypeError("Expected fill or stroke color target");
    for (const m of this.get_family()) {
      m.replacements = Object.freeze({
        ...m.replacements,
        [COLOR_INSERT]: source,
      });
      m.colorProgram = program;
      // The pin retains an earlier target when a subsequent call omits it.
      if (target !== undefined) m.colorTarget = target;
    }
    return this;
  }
  replace_shader_code(
    old: string,
    replacement: string,
    code_target?: ColorTarget,
  ) {
    if (old !== COLOR_INSERT) {
      for (const m of this.get_family()) {
        m.replacements = Object.freeze({
          ...m.replacements,
          [old]: replacement,
        });
        if (code_target !== undefined) m.colorTarget = code_target;
      }
      return this;
    }
    let program: ColorProgram | undefined;
    if (replacement.trim()) {
      try {
        program = compileColorProgram(replacement);
      } catch (error) {
        // WGSL may use constructs not present in the portable interpreter.
        if (!(error instanceof ShaderExpressionError)) throw error;
      }
    }
    return this.install_color(replacement, program, code_target);
  }
  set_color_by_code(wgsl_code: string, code_target?: ColorTarget) {
    return this.replace_shader_code(COLOR_INSERT, wgsl_code, code_target);
  }
  set_color_by_xyz_func(
    wgsl_snippet: string,
    min_value = -5,
    max_value = 5,
    colormap = "viridis",
  ) {
    const { source, program } = xyzProgram(
      wgsl_snippet,
      min_value,
      max_value,
      colormap,
    );
    return this.install_color(source, program);
  }
  get_color_program(pass?: "fill" | "stroke") {
    if (
      Object.keys(this.replacements).some((key) => key !== COLOR_INSERT) ||
      (!this.colorProgram && this.replacements[COLOR_INSERT]?.trim())
    )
      throw new Error("This WGSL replacement requires WebGPU render_scene()");
    return pass && this.colorTarget && pass !== this.colorTarget
      ? undefined
      : this.colorProgram;
  }

  private textureFilter: "linear" | "nearest" = "linear";
  get texture_filter() {
    return this.textureFilter;
  }
  set_texture_filter(mode: "linear" | "nearest", recurse = true) {
    const validated = check_texture_filter(mode);
    for (const member of this.get_family(recurse))
      member.textureFilter = validated;
    return this;
  }
  private planes = noPlanes;
  get clip_planes() {
    return this.planes;
  }
  clip_distances(
    p: Vec3,
    relative = false,
  ): readonly [number, number, number, number] {
    const distance = (i: number) => {
      const plane = this.planes[i];
      return plane ? dot(p, plane[0]) + (relative ? 0 : plane[1]) : 0;
    };
    return [distance(0), distance(1), distance(2), distance(3)];
  }
  set_clip_plane(vect: Vec3, threshold: number, recurse = true) {
    for (const member of this.get_family(recurse))
      member.set_clip_planes_for_family(
        [[vect, threshold], ...member.planes.slice(1)],
        false,
      );
    return this;
  }
  set_clip_planes(...pairs: ClipPlane[]) {
    return this.set_clip_planes_for_family(pairs, true);
  }
  set_clip_planes_for_family(pairs: readonly ClipPlane[], recurse = true) {
    if (pairs.length > 4) throw new RangeError("At most four clipping planes");
    const planes = Object.freeze(
      pairs.map(([v, t]): ClipPlane => {
        if (v.length !== 3 || ![...v, t].every(Number.isFinite))
          throw new RangeError("Invalid clipping plane");
        return Object.freeze([Object.freeze([...v] as const), t] as const);
      }),
    );
    for (const m of this.get_family(recurse)) m.planes = planes;
    return this;
  }
  deactivate_clip_plane(recurse = true) {
    return this.set_clip_planes_for_family([], recurse);
  }
  clip_to_box(box: Mobject, recurse = true) {
    return this.set_clip_planes_for_family(
      [
        [RIGHT, -box.get_x(LEFT)],
        [LEFT, box.get_x(RIGHT)],
        [UP, -box.get_y(DOWN)],
        [DOWN, box.get_y(UP)],
      ],
      recurse,
    );
  }

  private event_listners: ListenerRecord[] = [];
  are_points_touching(points: readonly Vec3[], buff = 0) {
    const [low, , high] = this.get_bounding_box();
    return points.map((p) =>
      p.every((x, i) => x >= at(low, i) - buff && x <= at(high, i) + buff),
    );
  }
  is_point_touching(point: Vec3, buff = 0) {
    return at(this.are_points_touching([point], buff), 0);
  }
  is_touching(mob: Mobject, buff = 0.01) {
    const [a, , b] = this.get_bounding_box(),
      [c, , d] = mob.get_bounding_box();
    return a.every(
      (x, i) => at(d, i) >= x - buff && at(c, i) <= at(b, i) + buff,
    );
  }
  add_event_listner<K extends EventType>(type: K, callback: EventCallback<K>) {
    const listener = new EventListener(this, type, callback);
    this.event_listners.push(listener);
    EVENT_DISPATCHER.add_listner(listener);
    return this;
  }
  remove_event_listner<K extends EventType>(
    type: K,
    callback: EventCallback<K>,
  ) {
    const listener = new EventListener(this, type, callback);
    this.event_listners = this.event_listners.filter(
      (l) => !listener.equals(l),
    );
    EVENT_DISPATCHER.remove_listner(listener);
    return this;
  }
  clear_event_listners(recurse = true) {
    // As at the pin this clears only local bookkeeping, NOT global dispatch.
    for (const m of this.get_family(recurse)) m.event_listners = [];
    return this;
  }
  detach_events(recurse = true) {
    for (const m of this.get_family(recurse)) {
      EVENT_DISPATCHER.detach(m);
      m.event_listners = [];
    }
    return this;
  }
  get_event_listners(): readonly ListenerRecord[] {
    return this.event_listners;
  }
  get_family_event_listners() {
    return this.get_family().flatMap((m) => m.event_listners);
  }
  get_has_event_listner() {
    return this.get_family().some((m) => m.event_listners.length > 0);
  }
  add_mouse_motion_listner(
    callback: EventCallback<EventType.MouseMotionEvent>,
  ) {
    this.add_event_listner(EventType.MouseMotionEvent, callback);
  }
  remove_mouse_motion_listner(
    callback: EventCallback<EventType.MouseMotionEvent>,
  ) {
    this.remove_event_listner(EventType.MouseMotionEvent, callback);
  }
  add_mouse_press_listner(callback: EventCallback<EventType.MousePressEvent>) {
    this.add_event_listner(EventType.MousePressEvent, callback);
  }
  remove_mouse_press_listner(
    callback: EventCallback<EventType.MousePressEvent>,
  ) {
    this.remove_event_listner(EventType.MousePressEvent, callback);
  }
  add_mouse_release_listner(
    callback: EventCallback<EventType.MouseReleaseEvent>,
  ) {
    this.add_event_listner(EventType.MouseReleaseEvent, callback);
  }
  remove_mouse_release_listner(
    callback: EventCallback<EventType.MouseReleaseEvent>,
  ) {
    this.remove_event_listner(EventType.MouseReleaseEvent, callback);
  }
  add_mouse_drag_listner(callback: EventCallback<EventType.MouseDragEvent>) {
    this.add_event_listner(EventType.MouseDragEvent, callback);
  }
  remove_mouse_drag_listner(callback: EventCallback<EventType.MouseDragEvent>) {
    this.remove_event_listner(EventType.MouseDragEvent, callback);
  }
  add_mouse_scroll_listner(
    callback: EventCallback<EventType.MouseScrollEvent>,
  ) {
    this.add_event_listner(EventType.MouseScrollEvent, callback);
  }
  remove_mouse_scroll_listner(
    callback: EventCallback<EventType.MouseScrollEvent>,
  ) {
    this.remove_event_listner(EventType.MouseScrollEvent, callback);
  }
  add_key_press_listner(callback: EventCallback<EventType.KeyPressEvent>) {
    this.add_event_listner(EventType.KeyPressEvent, callback);
  }
  remove_key_press_listner(callback: EventCallback<EventType.KeyPressEvent>) {
    this.remove_event_listner(EventType.KeyPressEvent, callback);
  }
  add_key_release_listner(callback: EventCallback<EventType.KeyReleaseEvent>) {
    this.add_event_listner(EventType.KeyReleaseEvent, callback);
  }
  remove_key_release_listner(
    callback: EventCallback<EventType.KeyReleaseEvent>,
  ) {
    this.remove_event_listner(EventType.KeyReleaseEvent, callback);
  }
  private children: Mobject[] = [];
  private owners: Mobject[] = [];
  private updaters: BoundUpdater[] = [];
  private animating = false;
  updating_suspended = false;
  depth_test: boolean;
  z_index: number;
  shading: Vec3 = ORIGIN;
  get_shading() {
    return this.shading;
  }
  set_shading(
    reflectiveness?: number,
    gloss?: number,
    shadow?: number,
    recurse = true,
  ) {
    for (const value of [reflectiveness, gloss, shadow])
      if (value !== undefined && !Number.isFinite(value))
        throw new RangeError("Invalid shading");
    for (const m of this.get_family(recurse))
      m.shading = Object.freeze([
        reflectiveness ?? m.shading[0],
        gloss ?? m.shading[1],
        shadow ?? m.shading[2],
      ] as const);
    return this;
  }
  get_reflectiveness() {
    return this.shading[0];
  }
  get_gloss() {
    return this.shading[1];
  }
  get_shadow() {
    return this.shading[2];
  }
  set_reflectiveness(value: number, recurse = true) {
    return this.set_shading(value, undefined, undefined, recurse);
  }
  set_gloss(value: number, recurse = true) {
    return this.set_shading(undefined, value, undefined, recurse);
  }
  set_shadow(value: number, recurse = true) {
    return this.set_shading(undefined, undefined, value, recurse);
  }
  private fixed = 0;
  get fixed_frame_factor() {
    return this.fixed;
  }
  fix_in_frame(recurse = true) {
    for (const m of this.get_family(recurse)) m.fixed = 1;
    return this;
  }
  unfix_from_frame(recurse = true) {
    for (const m of this.get_family(recurse)) m.fixed = 0;
    return this;
  }
  is_fixed_in_frame() {
    return this.fixed !== 0;
  }
  set_z_index(index: number, recurse = true) {
    if (!Number.isFinite(index)) throw new RangeError("Nonfinite z_index");
    for (const m of this.get_family(recurse)) m.z_index = index;
    return this;
  }
  apply_depth_test(recurse = true) {
    for (const m of this.get_family(recurse)) m.depth_test = true;
    return this;
  }
  deactivate_depth_test(recurse = true) {
    for (const m of this.get_family(recurse)) m.depth_test = false;
    return this;
  }
  target: this | undefined;
  saved_state: this | undefined;
  private pointRows: Vec3[] = [];
  protected get points(): Vec3[] {
    return this.pointRows;
  }
  protected set points(rows: Vec3[]) {
    this.pointRows = rows;
    this.refresh_bounding_box();
  }
  protected colors: RGBA[] = [];
  protected defaultColor: RGBA;
  // The constructor owning the required fields runs the hook chain exactly
  // once. Derived classes with parameter properties can defer until after super.
  protected static readonly initialization:
    "base" | "vector" | "surface" | "image" | "tracker" | "manual" = "base";
  readonly color: string;
  readonly opacity: number;
  private readonly initialShading: Vec3;
  private readonly initiallyFixed: boolean;

  constructor(style: Style = {}) {
    checkKeys(style, [
      "color",
      "opacity",
      "shading",
      "texture_filter",
      "depth_test",
      "is_fixed_in_frame",
      "z_index",
    ]);
    this.depth_test = style.depth_test ?? false;
    this.z_index = style.z_index ?? 0;
    if (!Number.isFinite(this.z_index))
      throw new RangeError("Nonfinite z_index");
    this.initiallyFixed = style.is_fixed_in_frame ?? false;
    this.color = style.color ?? "#FFFFFF";
    this.opacity = style.opacity ?? 1;
    this.defaultColor = rgba(this.color, this.opacity);
    if (style.texture_filter !== undefined)
      this.textureFilter = check_texture_filter(style.texture_filter);
    if (
      style.shading &&
      (style.shading.length !== 3 || !style.shading.every(Number.isFinite))
    )
      throw new RangeError("Invalid shading");
    this.initialShading = style.shading
      ? Object.freeze([...style.shading] as const)
      : ORIGIN;
    if (new.target.initialization === "base") this.initialize_mobject();
  }
  protected initialize_mobject() {
    this.init_data();
    this.init_uniforms();
    this.init_updaters();
    this.init_event_listners();
    this.init_points();
    this.init_colors();
    if (this.depth_test) this.apply_depth_test();
    if (this.initiallyFixed) this.fix_in_frame();
  }
  init_data(length = 0) {
    if (this.points.length) this.clear_points();
    if (length !== 0) this.resize_points(length);
  }
  init_uniforms() {
    this.shading = this.initialShading;
    this.planes = noPlanes;
    this.fixed = 0;
  }
  init_updaters() {
    if (this.updaters.length) this.clear_updaters(false);
    this.updating_suspended = false;
  }
  init_event_listners() {
    this.event_listners = [];
  }
  init_points(): void {}
  init_colors() {
    this.set_color(this.color, this.opacity);
  }
  get submobjects(): readonly Mobject[] {
    return this.children;
  }
  split(): readonly Mobject[] {
    return this.submobjects;
  }
  // Python's __getitem__ builds a typed group without copying its children.
  slice(start?: number, stop?: number, step = 1): Mobject {
    if (!Number.isSafeInteger(step) || step === 0)
      throw new RangeError("Expected a nonzero integer slice step");
    const objects = this.split();
    const n = objects.length;
    const low = step > 0 ? 0 : -1;
    const high = n + low;
    function bound(index: number | undefined, fallback: number) {
      if (index === undefined) return fallback;
      if (!Number.isSafeInteger(index))
        throw new RangeError("Invalid slice index");
      return Math.max(low, Math.min(high, index < 0 ? n + index : index));
    }
    const end = bound(stop, step > 0 ? high : low);
    const selected: Mobject[] = [];
    for (
      let i = bound(start, step > 0 ? low : high);
      step > 0 ? i < end : i > end;
      i += step
    )
      selected.push(at(objects, i));
    const GroupType = this.get_group_class();
    return new GroupType(...selected);
  }
  [Symbol.iterator]() {
    return this.split()[Symbol.iterator]();
  }
  get parents(): readonly Mobject[] {
    return this.owners;
  }
  add(...objects: Mobject[]) {
    for (const child of objects)
      if (child.get_family().includes(this))
        throw new Error("Cyclic mobject family");
    const count = this.children.length;
    for (const child of objects)
      if (!this.children.includes(child)) {
        this.children.push(child);
        child.owners.push(this);
      }
    if (this.children.length !== count) this.note_changed_family();
    return this;
  }
  get_ancestors(extended = false) {
    const pending = this.get_family(extended),
      excluded = new Set(pending);
    const ancestors: Mobject[] = [];
    while (pending.length) {
      const m = pending.pop();
      if (!m) break;
      for (const parent of m.owners) {
        if (excluded.has(parent)) continue;
        ancestors.push(parent);
        pending.push(parent);
      }
    }
    return [...new Set(ancestors.reverse())];
  }
  is_changing() {
    return this.animating || this.has_updaters();
  }
  set_animating_status(value: boolean, recurse = true) {
    for (const m of this.get_family(recurse)) m.animating = value;
    for (const m of this.get_ancestors()) m.animating = value;
    return this;
  }
  replace_submobject(index: number, child: Mobject) {
    const i = index < 0 ? this.children.length + index : index;
    const previous = at(this.children, i);
    if (child.get_family().includes(this))
      throw new Error("Cyclic mobject family");
    previous.owners = previous.owners.filter((p) => p !== this);
    this.children[i] = child;
    child.owners.push(this);
    return this.note_changed_family();
  }
  insert_submobject(index: number, child: Mobject) {
    if (!Number.isSafeInteger(index))
      throw new RangeError("Invalid child index");
    if (child.get_family().includes(this))
      throw new Error("Cyclic mobject family");
    // Unlike add/replace, the pinned insert does not update the parents list.
    this.children.splice(index, 0, child);
    return this.note_changed_family();
  }
  digest_mobject_attrs() {
    const fields: readonly unknown[] = Object.values(this);
    const attrs = fields.filter((v): v is Mobject => v instanceof Mobject);
    return this.set_submobjects(
      [...new Set([...this.children, ...attrs].reverse())].reverse(),
    );
  }
  set_submobjects(objects: readonly Mobject[]) {
    if (
      objects.length === this.children.length &&
      objects.every((m, i) => m === this.children[i])
    )
      return this;
    const previous = this.children.slice();
    this.clear();
    try {
      this.add(...objects);
    } catch (error) {
      this.clear().add(...previous);
      throw error;
    }
    return this;
  }
  reverse_submobjects() {
    this.children.reverse();
    return this.note_changed_family(true);
  }
  add_to_back(...objects: Mobject[]) {
    // list_update keeps the last occurrence, including existing children.
    const original = this.children.slice();
    this.add(...objects);
    this.children = [
      ...new Set([...original].reverse().concat([...objects].reverse())),
    ].reverse();
    return this.note_changed_family(true);
  }
  private detach(child: Mobject) {
    if (!this.children.includes(child)) return;
    this.children = this.children.filter((c) => c !== child);
    child.owners = child.owners.filter((p) => p !== this);
    this.note_changed_family();
  }
  remove(...objects: Mobject[]) {
    for (const parent of this.get_family())
      for (const child of objects) parent.detach(child);
    return this;
  }
  clear() {
    for (const child of this.children) this.detach(child);
    return this;
  }
  private invalidate_up(visit: (m: Mobject) => void) {
    const pending = new Set<Mobject>([this]);
    for (const m of pending) {
      visit(m);
      for (const parent of m.owners) pending.add(parent);
    }
  }
  note_changed_family(only_changed_order = false) {
    this.invalidate_up((m) => {
      familyCache.delete(m);
      if (!only_changed_order || m !== this) {
        updaterCache.delete(m);
        boundsCache.delete(m);
      }
    });
    return this;
  }
  refresh_bounding_box(recurse_down = false, recurse_up = true) {
    if (recurse_down) for (const m of this.get_family()) boundsCache.delete(m);
    if (recurse_up) this.invalidate_up((m) => boundsCache.delete(m));
    else boundsCache.delete(this);
    return this;
  }
  refresh_has_updater_status() {
    this.invalidate_up((m) => updaterCache.delete(m));
    return this;
  }
  // Upstream visits each path, not each identity, in a shared family.
  get_family(recurse = true): Mobject[] {
    if (!recurse || !this.children.length) return [this];
    const cached = familyCache.get(this);
    if (cached) return cached.slice();
    const members: Mobject[] = [],
      pending: Mobject[] = [this];
    let cacheable = true;
    while (pending.length) {
      const m = pending.pop();
      if (!m) break;
      if (members.length >= 16777216)
        throw new RangeError("Family exceeds 2^24 visits");
      members.push(m);
      for (let i = m.children.length - 1; i >= 0; i--) {
        const child: Mobject = at(m.children, i);
        // insert_submobject intentionally omits a parent link in the pin.
        // Its descendants cannot invalidate us, so don't retain this result.
        if (!child.owners.includes(m)) cacheable = false;
        pending.push(child);
      }
    }
    if (cacheable && members.length <= 65536)
      familyCache.set(this, members.slice());
    return members;
  }
  private can_cache_family() {
    return this.children.length === 0 || familyCache.has(this);
  }
  get_points(): readonly Vec3[] {
    return this.points;
  }
  get_all_points(): readonly Vec3[] {
    return this.children.length
      ? this.get_family().flatMap((m) => m.get_points())
      : this.get_points();
  }
  looks_identical(other: Mobject) {
    const a = this.family_members_with_points(),
      b = other.family_members_with_points();
    const close = (x: number, y: number) =>
      x === y ||
      (Number.isFinite(x) &&
        Number.isFinite(y) &&
        Math.abs(x - y) <= 1e-8 + 1e-5 * Math.abs(y));
    const equal = (l: StructuredArray, r: StructuredArray) =>
      l.has_layout(r.dtype) &&
      l.length === r.length &&
      l.floats.every((v, i) => {
        const x = r.floats[i];
        return x !== undefined && close(v, x);
      });
    return (
      a.length === b.length &&
      a.every((m, i) => {
        const n = at(b, i);
        return (
          m.points.length === n.points.length &&
          equal(m.get_data(), n.get_data()) &&
          equal(m.get_uniforms(), n.get_uniforms())
        );
      })
    );
  }
  has_same_shape_as(other: Mobject) {
    const a = this.get_all_points(),
      b = other.get_all_points();
    if (a.length !== b.length) return false;
    const ca = this.get_center(),
      cb = other.get_center();
    const ha = this.get_height(),
      hb = other.get_height(),
      atol = this.get_width() * 0.01;
    // np.isclose uses the second operand as its relative reference. Zero
    // heights produce NaNs (unequal), even for identical horizontal lines.
    return a.every((p, i) => {
      const q = at(b, i);
      for (const axis of [0, 1, 2] as const) {
        const x = (p[axis] - ca[axis]) / ha,
          y = (q[axis] - cb[axis]) / hb;
        if (
          x !== y &&
          !(Number.isFinite(y) && Math.abs(x - y) <= atol + 1e-5 * Math.abs(y))
        )
          return false;
      }
      return true;
    });
  }
  get_num_points() {
    return this.points.length;
  }
  has_points() {
    return this.points.length > 0;
  }
  family_members_with_points() {
    return this.get_family().filter((m) => m.has_points());
  }
  get data_dtype() {
    return pointLayout;
  }
  /** Detached packed copy. Commit edits with set_data. */
  get_data() {
    const data = new StructuredArray(this.data_dtype, this.points.length);
    const name = this.rgba_attribute;
    for (let i = 0; i < this.points.length; i++) {
      data.row(i, "point").set(at(this.points, i));
      if (name) data.row(i, name).set(at(this.colors, i));
      else if (data.has("opacity"))
        data.row(i, "opacity")[0] = at(this.colors, i)[3];
    }
    if (name) {
      const offset = data.dtype.fields.find((f) => f.name === name)?.offset;
      if (offset !== undefined)
        data.defaults.set(this.defaultColor, offset / 4);
    }
    return data;
  }
  set_data(data: StructuredArray) {
    if (!data.has_layout(this.data_dtype))
      throw new TypeError("Mobject data layout mismatch");
    const name = this.rgba_attribute;
    const points: Vec3[] = [],
      colors: RGBA[] = [];
    for (let i = 0; i < data.length; i++) {
      points.push([
        data.read(i, "point", 0),
        data.read(i, "point", 1),
        data.read(i, "point", 2),
      ]);
      if (name)
        colors.push([
          data.read(i, name, 0),
          data.read(i, name, 1),
          data.read(i, name, 2),
          data.read(i, name, 3),
        ]);
      else if (data.has("opacity")) {
        const [r, g, b] = this.colors[i] ?? this.defaultColor;
        colors.push([r, g, b, data.read(i, "opacity")]);
      }
    }
    this.set_points(points);
    if (name || data.has("opacity")) this.colors = colors;
    return this;
  }
  set_points(points: readonly Vec3[]) {
    if (this.colors.length) this.defaultColor = at(this.colors, 0);
    this.colors = resize(this.colors, points.length, this.defaultColor);
    this.points = points.map(point);
    return this;
  }
  resize_points(length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > 16777216)
      throw new RangeError("Invalid point count (max 2^24)");
    if (length === this.points.length) return this;
    const previous = this.colors;
    const n = this.points.length;
    this.set_points(
      Array.from({ length }, (_, i) => (n ? at(this.points, i % n) : ORIGIN)),
    );
    if (n) this.colors = Array.from({ length }, (_, i) => at(previous, i % n));
    return this;
  }
  clear_points() {
    return this.resize_points(0);
  }
  append_points(points: readonly Vec3[]) {
    const previous = this.colors;
    this.set_points([...this.points, ...points]);
    this.colors = previous.concat(
      points.map(() => previous.at(-1) ?? this.defaultColor),
    );
    return this;
  }
  throw_error_if_no_points() {
    if (!this.has_points())
      throw new RangeError(this.constructor.name + " has no points");
  }
  get_start(): Vec3 {
    this.throw_error_if_no_points();
    return [...at(this.points, 0)];
  }
  get_end(): Vec3 {
    this.throw_error_if_no_points();
    return [...at(this.points, this.points.length - 1)];
  }
  // Read raw shaft points even for arrows with independent visible tips.
  get_start_and_end(): [Vec3, Vec3] {
    this.throw_error_if_no_points();
    return [
      [...at(this.points, 0)],
      [...at(this.points, this.points.length - 1)],
    ];
  }
  point_from_proportion(alpha: number): Vec3 {
    const [i, t] = integer_interpolate(0, this.points.length - 1, alpha);
    // At the final endpoint a one-point path uses Python indices (-1, 0).
    const first = at(this.points, i < 0 ? this.points.length + i : i);
    return add(mul(first, 1 - t), mul(at(this.points, i + 1), t));
  }
  pfp(alpha: number) {
    return this.point_from_proportion(alpha);
  }
  pointwise_become_partial(_source: Mobject, _a: number, _b: number): this {
    throw new TypeError(
      this.constructor.name + " has no partial-path operation",
    );
  }
  get_pieces(n_pieces: number): Group {
    if (!Number.isSafeInteger(n_pieces) || n_pieces < 0 || n_pieces > 65536)
      throw new RangeError("Expected 0..65536 pieces");
    const template = this.copy().set_submobjects([]);
    const group = new Group();
    for (let i = 0; i < n_pieces; i++)
      group.add(
        template
          .copy()
          .pointwise_become_partial(this, i / n_pieces, (i + 1) / n_pieces),
      );
    return group;
  }
  push_self_into_submobjects() {
    const child = this.copy().set_submobjects([]);
    this.clear_points();
    return this.add(child);
  }
  match_points(other: Mobject) {
    return this.set_points(other.get_points());
  }
  protected reverse_records() {
    this.points.reverse();
    this.colors.reverse();
  }
  reverse_points(recurse = true) {
    for (const m of this.get_family(recurse)) m.reverse_records();
    return this;
  }
  get_bounding_box(): Box {
    const cached = boundsCache.get(this);
    if (cached) return cached;
    const box = this.compute_bounding_box();
    if (this.can_cache_family()) boundsCache.set(this, box);
    return box;
  }
  compute_bounding_box(): Box {
    // Reduce ordinary descendants once. Respect custom bounds (e.g. dot radii).
    let xmin = Infinity,
      ymin = Infinity,
      zmin = Infinity,
      xmax = -Infinity,
      ymax = -Infinity,
      zmax = -Infinity;
    function include([x, y, z]: Vec3) {
      xmin = Math.min(xmin, x);
      ymin = Math.min(ymin, y);
      zmin = Math.min(zmin, z);
      xmax = Math.max(xmax, x);
      ymax = Math.max(ymax, y);
      zmax = Math.max(zmax, z);
    }
    for (const p of this.points) include(p);
    for (const child of this.get_family().slice(1))
      if (child.has_points()) {
        if (
          !boundsCache.has(child) &&
          child.compute_bounding_box ===
            Mobject.prototype.compute_bounding_box &&
          child.get_bounding_box === Mobject.prototype.get_bounding_box
        ) {
          for (const p of child.points) include(p);
          continue;
        }
        const [a, , b] = child.get_bounding_box();
        include(a);
        include(b);
      }
    if (xmin === Infinity) return [ORIGIN, ORIGIN, ORIGIN];
    const lo: Vec3 = [xmin, ymin, zmin],
      hi: Vec3 = [xmax, ymax, zmax];
    return [lo, mul(add(lo, hi), 0.5), hi];
  }
  get_bounding_box_point(direction: Vec3): Vec3 {
    const box = this.get_bounding_box();
    const pick = (i: 0 | 1 | 2) => at(box, Math.sign(direction[i]) + 1)[i];
    return [pick(0), pick(1), pick(2)];
  }
  get_edge_center(direction: Vec3) {
    return this.get_bounding_box_point(direction);
  }
  align_on_border(direction: Vec3, buff = DEFAULT_MOBJECT_TO_EDGE_BUFF) {
    const p = this.get_bounding_box_point(direction);
    const delta = (i: 0 | 1 | 2, r: number) =>
      direction[i] === 0
        ? 0
        : Math.sign(direction[i]) * r - p[i] - buff * direction[i];
    return this.shift([
      delta(0, FRAME_X_RADIUS),
      delta(1, FRAME_Y_RADIUS),
      delta(2, 0),
    ]);
  }
  to_corner(corner: Vec3 = DL, buff?: number) {
    return this.align_on_border(corner, buff);
  }
  to_edge(edge: Vec3 = LEFT, buff?: number) {
    return this.align_on_border(edge, buff);
  }
  shift_onto_screen(buff = DEFAULT_MOBJECT_TO_EDGE_BUFF) {
    for (const direction of [UP, DOWN, LEFT, RIGHT]) {
      const i = direction[0] === 0 ? 1 : 0;
      const radius = i === 0 ? FRAME_X_RADIUS : FRAME_Y_RADIUS;
      if (this.get_edge_center(direction)[i] * direction[i] > radius - buff)
        this.to_edge(direction, buff);
    }
    return this;
  }
  is_off_screen() {
    const [min, , max] = this.get_bounding_box();
    return (
      min[0] > FRAME_X_RADIUS ||
      max[0] < -FRAME_X_RADIUS ||
      min[1] > FRAME_Y_RADIUS ||
      max[1] < -FRAME_Y_RADIUS
    );
  }
  match_color(mobject: Mobject) {
    return this.set_color(mobject.get_color());
  }
  get_all_corners() {
    const [lo, , hi] = this.get_bounding_box();
    const corners: Vec3[] = [];
    // Python uses indices[1-i], hence Y is the outermost loop.
    for (const y of [lo[1], hi[1]])
      for (const x of [lo[0], hi[0]])
        for (const z of [lo[2], hi[2]]) corners.push([x, y, z]);
    return corners;
  }
  get_corner(direction: Vec3) {
    return this.get_bounding_box_point(direction);
  }
  get_center() {
    return this.get_bounding_box()[1];
  }
  get_top() {
    return this.get_edge_center(UP);
  }
  get_bottom() {
    return this.get_edge_center(DOWN);
  }
  get_left() {
    return this.get_edge_center(LEFT);
  }
  get_right() {
    return this.get_edge_center(RIGHT);
  }
  get_zenith() {
    return this.get_edge_center(OUT);
  }
  get_nadir() {
    return this.get_edge_center(IN);
  }
  get_boundary_point(direction: Vec3): Vec3 {
    const points = this.get_all_points(),
      center = this.get_center();
    let best = at(points, 0),
      max = -Infinity;
    for (const point of points) {
      const offset = sub(point, center);
      const score = dot(mul(offset, 1 / get_norm(offset)), direction);
      // numpy.argmax selects the first NaN, including a coincident center.
      if (Number.isNaN(score)) return point;
      if (score > max) {
        max = score;
        best = point;
      }
    }
    return best;
  }
  get_continuous_bounding_box_point(direction: Vec3): Vec3 {
    const [, center, upper] = this.get_bounding_box();
    const half = sub(upper, center);
    const scale = Math.max(
      ...half.map((v, i) => (v === 0 ? 0 : Math.abs(at(direction, i) / v))),
    );
    return add(center, [
      direction[0] / scale,
      direction[1] / scale,
      direction[2] / scale,
    ]);
  }
  get_center_of_mass(): Vec3 {
    const points = this.get_all_points();
    if (!points.length) return [NaN, NaN, NaN];
    return mul(
      points.reduce<Vec3>((sum, v) => add(sum, v), ORIGIN),
      1 / points.length,
    );
  }
  length_over_dim(dim: number) {
    const [lo, , hi] = this.get_bounding_box();
    return Math.abs(
      at(hi, dim < 0 ? dim + 3 : dim) - at(lo, dim < 0 ? dim + 3 : dim),
    );
  }
  get_shape(): Vec3 | readonly [number, number] {
    return [
      this.length_over_dim(0),
      this.length_over_dim(1),
      this.length_over_dim(2),
    ];
  }
  get_coord(dim: number, direction: Vec3 = ORIGIN) {
    return at(this.get_bounding_box_point(direction), dim < 0 ? dim + 3 : dim);
  }
  set_coord(value: number, dim: number, direction: Vec3 = ORIGIN) {
    const shift = value - this.get_coord(dim, direction);
    const axis = dim < 0 ? dim + 3 : dim;
    return this.shift([
      axis === 0 ? shift : 0,
      axis === 1 ? shift : 0,
      axis === 2 ? shift : 0,
    ]);
  }
  match_coord(other: Mobject | Vec3, dim: number, direction: Vec3 = ORIGIN) {
    const value =
      other instanceof Mobject
        ? other.get_coord(dim, direction)
        : at(other, dim < 0 ? dim + 3 : dim);
    return this.set_coord(value, dim, direction);
  }
  rescale_to_fit(
    length: number,
    dim: number,
    stretch = false,
    about_point?: Vec3,
  ) {
    const old = this.length_over_dim(dim);
    if (old === 0) return this;
    return stretch
      ? this.stretch(length / old, dim, about_point)
      : this.scale(length / old, about_point);
  }
  match_dim_size(m: Mobject, dim: number, stretch = false, about_point?: Vec3) {
    return this.rescale_to_fit(
      m.length_over_dim(dim),
      dim,
      stretch,
      about_point,
    );
  }
  set_shape(
    width?: number,
    height?: number,
    depth?: number,
    about_point?: Vec3,
  ) {
    if (width !== undefined) this.set_width(width, true, about_point);
    if (height !== undefined) this.set_height(height, true, about_point);
    if (depth !== undefined) this.set_depth(depth, true, about_point);
    return this;
  }
  surround(
    other: Mobject,
    dim_to_match = 0,
    stretch = false,
    buff = MED_SMALL_BUFF,
  ) {
    this.replace(other, dim_to_match, stretch);
    const length = other.length_over_dim(dim_to_match);
    if (!length) throw new RangeError("Cannot surround zero extent");
    return this.scale((length + buff) / length);
  }
  put_start_on(point: Vec3) {
    return this.shift(sub(point, this.get_start()));
  }
  put_end_on(point: Vec3) {
    return this.shift(sub(point, this.get_end()));
  }
  put_start_and_end_on(start: Vec3, end: Vec3) {
    const [a, b] = this.get_start_and_end(),
      current = sub(b, a),
      goal = sub(end, start);
    if (get_norm(current) === 0)
      throw new RangeError("Cannot position endpoints of closed loop");
    const inclination = ([x, y, z]: Vec3) => Math.atan2(z, Math.hypot(x, y));
    this.scale(get_norm(goal) / get_norm(current), a);
    this.rotate(angle_of_vector(goal) - angle_of_vector(current));
    this.rotate(inclination(current) - inclination(goal), [
      -goal[1],
      goal[0],
      0,
    ]);
    return this.shift(sub(start, this.get_start()));
  }
  replace(other: Mobject, dim_to_match = 0, stretch = false) {
    if (!other.has_points() && !other.submobjects.length) return this.scale(0);
    if (stretch) this.set_shape(...other.get_shape());
    else this.match_dim_size(other, dim_to_match);
    return this.move_to(other);
  }
  space_out_submobjects(factor = 1.5, about_point?: Vec3) {
    if (!Number.isFinite(factor) || !factor)
      throw new RangeError("Invalid spacing factor");
    this.scale(factor, about_point);
    for (const child of this.children) child.scale(1 / factor);
    return this;
  }
  get_x(direction?: Vec3) {
    return this.get_coord(0, direction);
  }
  set_x(value: number, direction?: Vec3) {
    return this.set_coord(value, 0, direction);
  }
  match_x(other: Mobject | Vec3, direction?: Vec3) {
    return this.match_coord(other, 0, direction);
  }
  set_width(value: number, stretch = false, about_point?: Vec3) {
    return this.rescale_to_fit(value, 0, stretch, about_point);
  }
  stretch_to_fit_width(value: number, about_point?: Vec3) {
    return this.set_width(value, true, about_point);
  }
  match_width(other: Mobject, stretch = false, about_point?: Vec3) {
    return this.match_dim_size(other, 0, stretch, about_point);
  }
  set_max_width(value: number, stretch = false, about_point?: Vec3) {
    return this.get_width() > value
      ? this.set_width(value, stretch, about_point)
      : this;
  }
  set_min_width(value: number, stretch = false, about_point?: Vec3) {
    return this.get_width() < value
      ? this.set_width(value, stretch, about_point)
      : this;
  }
  get_y(direction?: Vec3) {
    return this.get_coord(1, direction);
  }
  set_y(value: number, direction?: Vec3) {
    return this.set_coord(value, 1, direction);
  }
  match_y(other: Mobject | Vec3, direction?: Vec3) {
    return this.match_coord(other, 1, direction);
  }
  set_height(value: number, stretch = false, about_point?: Vec3) {
    return this.rescale_to_fit(value, 1, stretch, about_point);
  }
  stretch_to_fit_height(value: number, about_point?: Vec3) {
    return this.set_height(value, true, about_point);
  }
  match_height(other: Mobject, stretch = false, about_point?: Vec3) {
    return this.match_dim_size(other, 1, stretch, about_point);
  }
  set_max_height(value: number, stretch = false, about_point?: Vec3) {
    return this.get_height() > value
      ? this.set_height(value, stretch, about_point)
      : this;
  }
  set_min_height(value: number, stretch = false, about_point?: Vec3) {
    return this.get_height() < value
      ? this.set_height(value, stretch, about_point)
      : this;
  }
  get_z(direction?: Vec3) {
    return this.get_coord(2, direction);
  }
  set_z(value: number, direction?: Vec3) {
    return this.set_coord(value, 2, direction);
  }
  match_z(other: Mobject | Vec3, direction?: Vec3) {
    return this.match_coord(other, 2, direction);
  }
  set_depth(value: number, stretch = false, about_point?: Vec3) {
    return this.rescale_to_fit(value, 2, stretch, about_point);
  }
  stretch_to_fit_depth(value: number, about_point?: Vec3) {
    return this.set_depth(value, true, about_point);
  }
  match_depth(other: Mobject, stretch = false, about_point?: Vec3) {
    return this.match_dim_size(other, 2, stretch, about_point);
  }
  set_max_depth(value: number, stretch = false, about_point?: Vec3) {
    return this.get_depth() > value
      ? this.set_depth(value, stretch, about_point)
      : this;
  }
  set_min_depth(value: number, stretch = false, about_point?: Vec3) {
    return this.get_depth() < value
      ? this.set_depth(value, stretch, about_point)
      : this;
  }
  get_width() {
    const [a, , b] = this.get_bounding_box();
    return b[0] - a[0];
  }
  get_height() {
    const [a, , b] = this.get_bounding_box();
    return b[1] - a[1];
  }
  get_depth() {
    const [a, , b] = this.get_bounding_box();
    return b[2] - a[2];
  }
  protected transform_point_rows(moved: (rows: readonly Vec3[]) => Vec3[]) {
    if (this.has_points()) this.points = moved(this.points);
  }
  apply_points_function(
    func: (points: readonly Vec3[]) => readonly Vec3[],
    about_point: Vec3 | null = null,
    about_edge: Vec3 | null = ORIGIN,
    works_on_bounding_box = false,
  ) {
    const origin =
      about_point ??
      (about_edge === null ? null : this.get_bounding_box_point(about_edge));
    const moved = (points: readonly Vec3[]) => {
      const rows = func(
        points.map((p) => (origin ? point(sub(p, origin)) : point(p))),
      );
      if (rows.length !== points.length && rows.length !== 1)
        throw new RangeError(
          "Point transform must preserve row count or broadcast one row",
        );
      return points.map((_, i) => {
        const row = at(rows, rows.length === 1 ? 0 : i);
        if (row.length !== 3) throw new RangeError("Expected XYZ output rows");
        return point(origin ? add(row, origin) : row);
      });
    };
    const boxes = new Map<Mobject, Box>();
    for (const mob of this.get_family()) {
      const box = works_on_bounding_box
        ? (boxes.get(mob) ?? mob.get_bounding_box())
        : undefined;
      mob.transform_point_rows(moved);
      if (box) {
        const corners = moved([box[0], box[2]]);
        const p = at(corners, 0),
          q = at(corners, 1);
        const lo: Vec3 = [
          Math.min(p[0], q[0]),
          Math.min(p[1], q[1]),
          Math.min(p[2], q[2]),
        ];
        const hi: Vec3 = [
          Math.max(p[0], q[0]),
          Math.max(p[1], q[1]),
          Math.max(p[2], q[2]),
        ];
        boxes.set(mob, [lo, mul(add(lo, hi), 0.5), hi]);
      }
    }
    // Child point writes have now invalidated the old parent boxes.
    for (const [mob, box] of boxes)
      if (mob.can_cache_family()) boundsCache.set(mob, box);
    return this;
  }
  protected transform_points(fn: (p: Vec3) => Vec3) {
    this.points = this.points.map((p) => point(fn(p)));
  }
  apply_function_to_position(fn: (p: Vec3) => Vec3) {
    return this.move_to(fn(this.get_center()));
  }
  apply_function_to_submobject_positions(fn: (p: Vec3) => Vec3) {
    for (const child of this.submobjects) child.apply_function_to_position(fn);
    return this;
  }
  wag(direction: Vec3 = RIGHT, axis: Vec3 = DOWN, wag_factor = 1) {
    for (const mob of this.family_members_with_points()) {
      const points = mob.get_points(),
        projections = points.map((p) => dot(p, axis));
      let lo = Infinity,
        hi = -Infinity;
      for (const x of projections) {
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      if (hi === lo)
        throw new RangeError("Wag requires a nonconstant projection");
      mob.set_points(
        points.map((p, i) =>
          add(
            p,
            mul(
              direction,
              ((at(projections, i) - lo) / (hi - lo)) ** wag_factor,
            ),
          ),
        ),
      );
    }
    return this;
  }
  apply_function(fn: (p: Vec3) => Vec3) {
    return this.map_family_points(fn);
  }
  apply_complex_function(fn: ComplexMap) {
    return this.apply_function(([real, imag, z]) => {
      const w = fn({ real, imag });
      return typeof w === "number" ? [w, 0, z] : [w.real, w.imag, z];
    });
  }
  apply_matrix(matrix: LinearMap, about_point: Vec3 = ORIGIN) {
    const cols = matrix[0]?.length;
    if (
      !cols ||
      cols > 3 ||
      matrix.length > 3 ||
      matrix.some((r) => r.length !== cols || !r.every(Number.isFinite))
    )
      throw new RangeError("Expected a finite rectangular matrix up to 3x3");
    const row = (i: number): Vec3 => [
      matrix[i]?.[0] ?? Number(i === 0),
      matrix[i]?.[1] ?? Number(i === 1),
      matrix[i]?.[2] ?? Number(i === 2),
    ];
    const rows = [row(0), row(1), row(2)] as const;
    return this.map_family_points((p) =>
      add(about_point, matvec(rows, sub(p, about_point))),
    );
  }
  // Only arbitrary functions request nonlinear smoothing; affine transforms
  // must leave handles and topology intact even on a prepared plane.
  private map_family_points(fn: (p: Vec3) => Vec3) {
    for (const m of this.get_family()) m.transform_points(fn);
    return this;
  }
  shift(vector: Vec3) {
    return this.map_family_points((p) => add(p, vector));
  }
  move_to(
    target: Mobject | Vec3,
    aligned_edge: Vec3 = ORIGIN,
    coor_mask: Vec3 = [1, 1, 1],
  ) {
    const to =
      target instanceof Mobject
        ? target.get_bounding_box_point(aligned_edge)
        : target;
    const d = sub(to, this.get_bounding_box_point(aligned_edge));
    return this.shift([
      d[0] * coor_mask[0],
      d[1] * coor_mask[1],
      d[2] * coor_mask[2],
    ]);
  }
  align_to(target: Mobject | Vec3, direction: Vec3 = ORIGIN) {
    return this.move_to(target, direction, [
      direction[0] ? 1 : 0,
      direction[1] ? 1 : 0,
      direction[2] ? 1 : 0,
    ]);
  }
  next_to(
    target: Mobject | Vec3,
    direction: Vec3 = RIGHT,
    buff = DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
    aligned_edge: Vec3 = ORIGIN,
  ) {
    const to =
      target instanceof Mobject
        ? target.get_bounding_box_point(add(aligned_edge, direction))
        : target;
    return this.move_to(
      add(to, mul(direction, buff)),
      sub(aligned_edge, direction),
    );
  }
  arrange(
    direction: Vec3 = RIGHT,
    center = true,
    buff = DEFAULT_MOBJECT_TO_MOBJECT_BUFF,
    aligned_edge: Vec3 = ORIGIN,
  ) {
    for (let i = 1; i < this.children.length; i++)
      at(this.children, i).next_to(
        at(this.children, i - 1),
        direction,
        buff,
        aligned_edge,
      );
    if (center) this.center();
    return this;
  }
  arrange_in_grid(n_rows?: number, n_cols?: number, options: GridLayout = {}) {
    checkKeys(options, [
      "buff",
      "h_buff",
      "v_buff",
      "buff_ratio",
      "h_buff_ratio",
      "v_buff_ratio",
      "aligned_edge",
      "fill_rows_first",
    ]);
    const count = this.children.length;
    const first = at(this.children, 0);
    const rows =
      n_rows ??
      Math.floor(n_cols === undefined ? Math.sqrt(count) : count / n_cols);
    const cols = n_cols ?? Math.floor(count / rows);
    const rowFirst = options.fill_rows_first ?? true;
    const divisor = rowFirst ? cols : rows;
    if (!Number.isSafeInteger(divisor) || divisor < 1)
      throw new RangeError("Invalid grid stride");
    const horizontal =
      options.buff ??
      options.h_buff ??
      (options.buff_ratio ?? options.h_buff_ratio ?? 0.5) * first.get_width();
    const vertical =
      options.buff ??
      options.v_buff ??
      (options.buff_ratio ?? options.v_buff_ratio ?? 0.5) * first.get_height();
    let w = 0,
      h = 0;
    for (const child of this.children) {
      w = Math.max(w, child.get_width());
      h = Math.max(h, child.get_height());
    }
    this.children.forEach((child, i) => {
      const a = i % divisor,
        b = Math.floor(i / divisor);
      child
        .move_to(ORIGIN, options.aligned_edge)
        .shift([
          (rowFirst ? a : b) * (w + horizontal),
          -(rowFirst ? b : a) * (h + vertical),
          0,
        ]);
    });
    return this.center();
  }
  arrange_to_fit_dim(length: number, dim: number, about_edge: Vec3 = ORIGIN) {
    const count = this.children.length;
    if (count <= 1) return;
    const ref = this.get_bounding_box_point(about_edge);
    const total = this.children.reduce(
      (sum, m) => sum + m.length_over_dim(dim),
      0,
    );
    const spacing = (length - total) / (count - 1);
    const edge = at([LEFT, DOWN, IN], dim < 0 ? dim + 3 : dim);
    let x = 0;
    for (const child of this.children) {
      child.set_coord(x, dim, edge);
      x += child.length_over_dim(dim) + spacing;
    }
    return this.move_to(ref, about_edge);
  }
  arrange_to_fit_width(width: number, edge?: Vec3) {
    return this.arrange_to_fit_dim(width, 0, edge);
  }
  arrange_to_fit_height(height: number, edge?: Vec3) {
    return this.arrange_to_fit_dim(height, 1, edge);
  }
  arrange_to_fit_depth(depth: number, edge?: Vec3) {
    return this.arrange_to_fit_dim(depth, 2, edge);
  }
  sort(
    point_to_num_func: (p: Vec3) => number = (p) => p[0],
    submob_func?: (m: Mobject) => number,
  ) {
    const keyed = this.children.map((m) => ({
      m,
      key: submob_func ? submob_func(m) : point_to_num_func(m.get_center()),
    }));
    this.children = keyed.sort((a, b) => a.key - b.key).map((entry) => entry.m);
    return this.note_changed_family(true);
  }
  shuffle(recurse = false, random?: () => number) {
    if (recurse) for (const child of this.children) child.shuffle(true, random);
    shuffleInPlace(this.children, random);
    return this.note_changed_family(true);
  }
  get_group_class(): new (...objects: Mobject[]) => Mobject {
    return Group;
  }
  replicate(n: number) {
    if (!Number.isSafeInteger(n)) throw new RangeError("Invalid copy count");
    const GroupType = this.get_group_class();
    return new GroupType(...Array.from({ length: n }, () => this.copy()));
  }
  get_grid(
    rows: number,
    cols: number,
    {
      height,
      width,
      group_by_rows,
      group_by_cols,
      ...layout
    }: GridOptions = {},
  ) {
    if (
      !Number.isSafeInteger(rows) ||
      !Number.isSafeInteger(cols) ||
      rows < 1 ||
      cols < 1
    )
      throw new RangeError("Expected positive grid dimensions");
    const grid = this.replicate(rows * cols);
    if (group_by_cols) layout.fill_rows_first = false;
    grid.arrange_in_grid(rows, cols, layout);
    if (height !== undefined) grid.set_height(height);
    // The pinned get_grid calls set_height even for the width keyword.
    if (width !== undefined) grid.set_height(width);
    if (!group_by_rows && !group_by_cols) return grid;
    const GroupType = this.get_group_class();
    const size = group_by_rows ? cols : rows;
    const groups: Mobject[] = [];
    const children = grid.submobjects.slice();
    grid.clear();
    for (let i = 0; i < children.length; i += size)
      groups.push(new GroupType(...children.slice(i, i + size)));
    return new GroupType(...groups);
  }
  center() {
    return this.move_to(ORIGIN);
  }
  stretch(factor: number, dim: number, about: Vec3 = this.get_center()) {
    if (!Number.isFinite(factor))
      throw new RangeError("Invalid stretch factor");
    const axis = dim < 0 ? dim + 3 : dim;
    if (axis !== 0 && axis !== 1 && axis !== 2)
      throw new RangeError("Invalid stretch dimension");
    return this.map_family_points((p) => {
      const out: [number, number, number] = [...p];
      out[axis] = about[axis] + factor * (p[axis] - about[axis]);
      return out;
    });
  }
  stretch_about_point(factor: number, dim: number, point: Vec3) {
    return this.stretch(factor, dim, point);
  }
  stretch_in_place(factor: number, dim: number) {
    return this.stretch(factor, dim);
  }
  scale(factor: number, about: Vec3 = this.get_center()) {
    return this.map_family_points((p) =>
      add(about, mul(sub(p, about), Math.max(factor, 1e-8))),
    );
  }
  rotate(angle: number, axis: Vec3 = OUT, about: Vec3 = this.get_center()) {
    return this.map_family_points((p) =>
      add(about, rotate_vector(sub(p, about), angle, axis)),
    );
  }
  flip(axis: Vec3 = UP, about?: Vec3) {
    return this.rotate(Math.PI, axis, about);
  }
  rotate_about_origin(angle: number, axis: Vec3 = OUT) {
    return this.rotate(angle, axis, ORIGIN);
  }
  set_submobject_colors_by_gradient(...colors: string[]) {
    if (!colors.length) throw new RangeError("Need at least one color");
    if (colors.length === 1) return this.set_color(at(colors, 0));
    color_gradient(colors, this.children.length).forEach((color, i) =>
      at(this.children, i).set_color(color),
    );
    return this;
  }
  set_color(color: string, opacity?: number, recurse = true) {
    const change = (c: RGBA) => rgba(color, opacity ?? c[3]);
    this.defaultColor = change(this.defaultColor);
    this.colors =
      opacity === undefined
        ? this.colors.map(change)
        : Array<RGBA>(this.colors.length).fill(this.defaultColor);
    if (recurse) for (const child of this.children) child.set_color(color);
    return this;
  }
  set_opacity(opacity: number, recurse = true) {
    const change = ([r, g, b]: RGBA): RGBA => [r, g, b, Math.fround(opacity)];
    this.defaultColor = change(this.defaultColor);
    this.colors = this.colors.map(change);
    if (recurse) for (const child of this.children) child.set_opacity(opacity);
    return this;
  }
  get_opacity() {
    return at(this.colors, 0)[3];
  }
  get_color() {
    return (
      "#" +
      at(this.colors, 0)
        .slice(0, 3)
        .map((c) =>
          Math.round(255 * c)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
        .toUpperCase()
    );
  }
  get_opacities() {
    return this.colors.map((c) => c[3]);
  }
  fade(darkness = 0.5, recurse = true) {
    return this.set_opacity(1 - darkness, recurse);
  }
  match_style(other: Mobject) {
    return this.set_color(other.get_color())
      .set_opacity(other.get_opacity())
      .set_shading(...other.get_shading());
  }
  protected get rgba_attribute(): string | null {
    return "rgba";
  }
  private color_targets(name: string, recurse: boolean) {
    const members = this.get_family(recurse);
    for (const m of members)
      if (m.rgba_attribute !== name)
        throw new TypeError(
          m.constructor.name + " has no color attribute " + name,
        );
    return members;
  }
  set_rgba_array(records: readonly RGBA[], name = "rgba", recurse = false) {
    const members = this.color_targets(name, recurse);
    for (const m of members)
      if (records.length !== 1 && records.length !== m.points.length)
        throw new RangeError("Expected one RGBA or one per point");
    for (const m of members)
      m.colors = m.points.map((_, i) =>
        rgba32(at(records, records.length === 1 ? 0 : i)),
      );
    return this;
  }
  set_rgba_array_by_color(
    color?: string | readonly string[] | null,
    opacity?: number | readonly number[] | null,
    name = "rgba",
    recurse = true,
  ) {
    const palette =
      color == null
        ? undefined
        : (typeof color === "string" ? [color] : color).map(color_to_rgb);
    const alpha =
      opacity == null
        ? undefined
        : Float64Array.from(typeof opacity === "number" ? [opacity] : opacity);
    if (palette?.length === 0 || alpha?.length === 0)
      throw new RangeError("Empty color or opacity sequence");
    for (const m of this.color_targets(name, recurse)) {
      const n = m.colors.length;
      const opacities = alpha && resize_with_interpolation(alpha, n);
      m.colors = m.colors.map(([r, g, b, a], i) => {
        const rgb: Vec3 = palette
          ? rgb_gradient(palette, i / Math.max(1, n - 1))
          : [r, g, b];
        return rgba32([...rgb, opacities?.[i] ?? a]);
      });
    }
    return this;
  }
  set_color_by_gradient(...colors: string[]) {
    if (!this.has_points())
      return this.set_submobject_colors_by_gradient(...colors);
    this.set_rgba_array_by_color(colors, undefined, "rgba", false);
    for (const child of this.submobjects)
      child.set_color_by_gradient(...colors);
    return this;
  }
  set_color_by_rgba_func(
    fn: (points: readonly Vec3[]) => readonly RGBA[],
    recurse = true,
  ) {
    for (const m of this.get_family(recurse))
      m.set_rgba_array(fn(m.get_points()));
    return this;
  }
  set_color_by_rgb_func(
    fn: (points: readonly Vec3[]) => readonly Vec3[],
    opacity = 1,
    recurse = true,
  ) {
    return this.set_color_by_rgba_func(
      (points) => fn(points).map(([r, g, b]) => [r, g, b, opacity]),
      recurse,
    );
  }
  get_rgba_array(): readonly RGBA[] {
    return this.colors;
  }
  // Prototype copy bypasses constructors; subclasses with mutable extension state
  // should override copy() and detach their own fields after super.copy().
  static stash_mobject_pointers<T extends Mobject, A extends unknown[], R>(
    func: (this: T, ...args: A) => R,
  ) {
    return function (this: T, ...args: A) {
      const { owners, target, saved_state } = this;
      this.owners = [];
      this.target = undefined;
      this.saved_state = undefined;
      try {
        return func.apply(this, args);
      } finally {
        this.owners = owners;
        this.target = target;
        this.saved_state = saved_state;
      }
    };
  }
  serialize(): Uint8Array {
    return Mobject.stash_mobject_pointers(function (this: Mobject) {
      return encodeSnapshot(this, (v) => v instanceof Mobject);
    }).call(this);
  }
  /** Accept trusted snapshots of a compatible family, not Python pickle bytes. */
  deserialize(data: Uint8Array): this {
    return this.become(decodeSnapshot(data, this, this.get_family()));
  }
  deepcopy(): this {
    const result: this = Object.create(Object.getPrototypeOf(this));
    return copyGraph(
      this,
      result,
      (v) =>
        v instanceof Mobject ||
        v instanceof Updater ||
        v instanceof EventListener,
      new Map<PropertyKey, unknown>([
        ["owners", []],
        ["target", undefined],
        ["saved_state", undefined],
      ]),
    );
  }
  copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result: this = Object.create(Object.getPrototypeOf(this));
    Object.assign(result, this);
    result.children = [];
    result.owners = [];
    result.saved_state = undefined;
    result.target = undefined;
    result.updaters = this.updaters.slice();
    result.event_listners = this.event_listners.slice();
    result.points = this.points.map(point);
    result.colors = this.colors.map((c) => [...c]);
    for (const child of this.children) result.add(child.copy());
    // Python remaps direct attributes that point inside the copied family,
    // not arbitrary lists or references to objects outside the family.
    const fields: [string, unknown][] = Object.entries(this);
    const aliases = fields.filter(
      (entry): entry is [string, Mobject] =>
        entry[1] instanceof Mobject && entry[1] !== this,
    );
    if (aliases.length) {
      const source = this.get_family(),
        dest = result.get_family();
      for (const [key, value] of aliases) {
        if (key === "target" || key === "saved_state") continue;
        const index = source.indexOf(value);
        if (index >= 0)
          Object.defineProperty(result, key, {
            value: at(dest, index),
            enumerable: true,
            configurable: true,
            writable: true,
          });
      }
    }
    const box = boundsCache.get(this);
    if (box) boundsCache.set(result, [[...box[0]], [...box[1]], [...box[2]]]);
    return result;
  }
  generate_target(use_deepcopy = false): this {
    this.target = this.copy(use_deepcopy);
    this.target.saved_state = this.saved_state;
    return this.target;
  }
  get always() {
    return new UpdaterBuilder<false>(this);
  }
  get f_always() {
    return new UpdaterBuilder<true>(this);
  }
  get animate(): AnimationBuilder {
    return new AnimationBuilder(this);
  }
  save_state(use_deepcopy = false) {
    this.saved_state = this.copy(use_deepcopy);
    this.saved_state.target = this.target;
    return this;
  }
  restore(): this {
    if (!this.saved_state) throw new Error("No saved state");
    return this.become(this.saved_state);
  }
  protected copy_data(other: Mobject) {
    this.replacements = other.replacements;
    this.colorProgram = other.colorProgram;
    this.colorTarget = other.colorTarget;
    this.textureFilter = other.textureFilter;
    this.planes = other.planes;
    this.shading = other.shading;
    this.fixed = other.fixed;
    this.depth_test = other.depth_test;
    this.points = other.points.map(point);
    this.colors = other.colors.map((c) => [...c]);
    this.defaultColor = other.defaultColor;
  }
  protected accepts_data(other: Mobject): boolean {
    return (
      this.copy_data === other.copy_data &&
      this.data_dtype === other.data_dtype &&
      this.uniform_layout === other.uniform_layout
    );
  }
  become(other: Mobject, match_updaters = false) {
    this.align_family(other);
    const a = this.get_family(),
      b = other.get_family();
    if (
      a.length !== b.length ||
      a.some(
        (m, i) =>
          !m.accepts_data(at(b, i)) ||
          m.children.length !== at(b, i).children.length,
      )
    )
      throw new Error("Cannot become an unaligned family");
    a.forEach((m, i) => m.copy_data(at(b, i)));
    a.forEach((m, i) => {
      const box = boundsCache.get(at(b, i));
      if (box && m.can_cache_family())
        boundsCache.set(m, [[...box[0]], [...box[1]], [...box[2]]]);
    });
    // Named family references belong to the receiver's existing objects.
    // Match the first occurrence of a shared member, as Python list.index does.
    const fields: [string, unknown][] = Object.entries(other);
    for (const [key, value] of fields) {
      if (!(value instanceof Mobject)) continue;
      const index = b.indexOf(value);
      if (index >= 0)
        Object.defineProperty(this, key, {
          value: at(a, index),
          writable: true,
          configurable: true,
          enumerable: true,
        });
    }
    if (match_updaters) this.match_updaters(other);
    return this;
  }
  is_aligned_with(other: Mobject): boolean {
    return (
      this.points.length === other.points.length &&
      this.children.length === other.children.length &&
      this.children.every((c, i) => c.is_aligned_with(at(other.children, i)))
    );
  }
  invisible_copy() {
    return this.copy().set_opacity(0);
  }
  add_n_more_submobjects(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1e6)
      throw new RangeError("Invalid subobject count");
    if (!n) return this;
    const old = this.children.slice();
    if (!old.length) {
      const empty = this.copy().set_points([this.get_center()]);
      for (let j = 0; j < n; j++) this.add(empty.copy());
      return this;
    }
    const total = old.length + n;
    const next: Mobject[] = [];
    let previous = -1;
    for (let j = 0; j < total; j++) {
      const index = Math.floor((j * old.length) / total);
      const child = at(old, index);
      next.push(previous === index ? child.invisible_copy() : child);
      previous = index;
    }
    // Original children retain parent identity and parent order.
    for (const child of next)
      if (!child.owners.includes(this)) child.owners.push(this);
    this.children = next;
    return this.note_changed_family();
  }
  align_family(other: Mobject) {
    const delta = other.children.length - this.children.length;
    if (delta > 0) this.add_n_more_submobjects(delta);
    if (delta < 0) other.add_n_more_submobjects(-delta);
    this.children.forEach((c, i) => c.align_family(at(other.children, i)));
    return this;
  }
  align_points(other: Mobject) {
    const n = Math.max(this.points.length, other.points.length);
    for (const obj of [this, other])
      if (obj.points.length !== n)
        obj.set_points(resize(obj.points, n, ORIGIN));
    return this;
  }
  align_data(other: Mobject) {
    const target = other.get_family();
    this.get_family().forEach((m, i) => m.align_points(at(target, i)));
    return this;
  }
  align_data_and_family(other: Mobject) {
    return this.align_family(other).align_data(other);
  }
  protected same_interpolation_data(other: Mobject) {
    return (
      this.points.length === other.points.length &&
      this.points.every(
        (p, i) =>
          equalComponents(p, at(other.points, i)) &&
          equalComponents(at(this.colors, i), at(other.colors, i)),
      )
    );
  }
  get skip_box_interpolation() {
    return skips.get(this)?.box ?? false;
  }
  protected get skip_data_interpolation() {
    return skips.get(this)?.data ?? false;
  }
  protected get skip_uniform_interpolation() {
    return skips.get(this)?.uniforms ?? false;
  }
  prepare_interpolation(start: Mobject, end: Mobject) {
    const left = start.get_family(),
      right = end.get_family();
    for (const [i, member] of this.get_family().entries()) {
      const a = left[i],
        b = right[i];
      if (!a || !b) break;
      const leftBox = a.get_bounding_box(),
        rightBox = b.get_bounding_box();
      skips.set(member, {
        box: leftBox.every((row, j) => equalComponents(row, at(rightBox, j))),
        data: a.same_interpolation_data(b) && b.same_interpolation_data(a),
        uniforms: equalComponents(
          a.get_uniforms().array,
          b.get_uniforms().array,
        ),
      });
    }
    return this;
  }
  turn_off_interpolation_skip() {
    for (const member of this.get_family()) skips.delete(member);
    return this;
  }
  interpolate(
    start: Mobject,
    end: Mobject,
    alpha: number,
    path_func: PathFunction = straight_path,
  ) {
    if (start.points.length !== end.points.length)
      throw new Error("Unaligned points");
    if (!this.skip_uniform_interpolation) {
      this.shading = Object.freeze(
        add(mul(start.shading, 1 - alpha), mul(end.shading, alpha)),
      );
      this.fixed = interpolate(start.fixed, end.fixed, alpha);
      if (start.planes === end.planes) this.planes = start.planes;
      else
        this.set_clip_planes_for_family(
          Array.from(
            { length: Math.max(start.planes.length, end.planes.length) },
            (_, i): ClipPlane => {
              const [a, s] = start.planes[i] ?? [ORIGIN, 0],
                [b, t] = end.planes[i] ?? [ORIGIN, 0];
              return [
                add(mul(a, 1 - alpha), mul(b, alpha)),
                interpolate(s, t, alpha),
              ];
            },
          ),
          false,
        );
    }
    const prepared = skips.has(this);
    if (!prepared) this.refresh_bounding_box();
    else if (!this.skip_box_interpolation) {
      // A child may also belong to an unanimated group. Do not drop an
      // animated parent's own interpolated box when its child is sampled.
      for (const parent of this.owners)
        if (!skips.has(parent)) parent.refresh_bounding_box();
    }
    if (!this.skip_data_interpolation) {
      const blend = (a: number, b: number) =>
        Math.fround(
          Math.fround(a * Math.fround(1 - alpha)) +
            Math.fround(b * Math.fround(alpha)),
        );
      if (path_func !== straight_path && start.points.length) {
        const rows = path_func(start.points, end.points, alpha);
        if (rows.length !== start.points.length)
          throw new RangeError("Path changed point count");
        this.pointRows = rows.map(point);
      } else
        this.pointRows = start.points.map((p, i) => {
          const q = at(end.points, i);
          return [blend(p[0], q[0]), blend(p[1], q[1]), blend(p[2], q[2])];
        });
      this.colors = start.colors.map((p, i) => {
        const q = at(end.colors, i);
        return [
          blend(p[0], q[0]),
          blend(p[1], q[1]),
          blend(p[2], q[2]),
          blend(p[3], q[3]),
        ];
      });
    }
    if (!this.skip_box_interpolation) {
      const box = path_func(
        start.get_bounding_box(),
        end.get_bounding_box(),
        alpha,
      );
      if (box.length !== 3)
        throw new RangeError("Expected three bounding box rows");
      if (this.can_cache_family())
        boundsCache.set(this, [at(box, 0), at(box, 1), at(box, 2)]);
    }
    return this;
  }
  add_updater(fn: Updater | BoundUpdater, call = true) {
    this.updaters.push(fn instanceof Updater ? fn : new Updater(fn));
    this.refresh_has_updater_status();
    if (call) this.update();
    return this;
  }
  insert_updater(fn: Updater | BoundUpdater, index = 0) {
    if (!Number.isSafeInteger(index))
      throw new RangeError("Invalid updater index");
    this.updaters.splice(
      index,
      0,
      fn instanceof Updater ? fn : new Updater(fn),
    );
    return this.refresh_has_updater_status();
  }
  match_updaters(other: Mobject) {
    this.updaters = other.updaters.slice();
    return this.refresh_has_updater_status();
  }
  private updater_status() {
    const cached = updaterCache.get(this);
    if (cached) return cached;
    const family = this.get_family();
    const status = {
      anyUpdater: family.some((m) => m.updaters.length > 0),
      timed: family.some((m) => m.updaters.some((fn) => fn.takes_dt)),
    };
    if (this.can_cache_family()) updaterCache.set(this, status);
    return status;
  }
  has_time_based_updaters(): boolean {
    return this.updater_status().timed;
  }
  remove_updater(fn: Updater | BoundUpdater) {
    this.updaters = this.updaters.filter((f) => f !== fn && f.func !== fn);
    return this.refresh_has_updater_status();
  }
  get_updaters() {
    return this.updaters.map((u) => u.func);
  }
  has_updaters(): boolean {
    return this.updater_status().anyUpdater;
  }
  clear_updaters(recurse = true) {
    for (const m of this.get_family(recurse)) {
      if (!m.updaters.length) continue;
      m.updaters = [];
      m.refresh_has_updater_status();
    }
    return this;
  }
  suspend_updating(recurse = true) {
    for (const m of this.get_family(recurse)) m.updating_suspended = true;
    return this;
  }
  resume_updating(recurse = true, call_updater = true) {
    this.updating_suspended = false;
    if (recurse) for (const child of this.children) child.resume_updating();
    for (const parent of this.owners) parent.resume_updating(false, false);
    if (call_updater) this.update(0, recurse);
    return this;
  }
  update(dt = 0, recurse = true, frame_rate?: number) {
    if (this.updating_suspended || !this.has_updaters()) return this;
    if (recurse)
      for (const child of this.children) child.update(dt, true, frame_rate);
    for (const updater of this.updaters) updater.call(this, dt, frame_rate);
    return this;
  }
}
export class Group extends Mobject {
  constructor(...objects: Mobject[]) {
    super();
    this.add(...objects);
  }
}
export class Point extends Mobject {
  constructor(
    location: Vec3 = ORIGIN,
    public artificial_width = 1e-6,
    public artificial_height = 1e-6,
  ) {
    super();
    this.set_points([location]);
  }
  override get_width() {
    return this.artificial_width;
  }
  override get_height() {
    return this.artificial_height;
  }
  get_location() {
    return point(at(this.points, 0));
  }
  set_location(p: Vec3) {
    return this.set_points([p]);
  }
}
type AnimationOptions = import("../animation/transform.js").TransformOptions;
type BuiltAnimation = import("../animation/animation.js").Animation;
export type BoundAnimationMethod = (...args: unknown[]) => unknown;
const animationOverrides = new WeakMap<
  object,
  (m: Mobject, args: readonly unknown[]) => BuiltAnimation
>();

/** Register by unbound method identity. The factory receives the live object,
 * never the target copy. Like the Python decorator, return the factory. */
export function override_animate<A extends unknown[]>(
  method: (...args: A) => unknown,
) {
  return function <T extends Mobject>(
    factory: (m: T, ...args: A) => BuiltAnimation,
  ) {
    if (typeof method !== "function" || typeof factory !== "function")
      throw new TypeError("Expected method and animation factory");
    animationOverrides.set(method, (m, args) =>
      Reflect.apply(factory, undefined, [m, ...args]),
    );
    return factory;
  };
}
export class AnimationBuilder {
  get target(): Mobject {
    const target = this.mobject.target;
    if (!target) throw new Error("Missing animation target");
    return target;
  }
  options: AnimationOptions = {};
  private configured = false;
  get can_pass_args() {
    return !this.configured;
  }
  get anim_args() {
    return this.options;
  }
  readonly methods: BoundAnimationMethod[] = [];
  get is_chaining() {
    return this.methods.length !== 0;
  }
  overridden_animation?: BuiltAnimation;
  // The callback escape hatch has no recoverable method identity. Named
  // methods go through invoke so the registration is looked up on the target.
  private dispatch(method: object, args: readonly unknown[], callback = false) {
    if (typeof method !== "function")
      throw new TypeError("Expected an animation method");
    const override = callback ? undefined : animationOverrides.get(method);
    if (this.overridden_animation || (this.is_chaining && override))
      throw new Error(
        "Method chaining is not supported for overridden animations",
      );
    const target = this.target;
    const bound = (...values: unknown[]): unknown =>
      callback
        ? Reflect.apply(method, undefined, [target])
        : Reflect.apply(method, target, values);
    this.methods.push(bound);
    if (override) this.overridden_animation = override(this.mobject, args);
    else bound(...args);
    return this;
  }
  invoke<A extends unknown[]>(
    method: (...args: A) => unknown,
    ...args: NoInfer<A>
  ) {
    return this.dispatch(method, args);
  }
  constructor(readonly mobject: Mobject) {
    mobject.generate_target();
  }
  set_anim_args(options: AnimationOptions) {
    if (this.configured)
      throw new Error("Animation options may be supplied only once");
    checkKeys(options, [
      "run_time",
      "rate_func",
      "name",
      "time_span",
      "lag_ratio",
      "remover",
      "final_alpha_value",
      "suspend_mobject_updating",
      "path_arc",
      "path_func",
      "path_arc_axis",
    ]);
    this.options = { ...options };
    this.configured = true;
    return this;
  }
  apply(method: (target: Mobject) => void) {
    return this.dispatch(method, [], true);
  }
  apply_points_function(...args: Parameters<Mobject["apply_points_function"]>) {
    return this.invoke(this.target.apply_points_function, ...args);
  }
  wag(direction?: Vec3, axis?: Vec3, factor?: number) {
    return this.invoke(this.target.wag, direction, axis, factor);
  }
  apply_function_to_position(fn: (p: Vec3) => Vec3) {
    return this.invoke(this.target.apply_function_to_position, fn);
  }
  apply_function_to_submobject_positions(fn: (p: Vec3) => Vec3) {
    return this.invoke(this.target.apply_function_to_submobject_positions, fn);
  }
  fade(darkness?: number, recurse?: boolean) {
    return this.invoke(this.target.fade, darkness, recurse);
  }
  put_start_on(p: Vec3) {
    return this.invoke(this.target.put_start_on, p);
  }
  put_end_on(p: Vec3) {
    return this.invoke(this.target.put_end_on, p);
  }
  put_start_and_end_on(a: Vec3, b: Vec3) {
    return this.invoke(this.target.put_start_and_end_on, a, b);
  }
  apply_function(fn: (p: Vec3) => Vec3) {
    return this.invoke(this.target.apply_function, fn);
  }
  apply_complex_function(fn: ComplexMap) {
    return this.invoke(this.target.apply_complex_function, fn);
  }
  apply_matrix(matrix: LinearMap, about_point?: Vec3) {
    return this.invoke(this.target.apply_matrix, matrix, about_point);
  }
  to_corner(corner?: Vec3, buff?: number) {
    return this.invoke(this.target.to_corner, corner, buff);
  }
  to_edge(edge?: Vec3, buff?: number) {
    return this.invoke(this.target.to_edge, edge, buff);
  }
  shift_onto_screen(buff?: number) {
    return this.invoke(this.target.shift_onto_screen, buff);
  }
  set_x(value: number, direction?: Vec3) {
    return this.invoke(this.target.set_x, value, direction);
  }
  set_width(value: number, stretch = false, about_point?: Vec3) {
    return this.invoke(this.target.set_width, value, stretch, about_point);
  }
  set_y(value: number, direction?: Vec3) {
    return this.invoke(this.target.set_y, value, direction);
  }
  set_height(value: number, stretch = false, about_point?: Vec3) {
    return this.invoke(this.target.set_height, value, stretch, about_point);
  }
  set_z(value: number, direction?: Vec3) {
    return this.invoke(this.target.set_z, value, direction);
  }
  set_depth(value: number, stretch = false, about_point?: Vec3) {
    return this.invoke(this.target.set_depth, value, stretch, about_point);
  }
  shift(v: Vec3) {
    return this.invoke(this.target.shift, v);
  }
  align_to(target: Mobject | Vec3, direction?: Vec3) {
    return this.invoke(this.target.align_to, target, direction);
  }
  next_to(
    target: Mobject | Vec3,
    direction?: Vec3,
    buff?: number,
    aligned_edge?: Vec3,
  ) {
    return this.invoke(
      this.target.next_to,
      target,
      direction,
      buff,
      aligned_edge,
    );
  }
  arrange_in_grid(rows?: number, cols?: number, layout?: GridLayout) {
    return this.invoke(this.target.arrange_in_grid, rows, cols, layout);
  }
  arrange_to_fit_dim(length: number, dim: number, edge?: Vec3) {
    return this.invoke(this.target.arrange_to_fit_dim, length, dim, edge);
  }
  arrange_to_fit_width(length: number, edge?: Vec3) {
    return this.invoke(this.target.arrange_to_fit_width, length, edge);
  }
  arrange_to_fit_height(length: number, edge?: Vec3) {
    return this.invoke(this.target.arrange_to_fit_height, length, edge);
  }
  arrange_to_fit_depth(length: number, edge?: Vec3) {
    return this.invoke(this.target.arrange_to_fit_depth, length, edge);
  }
  arrange(
    direction?: Vec3,
    center?: boolean,
    buff?: number,
    aligned_edge?: Vec3,
  ) {
    return this.invoke(
      this.target.arrange,
      direction,
      center,
      buff,
      aligned_edge,
    );
  }
  move_to(v: Mobject | Vec3, edge?: Vec3, mask?: Vec3) {
    return this.invoke(this.target.move_to, v, edge, mask);
  }
  stretch(factor: number, dim: number, about?: Vec3) {
    return this.invoke(this.target.stretch, factor, dim, about);
  }
  scale(s: number, about?: Vec3) {
    return this.invoke(this.target.scale, s, about);
  }
  flip(axis?: Vec3, about?: Vec3) {
    return this.invoke(this.target.flip, axis, about);
  }
  rotate(angle: number, axis?: Vec3, about?: Vec3) {
    return this.invoke(this.target.rotate, angle, axis, about);
  }
  set_color(color: string) {
    return this.invoke(this.target.set_color, color);
  }
  set_opacity(value: number) {
    return this.invoke(this.target.set_opacity, value);
  }
  restore() {
    return this.invoke(this.target.restore);
  }
  set_clip_plane(v: Vec3, t: number, recurse = true) {
    return this.invoke(this.target.set_clip_plane, v, t, recurse);
  }
  set_clip_planes(...pairs: ClipPlane[]) {
    return this.invoke(this.target.set_clip_planes, ...pairs);
  }
  deactivate_clip_plane(recurse = true) {
    return this.invoke(this.target.deactivate_clip_plane, recurse);
  }
  clip_to_box(box: Mobject, recurse = true) {
    return this.invoke(this.target.clip_to_box, box, recurse);
  }
  set_value(value: ComplexValues | boolean | string) {
    if (
      !("set_value" in this.target) ||
      typeof this.target.set_value !== "function"
    )
      throw new TypeError("Target does not support set_value");
    return this.dispatch(this.target.set_value, [value]);
  }
  increment_value(delta: number | ComplexValue) {
    if (
      !("increment_value" in this.target) ||
      typeof this.target.increment_value !== "function"
    )
      throw new TypeError("Target does not support increment_value");
    return this.dispatch(this.target.increment_value, [delta]);
  }
}

// Bounded, chainable counterparts of the two Python __getattr__ builders.
type BoundArg<F extends boolean, T> = F extends true ? () => T : T;
function resolve<T extends Vec3 | Mobject | number | string | undefined>(
  value: T | (() => T),
): T {
  return typeof value === "function" ? value() : value;
}
export class UpdaterBuilder<F extends boolean> {
  constructor(readonly mobject: Mobject) {}
  apply(fn: (m: Mobject) => void) {
    this.mobject.add_updater((m) => fn(m));
    return this;
  }
  shift(v: BoundArg<F, Vec3>) {
    return this.apply((m) => m.shift(resolve(v)));
  }
  move_to(
    p: BoundArg<F, Mobject | Vec3>,
    edge?: BoundArg<F, Vec3>,
    mask?: BoundArg<F, Vec3>,
  ) {
    return this.apply((m) =>
      m.move_to(resolve(p), resolve(edge), resolve(mask)),
    );
  }
  next_to(
    p: BoundArg<F, Mobject | Vec3>,
    direction?: BoundArg<F, Vec3>,
    buff?: BoundArg<F, number>,
    edge?: BoundArg<F, Vec3>,
  ) {
    return this.apply((m) =>
      m.next_to(resolve(p), resolve(direction), resolve(buff), resolve(edge)),
    );
  }
  align_to(p: BoundArg<F, Mobject | Vec3>, direction?: BoundArg<F, Vec3>) {
    return this.apply((m) => m.align_to(resolve(p), resolve(direction)));
  }
  rotate(
    angle: BoundArg<F, number>,
    axis?: BoundArg<F, Vec3>,
    about?: BoundArg<F, Vec3>,
  ) {
    return this.apply((m) =>
      m.rotate(resolve(angle), resolve(axis), resolve(about)),
    );
  }
  scale(factor: BoundArg<F, number>, about?: BoundArg<F, Vec3>) {
    return this.apply((m) => m.scale(resolve(factor), resolve(about)));
  }
  set_color(color: BoundArg<F, string>) {
    return this.apply((m) => m.set_color(resolve(color)));
  }
  set_opacity(opacity: BoundArg<F, number>) {
    return this.apply((m) => m.set_opacity(resolve(opacity)));
  }
  set_x(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_x(resolve(value)));
  }
  set_y(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_y(resolve(value)));
  }
  set_z(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_z(resolve(value)));
  }
  set_width(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_width(resolve(value)));
  }
  set_height(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_height(resolve(value)));
  }
  set_depth(value: BoundArg<F, number>) {
    return this.apply((m) => m.set_depth(resolve(value)));
  }
}
