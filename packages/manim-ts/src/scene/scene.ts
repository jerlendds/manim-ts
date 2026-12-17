import { seedSceneRandom } from "../utils/random.js";
import { Mobject, Point, Group } from "../mobject/mobject.js";
import {
  type AnimationType,
  Animation,
  prepare_animation,
  type AnimationOptions,
} from "../animation/animation.js";
import {
  type Frame,
  type SnapshotRenderer,
  Camera,
  ThreeDCamera,
} from "../camera/camera.js";
import { defaults } from "../defaults.js";
import { RasterImage } from "../mobject/types/image.js";
import { color_to_rgba } from "../utils/color.js";
import { type Vec3, mul } from "../utils/math.js";
import { EVENT_DISPATCHER } from "../event_handler/event-dispatcher.js";
import { EventType } from "../event_handler/event-type.js";
import { Mods, Keys } from "../event-keys.js";
import { Transform } from "../animation/transform.js";
import { CameraFrame } from "../camera/camera-frame.js";
import { positive } from "../utils/validation.js";
import {
  extract_mobject_family_members,
  recursive_mobject_remove,
} from "../utils/iterables.js";
import { VMobject, VGroup } from "../mobject/types/vector.js";

export type PlayOptions = Pick<
  AnimationOptions,
  "run_time" | "rate_func" | "lag_ratio"
>;

function timedAnimations(
  inputs: readonly AnimationType[],
  { run_time, rate_func, lag_ratio }: PlayOptions,
) {
  const animations = inputs.map(prepare_animation);
  for (const animation of animations)
    animation.update_rate_info(run_time, rate_func, lag_ratio);
  return animations;
}

export class SceneState {
  readonly time: number;
  readonly num_plays: number;
  private readonly roots: readonly { m: Mobject; copy: Mobject }[];
  constructor(scene: Scene, ignore: readonly Mobject[] = []) {
    this.time = scene.time;
    this.num_plays = scene.num_plays;
    const prior = scene.undo_stack.at(-1);
    this.roots = [...new Set(scene.mobjects)]
      .filter((m) => !ignore.includes(m))
      .map((m) => {
        const previous = prior?.roots.find((entry) => entry.m === m)?.copy;
        return {
          m,
          copy: previous && previous.looks_identical(m) ? previous : m.copy(),
        };
      });
  }
  mobjects_match(state: SceneState) {
    return (
      this.roots.length === state.roots.length &&
      this.roots.every(
        ({ m, copy }, i) =>
          m === state.roots[i]?.m && copy === state.roots[i]?.copy,
      )
    );
  }
  equals(state: SceneState) {
    return (
      this.time === state.time &&
      this.num_plays === state.num_plays &&
      this.mobjects_match(state)
    );
  }
  n_changes(state: SceneState) {
    const copies = new Map(state.roots.map(({ m, copy }) => [m, copy]));
    return this.roots.filter(({ m }) => {
      const other = copies.get(m);
      return !other || !m.looks_identical(other);
    }).length;
  }
  restore_scene(scene: Scene) {
    scene.mobjects = this.roots.map(({ m, copy }) => m.become(copy, true));
    scene.time = this.time;
    scene.num_plays = this.num_plays;
  }
}
export class EndScene extends Error {
  override name = "EndScene";
}
export interface SceneOutput {
  readonly scene: Scene;
  begin(): Promise<void>;
  begin_insert?(): Promise<unknown>;
  end_insert?(): Promise<void>;
  cancel_insert?(): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
  play(...inputs: AnimationType[]): Promise<void>;
  wait(duration?: number, stop?: () => boolean): Promise<void>;
  add_sound(
    path: string,
    time?: number,
    gain?: number,
    gain_to_background?: number,
  ): Promise<void>;
}
export interface EmbedSession {
  launch(): void | Promise<void>;
}
/** The host paces wall time; only Scene advances simulation time. */
export interface Presentation {
  present(frame: Frame | undefined, time: number): Promise<void>;
  /** Consume live records before the timeline advances again. */
  present_scene?(scene: Scene, time: number): Promise<void>;
  focus?(): void;
  renderer?: SnapshotRenderer;
  note?(message: string): void;
  readonly closed: boolean;
}
export interface PresentationOptions {
  presenter_mode?: boolean;
  linger?: boolean;
}
export class Scene {
  static affects_mobject_list<T extends Scene, A extends unknown[]>(
    method: (this: T, ...args: A) => unknown,
  ) {
    return function (this: T, ...args: A) {
      method.apply(this, args);
      return this;
    };
  }
  /** Override on the scene class, before construction. Null leaves both streams alone. */
  static random_seed: number | null = 0;
  readonly random_seed: number | null;
  default_wait_time = defaults().scene.default_wait_time;
  preview_while_skipping = defaults().scene.preview_while_skipping;
  on_resize?(width: number, height: number): void;
  on_show?(): void;
  on_hide?(): void;
  on_close?(): void;
  private presentation?: Presentation;
  private presenting = false;
  private linger = false;
  presenter_mode = false;
  is_window_closing() {
    return this.quit_interaction || !!this.presentation?.closed;
  }
  async run_presented(
    host: Presentation,
    { presenter_mode = false, linger = true }: PresentationOptions = {},
  ) {
    if (this.running || this.busy || this.presentation)
      throw new Error("Scene already running");
    if (host.closed) throw new Error("Presentation host is closed");
    const previous = [this.presenter_mode, this.hold_on_wait] as const;
    this.presentation = host;
    this.presenter_mode = presenter_mode;
    this.hold_on_wait = presenter_mode;
    this.linger = linger;
    try {
      await this.run();
    } finally {
      this.presentation = undefined;
      this.linger = false;
      [this.presenter_mode, this.hold_on_wait] = previous;
    }
  }
  get_window() {
    return this.presentation;
  }
  focus() {
    this.presentation?.focus?.();
  }
  async get_image(
    renderer = this.presentation?.renderer ?? this.camera.renderer,
  ) {
    if (
      renderer &&
      renderer === this.camera.renderer &&
      !this.camera.window &&
      !this.presentation
    )
      return this.camera.get_image();
    return this.camera.at_output_resolution(async () => {
      if (renderer?.render_scene) {
        renderer.render_scene(this.camera, ...this.mobjects);
        return this.camera.get_image(renderer);
      }
      const frame = this.camera.capture(...this.mobjects);
      if (renderer) {
        if (renderer !== this.camera.renderer) renderer.render(frame);
        return this.camera.get_image(renderer);
      }
      if (typeof document === "undefined")
        throw new Error("A snapshot renderer is required outside a browser");
      const { createRenderer } = await import("../renderer/renderer.js");
      const temporary = await createRenderer(
        document.createElement("canvas"),
        "webgl2",
        { samples: this.camera.samples },
      );
      try {
        temporary.render(frame);
        return await this.camera.get_image(temporary);
      } finally {
        temporary.dispose();
      }
    });
  }
  async show(
    display?: (image: RasterImage) => void | Promise<void>,
    renderer = this.presentation?.renderer ?? this.camera.renderer,
  ) {
    if (
      renderer &&
      renderer === this.camera.renderer &&
      !this.camera.window &&
      !this.presentation
    ) {
      if (renderer.render_scene) {
        this.update_mobjects(0);
        renderer.render_scene(this.camera, ...this.mobjects);
      } else this.update_frame(0, true);
    } else this.update_mobjects(0);
    const image = await this.get_image(renderer);
    if (display) return display(image);
    if (typeof document === "undefined")
      throw new Error("A display callback is required outside a browser");
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("A 2D canvas is required for display");
    context.putImageData(
      new ImageData(
        new Uint8ClampedArray(image.pixels().buffer),
        image.width,
        image.height,
      ),
      0,
      0,
    );
    document.body.append(canvas);
  }
  private async show_frame(frame: Frame | undefined) {
    const host = this.presentation;
    if (!host) throw new Error("Missing presentation host");
    if (this.is_window_closing()) throw new EndScene();
    await host.present(frame, this.time);
    if (this.is_window_closing()) throw new EndScene();
  }
  async present_update(dt = 0, force = false) {
    if (!this.presentation?.present_scene) {
      const frame = this.update_frame(dt, force);
      if (this.presentation) await this.show_frame(frame);
      return;
    }
    this.advance_preview(dt);
    if (!this.skip_animations || force) await this.present_records(this.time);
  }
  private async present_records(time: number) {
    const host = this.presentation;
    if (!host?.present_scene) throw new Error("Missing live record host");
    if (this.is_window_closing()) throw new EndScene();
    await host.present_scene(this, time);
    if (this.is_window_closing()) throw new EndScene();
  }
  async hold_loop() {
    if (!this.presentation)
      throw new Error("Presenter holds require run_presented");
    try {
      while (this.hold_on_wait) {
        if (this.is_window_closing()) throw new EndScene();
        await this.present_update(1 / this.fps);
      }
    } finally {
      this.hold_on_wait = true;
    }
  }
  private async present_segment(body: () => Promise<void>) {
    if (this.presenting || this.busy)
      throw new Error("Await previous scene segment");
    this.presenting = true;
    try {
      if (this.presenter_mode && this.num_plays === 0) await this.hold_loop();
      if (this.is_window_closing()) throw new EndScene();
      await body();
      if (this.skip_animations && this.preview_while_skipping) {
        await this.present_update(0, true);
      }
    } finally {
      this.presenting = false;
    }
  }
  private async show_timeline(
    frames: Iterable<{ time: number; frame: Frame } | number>,
  ) {
    for (const step of frames) {
      if (typeof step === "number") {
        this.emit_frame(undefined, step);
        await this.present_records(step);
        continue;
      }
      const { time, frame } = step;
      this.emit_frame(frame, time);
      await this.show_frame(frame);
    }
  }
  private running = false;
  setup(): void | Promise<void> {}
  construct?(): void | Promise<void>;
  async interact() {
    if (!this.presentation || !this.linger) return;
    this.stop_skipping();
    while (!this.is_window_closing()) {
      await this.present_update(1 / this.fps);
    }
  }
  tear_down(): void | Promise<void> {
    this.stop_skipping();
    return (this.finishing ??= this.output?.finish());
  }
  private finishing?: Promise<void>;
  private output?: SceneOutput;
  get file_writer() {
    return this.output;
  }
  async run(output?: SceneOutput) {
    if (this.running || this.busy) throw new Error("Scene already running");
    if (output && output.scene !== this)
      throw new Error("Writer belongs to a different scene");
    this.running = true;
    this.output = output;
    try {
      await output?.begin();
      await this.setup();
      try {
        await this.construct?.();
        await this.interact();
      } catch (error) {
        if (!(error instanceof EndScene)) throw error;
      }
      await this.tear_down();
      // Synchronous overrides may call super.tear_down() without returning it.
      await this.finishing;
    } catch (error) {
      try {
        await output?.abort();
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          "Scene and output cleanup failed",
        );
      }
      throw error;
    } finally {
      this.finishing = undefined;
      this.output = undefined;
      this.running = false;
    }
  }
  async play_async(...inputs: AnimationType[]) {
    if (!inputs.length) return;
    if (this.output) await this.output.play(...inputs);
    else if (this.presentation)
      await this.present_segment(() =>
        this.show_timeline(
          this.presentation?.present_scene
            ? this.record_times(...inputs)
            : this.timeline(...inputs),
        ),
      );
    else this.play(...inputs);
  }
  async wait_async(
    duration = this.default_wait_time,
    stop?: () => boolean,
    note?: string,
    ignore_presenter_mode = false,
  ) {
    if (this.presentation) {
      return this.present_segment(async () => {
        this.pre_play();
        if (
          this.presenter_mode &&
          !this.skip_animations &&
          !ignore_presenter_mode
        ) {
          this.update_mobjects(0);
          if (note) this.presentation?.note?.(note);
          await this.hold_loop();
          this.post_play();
        } else
          await this.show_timeline(
            this.presentation?.present_scene
              ? this.wait_sequence(duration, stop, true, () => this.time)
              : this.wait_timeline(duration, stop, true),
          );
      });
    }
    if (this.output) await this.output.wait(duration, stop);
    else this.wait(duration, stop);
  }
  wait_until_async(stop: () => boolean, max_time = 60) {
    return this.wait_async(max_time, stop);
  }
  async add_sound(
    path: string,
    time_offset = 0,
    gain = 0,
    gain_to_background = 0,
  ) {
    if (this.skip_animations) return;
    if (!this.output) throw new Error("Adding sound requires a scene output");
    await this.output.add_sound(
      path,
      this.time + time_offset,
      gain,
      gain_to_background,
    );
  }
  always_update_mobjects = false;
  should_update_mobjects() {
    return (
      this.always_update_mobjects || this.mobjects.some((m) => m.has_updaters())
    );
  }
  get_time() {
    return this.time;
  }
  increment_time(dt: number) {
    if (!Number.isFinite(dt)) throw new RangeError("Invalid elapsed time");
    this.time += dt;
  }
  show_animation_progress = defaults().scene.show_animation_progress;
  async temp_progress_bar<T>(body: () => T | Promise<T>) {
    const previous = this.show_animation_progress;
    this.show_animation_progress = true;
    try {
      return await body();
    } finally {
      this.show_animation_progress = previous;
    }
  }
  async temp_record<T>(body: () => T | Promise<T>) {
    const output = this.output;
    if (!output?.begin_insert || !output.end_insert)
      throw new Error("Scene output does not support insert recording");
    const begin = output.begin_insert.bind(output),
      end = output.end_insert.bind(output);
    return this.camera.at_output_resolution(async () => {
      await begin();
      try {
        const value = await body();
        await end();
        return value;
      } catch (error) {
        try {
          if (output.cancel_insert) await output.cancel_insert();
          else await output.abort();
        } catch (cleanup) {
          throw new AggregateError(
            [error, cleanup],
            "Insert and cleanup failed",
          );
        }
        throw error;
      }
    });
  }
  async temp_config_change<T>(
    body: () => T | Promise<T>,
    { skip = false, record = false, progress_bar = false } = {},
  ) {
    const inner = () => (progress_bar ? this.temp_progress_bar(body) : body());
    const recordBody = () => (record ? this.temp_record(inner) : inner());
    return skip ? this.temp_skip(recordBody) : recordBody();
  }
  async temp_skip<T>(body: () => T | Promise<T>) {
    const previous = this.skip_animations;
    this.skip_animations = true;
    try {
      return await body();
    } finally {
      this.skip_animations = previous;
    }
  }
  set_animation_range(start?: number, end?: number) {
    if (
      [start, end].some(
        (i) => i !== undefined && (!Number.isSafeInteger(i) || i < 0),
      )
    )
      throw new RangeError("Invalid animation range");
    this.start_at_animation_number = start;
    this.end_at_animation_number = end;
    this.original_skipping_status = this.skip_animations;
    if (start !== undefined) this.skip_animations = true;
    return this;
  }
  embed_session?: EmbedSession;
  async embed(session = this.embed_session, close_scene_on_exit = true) {
    if (!session) throw new Error("No embedded session attached");
    this.stop_skipping();
    await this.present_update(0, true);
    await session.launch();
    if (close_scene_on_exit) throw new EndScene();
  }
  set_floor_plane(plane: "xy" | "xz" = "xy") {
    if (plane !== "xy" && plane !== "xz")
      throw new RangeError("Only xz and xy are valid floor planes");
    this.frame.set_euler_axes(plane === "xy" ? "zxz" : "zxy");
  }
  set_background_color(color: string, opacity = 1) {
    this.camera.background = color_to_rgba(color, opacity);
  }
  i2g(...ids: number[]) {
    return this.ids_to_group(...ids);
  }
  i2m(id: number) {
    return this.id_to_mobject(id);
  }
  replace(mobject: Mobject, ...replacements: Mobject[]) {
    const index = this.mobjects.indexOf(mobject);
    if (index !== -1) {
      this.mobjects.splice(index, 1, ...replacements);
      for (const m of replacements)
        for (const part of m.get_family()) this.object_id(part);
    }
    return this;
  }
  skip_time = 0;
  start_at_animation_number?: number;
  end_at_animation_number?: number;
  private original_skipping_status?: boolean;
  force_skipping() {
    this.original_skipping_status = this.skip_animations;
    this.skip_animations = true;
    return this;
  }
  revert_to_original_skipping_status() {
    if (this.original_skipping_status !== undefined)
      this.skip_animations = this.original_skipping_status;
    return this;
  }
  stop_skipping() {
    this.skip_animations = false;
  }
  update_skipping_status() {
    if (this.num_plays === this.start_at_animation_number) {
      this.skip_time = this.time;
      if (!this.original_skipping_status) this.stop_skipping();
    }
    if (
      this.end_at_animation_number !== undefined &&
      this.num_plays >= this.end_at_animation_number
    )
      throw new EndScene();
  }
  get_run_time(animations: Iterable<Animation>) {
    let duration = -Infinity;
    for (const a of animations) duration = Math.max(duration, a.get_run_time());
    if (duration === -Infinity) throw new RangeError("Expected animations");
    return duration;
  }
  *get_time_progression(duration: number, override_skip_animations = false) {
    if (!Number.isFinite(duration) || duration < 0)
      throw new RangeError("duration");
    if (this.skip_animations && !override_skip_animations) {
      yield duration;
      return;
    }
    const step = 1 / this.fps,
      n = Math.ceil(duration / step);
    if (!Number.isSafeInteger(n) || !Number.isFinite(step))
      throw new RangeError("frame count");
    for (let i = 0; i < n; i++) yield i * step + step;
  }
  get_animation_time_progression(animations: Iterable<Animation>) {
    return this.get_time_progression(this.get_run_time(animations));
  }
  get_wait_time_progression(duration: number, stop?: () => boolean) {
    return this.get_time_progression(duration, !!stop);
  }
  wait_until(stop: () => boolean, max_time = 60) {
    this.wait(max_time, stop);
  }
  update_frame(dt = 0, force_draw = false) {
    if (this.busy) throw new Error("Scene already playing");
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError("Invalid frame interval");
    this.increment_time(dt);
    this.update_mobjects(dt);
    return this.draw_frame(dt, force_draw);
  }
  draw_frame(dt = 0, force_draw = false) {
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError("Invalid frame interval");
    if (this.skip_animations && !force_draw) return;
    if (this.quit_interaction) throw new EndScene();
    return this.camera.capture(...this.mobjects);
  }
  emit_frame(frame?: Frame, time = this.time) {
    if (!this.skip_animations)
      this.emit?.(frame ?? this.camera.capture(...this.mobjects), time);
  }

  readonly mouse_point = new Point();
  readonly mouse_drag_point = new Point();
  readonly key_bindings = defaults().key_bindings;
  pan_sensitivity = 0.5;
  scroll_sensitivity = 20;
  drag_to_pan = true;
  invert_zoom_scroll = false;
  quit_interaction = false;
  hold_on_wait = false;
  on_mouse_motion(point: Vec3, d_point: Vec3) {
    this.mouse_point.move_to(point);
    if (
      EVENT_DISPATCHER.dispatch(EventType.MouseMotionEvent, {
        point,
        d_point,
      }) === false
    )
      return;
    if (
      EVENT_DISPATCHER.is_key_pressed(this.key_bindings.pan_3d.charCodeAt(0))
    ) {
      const [x, y] = mul(
        this.frame.to_fixed_frame_point(d_point, true),
        this.pan_sensitivity,
      );
      this.frame.increment_theta(-x).increment_phi(y);
    } else if (
      EVENT_DISPATCHER.is_key_pressed(this.key_bindings.pan.charCodeAt(0))
    )
      this.frame.shift(mul(d_point, -1));
  }
  on_mouse_drag(
    point: Vec3,
    d_point: Vec3,
    buttons: number,
    modifiers: number,
  ) {
    this.mouse_drag_point.move_to(point);
    if (this.drag_to_pan) this.frame.shift(mul(d_point, -1));
    EVENT_DISPATCHER.dispatch(EventType.MouseDragEvent, {
      point,
      d_point,
      buttons,
      modifiers,
    });
  }
  on_mouse_press(point: Vec3, button: number, mods: number) {
    this.mouse_drag_point.move_to(point);
    EVENT_DISPATCHER.dispatch(EventType.MousePressEvent, {
      point,
      button,
      mods,
    });
  }
  on_mouse_release(point: Vec3, button: number, mods: number) {
    EVENT_DISPATCHER.dispatch(EventType.MouseReleaseEvent, {
      point,
      button,
      mods,
    });
  }
  on_mouse_scroll(
    point: Vec3,
    offset: Vec3,
    _x_pixel_offset: number,
    y_pixel_offset: number,
  ) {
    if (
      EVENT_DISPATCHER.dispatch(EventType.MouseScrollEvent, {
        point,
        offset,
      }) === false
    )
      return;
    const rel =
      ((this.invert_zoom_scroll ? 1 : -1) * y_pixel_offset) /
      this.camera.height;
    this.frame.scale(1 - this.scroll_sensitivity * rel, point);
  }
  on_key_release(symbol: number, modifiers: number) {
    EVENT_DISPATCHER.dispatch(EventType.KeyReleaseEvent, { symbol, modifiers });
  }
  on_key_press(symbol: number, modifiers: number) {
    const char = String.fromCodePoint(symbol);
    if (
      EVENT_DISPATCHER.dispatch(EventType.KeyPressEvent, {
        symbol,
        modifiers,
      }) === false
    )
      return;
    if (char === this.key_bindings.reset) {
      if (this.presentation) this.frame.to_default_state();
      else
        this.play(
          new Transform(this.frame, this.frame.copy().to_default_state()),
        );
    } else if (char === "z" && modifiers & Mods.CTRL_OR_CMD) this.undo();
    else if (char === "z" && modifiers & (Mods.CTRL_OR_CMD | Mods.SHIFT))
      this.redo();
    else if (char === this.key_bindings.quit && modifiers & Mods.CTRL_OR_CMD)
      this.quit_interaction = true;
    else if (char === " " || symbol === Keys.RIGHT) this.hold_on_wait = false;
  }
  advance_preview(dt: number) {
    if (this.busy) throw new Error("Scene already playing");
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError("Invalid preview interval");
    this.increment_time(dt);
    this.update_mobjects(dt);
  }
  preview_frame(dt: number) {
    this.advance_preview(dt);
    return this.camera.capture(...this.mobjects);
  }

  num_plays = 0;
  private readonly past: SceneState[] = [];
  private readonly future: SceneState[] = [];
  get_state() {
    return new SceneState(this);
  }
  restore_state(state: SceneState) {
    state.restore_scene(this);
  }
  max_num_saved_states = 50;
  get undo_stack(): readonly SceneState[] {
    return this.past;
  }
  get redo_stack(): readonly SceneState[] {
    return this.future;
  }
  save_state() {
    const state = this.get_state(),
      last = this.past.at(-1);
    if (last && state.mobjects_match(last)) return;
    this.past.push(state);
    if (this.past.length > this.max_num_saved_states) this.past.shift();
    this.future.length = 0;
  }
  undo() {
    const s = this.past.pop();
    if (s) {
      this.future.push(this.get_state());
      this.restore_state(s);
    }
  }
  redo() {
    const s = this.future.pop();
    if (s) {
      this.past.push(this.get_state());
      this.restore_state(s);
    }
  }
  time = 0;
  skip_animations = false;
  get frame(): CameraFrame {
    return this.camera.frame;
  }
  mobjects: Mobject[];
  constructor(
    readonly camera = new Camera(1920, 1080, [0.2, 0.2, 0.2, 1]),
    readonly fps = 30,
    readonly emit?: (frame: Frame, time: number) => void,
  ) {
    positive(fps, "fps");
    camera.fps = fps;

    this.mobjects = [this.frame];
    this.random_seed = new.target.random_seed;
    seedSceneRandom(this.random_seed);
  }
  private readonly objectIds = new WeakMap<Mobject, number>();
  private readonly byId = new Map<number, WeakRef<Mobject>>();
  private nextObjectId = 1;
  object_id(m: Mobject) {
    let id = this.objectIds.get(m);
    if (id === undefined) {
      id = this.nextObjectId++;
      this.objectIds.set(m, id);
      this.byId.set(id, new WeakRef(m));
    }
    return id;
  }
  id_to_mobject(id: number) {
    const m = this.byId.get(id)?.deref();
    if (!m) throw new RangeError("Unknown scene object: " + id);
    return m;
  }
  ids_to_group(...ids: number[]) {
    return this.get_group(...ids.map((id) => this.id_to_mobject(id)));
  }
  get_mobjects() {
    return this.mobjects.slice();
  }
  get_mobject_copies() {
    return this.mobjects.map((m) => m.copy());
  }
  get_mobject_family_members() {
    return extract_mobject_family_members(this.mobjects);
  }
  get_top_level_mobjects() {
    const families = this.mobjects.map((m) => new Set(m.get_family()));
    return this.mobjects.filter(
      (m) => families.filter((f) => f.has(m)).length === 1,
    );
  }
  point_to_mobject(
    point: Vec3,
    search_set: readonly Mobject[] = this.mobjects,
    buff = 0,
  ) {
    return search_set.findLast((m) => m.is_point_touching(point, buff));
  }
  get_group(...mobjects: Mobject[]) {
    return mobjects.every((m) => m instanceof VMobject)
      ? new VGroup(...mobjects)
      : new Group(...mobjects);
  }
  add_mobjects_among(values: Iterable<unknown>) {
    return this.add(...Array.from(values).filter((v) => v instanceof Mobject));
  }
  clear() {
    this.mobjects = [];
    return this;
  }
  remove_all_except(...keep: Mobject[]) {
    return this.clear().add(...keep);
  }
  bring_to_front(...roots: Mobject[]) {
    return this.add(...roots);
  }
  bring_to_back(...roots: Mobject[]) {
    this.remove(...roots);
    this.mobjects.unshift(...roots);
    return this;
  }
  add(...roots: Mobject[]) {
    this.remove(...roots);
    this.mobjects.push(...roots);
    for (const root of roots)
      for (const member of root.get_family()) this.object_id(member);
    return this;
  }
  remove(...roots: Mobject[]) {
    const excluded = new Set(roots.flatMap((m) => m.get_family()));
    [this.mobjects] = recursive_mobject_remove(this.mobjects, excluded);
    return this;
  }
  update_mobjects(dt = 0) {
    for (const m of this.mobjects) m.update(dt, true, this.fps);
  }
  pre_play() {
    this.update_skipping_status();
  }
  post_play() {
    this.num_plays++;
  }
  begin_animations(animations: Iterable<Animation>) {
    // The snapshot must predate begin(), which may align or restructure
    // the animated family. Only extend it when Scene.add was necessary.
    const shown = new Set(this.get_mobject_family_members());
    for (const animation of animations) {
      animation.begin();
      const family = animation.mobject.get_family();
      const drawn = family.filter((m) => m.has_points());
      if (
        !shown.has(animation.mobject) &&
        (!drawn.length || !drawn.every((m) => shown.has(m)))
      ) {
        this.add(animation.mobject);
        for (const m of family) shown.add(m);
      }
    }
  }
  *progress_through_animations(animations: Iterable<Animation>) {
    const active = Array.from(animations);
    yield* this.step(
      this.get_animation_time_progression(active),
      active,
      (dt) => this.portable_step(dt),
    );
  }
  finish_animations(animations: Iterable<Animation>) {
    for (const animation of animations) {
      animation.finish();
      animation.clean_up_from_scene(this);
    }
    this.update_mobjects(0);
  }
  private portable_step(dt: number) {
    const frame = this.draw_frame(dt);
    return frame ? { time: this.time, frame } : undefined;
  }
  private *step<T>(
    times: Iterable<number>,
    animations: readonly Animation[],
    capture: (dt: number) => T | undefined,
    stop?: () => boolean,
  ) {
    let last = 0;
    for (const time of times) {
      const dt = time - last;
      last = time;
      this.increment_time(dt);
      for (const a of animations) {
        a.update_reference_mobjects(dt, this.fps);
        a.interpolate(a.run_time === 0 ? 0 : time / a.run_time);
      }
      this.update_mobjects(dt);
      const step = capture(dt);
      if (step !== undefined && !this.skip_animations) {
        if (this.quit_interaction) throw new EndScene();
        yield step;
      }
      if (stop?.()) break;
    }
  }
  private timeline(...inputs: AnimationType[]) {
    return this.animation_sequence(inputs, (animations) =>
      this.progress_through_animations(animations),
    );
  }
  /** Live records are valid only until advancing the iterator. This avoids
   * portable CPU expansion for hosts that render the current GPU records. */
  record_times(...inputs: AnimationType[]) {
    return this.animation_sequence(inputs, (animations) =>
      this.step(
        this.get_animation_time_progression(animations),
        animations,
        () => this.time,
      ),
    );
  }
  private *animation_sequence<T>(
    inputs: AnimationType[],
    generate: (animations: Animation[]) => Iterable<T>,
  ) {
    if (this.busy) throw new Error("Scene already playing");
    const animations = inputs.map(prepare_animation);
    if (!animations.length) return;
    this.busy = true;
    let done = false;
    try {
      this.pre_play();
      this.begin_animations(animations);
      yield* generate(animations);
      this.finish_animations(animations);
      this.post_play();
      done = true;
    } finally {
      this.busy = false;
      if (!done) for (const a of animations) a.cancel();
    }
  }
  private busy = false;
  *frames(...inputs: AnimationType[]) {
    yield* this.timeline(...inputs);
  }
  play_with_options(
    inputs: readonly AnimationType[],
    options: PlayOptions = {},
  ) {
    this.play(...timedAnimations(inputs, options));
  }
  async play_with_options_async(
    inputs: readonly AnimationType[],
    options: PlayOptions = {},
  ) {
    await this.play_async(...timedAnimations(inputs, options));
  }
  play(...inputs: AnimationType[]) {
    if (this.output || this.presentation)
      throw new Error(
        "Use await this.play_async(...) with a scene output or presentation",
      );
    if (!inputs.length) return;
    for (const { frame, time } of this.timeline(...inputs))
      this.emit_frame(frame, time);
  }
  wait(duration = this.default_wait_time, stop?: () => boolean) {
    if (this.output || this.presentation)
      throw new Error(
        "Use await this.wait_async(...) with a scene output or presentation",
      );
    for (const { frame, time } of this.wait_timeline(duration, stop))
      this.emit_frame(frame, time);
  }
  *wait_frames(duration = this.default_wait_time, stop?: () => boolean) {
    yield* this.wait_timeline(duration, stop);
  }
  record_wait_times(duration = this.default_wait_time, stop?: () => boolean) {
    return this.wait_sequence(duration, stop, false, () => this.time);
  }
  private wait_timeline(
    duration = this.default_wait_time,
    stop?: () => boolean,
    prepared = false,
  ) {
    return this.wait_sequence(duration, stop, prepared, (dt) =>
      this.portable_step(dt),
    );
  }
  private *wait_sequence<T>(
    duration = this.default_wait_time,
    stop: (() => boolean) | undefined,
    prepared: boolean,
    capture: (dt: number) => T | undefined,
  ) {
    if (duration < 0 || !Number.isFinite(duration))
      throw new RangeError("duration");
    if (this.busy) throw new Error("Scene already playing");
    if (!prepared) this.pre_play();
    this.busy = true;
    try {
      this.update_mobjects(0);
      yield* this.step(
        this.get_wait_time_progression(duration, stop),
        [],
        capture,
        stop,
      );
      this.post_play();
    } finally {
      this.busy = false;
    }
  }
}

export class ThreeDScene extends Scene {
  always_depth_test = true;
  readonly default_frame_orientation = [-30, 70] as const;
  get samples() {
    return this.camera.samples;
  }
  constructor(
    camera: Camera = new ThreeDCamera(1920, 1080, [0.2, 0.2, 0.2, 1]),
    fps = 30,
    emit?: Scene["emit"],
  ) {
    super(camera, fps, emit);
    this.frame
      .reorient(...this.default_frame_orientation)
      .make_orientation_default();
  }
  override add(...roots: Mobject[]) {
    return this.add_with_options(roots);
  }
  add_with_options(
    roots: readonly Mobject[],
    {
      set_depth_test = true,
      perp_stroke = true,
    }: { set_depth_test?: boolean; perp_stroke?: boolean } = {},
  ): this {
    for (const root of roots) {
      if (set_depth_test && this.always_depth_test)
        for (const member of root.get_family())
          if (!member.is_fixed_in_frame()) member.apply_depth_test(false);
      if (perp_stroke && root instanceof VMobject && root.has_stroke())
        root.set_flat_stroke(false);
    }
    return super.add(...roots);
  }
}
