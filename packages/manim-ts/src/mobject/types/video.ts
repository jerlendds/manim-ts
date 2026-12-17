import type { Gpu } from "../../renderer/gpu.js";
import type { TexturePage } from "../../renderer/texture-page.js";
import {
  TextureSource,
  Texture,
  LayeredTexture,
} from "../../renderer/texture-source.js";
import { nearestEven } from "../../utils/rounding.js";
import { VideoTimeline, type VideoTimestamp } from "./video-timeline.js";
export {
  VideoTimeline,
  type VideoTimestamp,
  type VideoRatio,
} from "./video-timeline.js";
import { copyResource } from "../../utils/deep-copy.js";
import { pageAt } from "../../renderer/texture-page.js";
import {
  COMMON_UNIFORMS,
  uniform_block_dtype,
  type Uniforms,
} from "../../renderer/shader-source.js";
// manimlib/mobject/types/video_mobject.py. Decoding is an adapter concern.
import { ImageMobject, RasterImage, type ImageOptions } from "./image.js";
import { AnimationBuilder, Mobject } from "../mobject.js";
import { linear } from "../../utils/math.js";

export const PRELOAD_LIMIT = 64_000_000;
export const DEFAULT_CACHE_SIZE = 32;
/** A synchronous random-access host. A missing frame means end-of-stream;
 * decode errors must throw. The host owns decoder lifetime. */
export interface VideoProvider {
  readonly width: number;
  readonly height: number;
  readonly num_frames: number;
  /** When present, read takes a decoded ordinal. num_frames is the container estimate. */
  readonly timeline?: VideoTimeline;
  read(index: number): RasterImage | undefined;
}
export interface VideoSourceLibrary {
  get(path: string, preload?: boolean | null): Promise<VideoSource>;
  close(): Promise<void>;
}
export class VideoSource {
  static library_factory?: () => VideoSourceLibrary;
  private static shared?: VideoSourceLibrary;
  /** Node's media entry installs a decoder; browser hosts can pass a scoped library. */
  static async get(
    path: string,
    preload?: boolean | null,
    library?: VideoSourceLibrary,
  ) {
    if (!library) {
      if (!this.library_factory)
        throw new Error("Import manim-ts/media or provide a video library");
      library = this.shared ??= this.library_factory();
    }
    return library.get(path, preload);
  }
  static async close_shared() {
    const library = this.shared;
    this.shared = undefined;
    await library?.close();
  }
  [copyResource]() {
    return this;
  }

  readonly width: number;
  readonly height: number;
  private count: number;
  private cursor?: number;
  next_index: number | null = 0;
  private readonly timeline?: VideoTimeline;
  private clipDuration: number;
  private images?: readonly RasterImage[];
  private readonly cache = new Map<number, RasterImage>();
  private provider?: VideoProvider;
  constructor(
    input: readonly RasterImage[] | VideoProvider,
    readonly frame_rate: number,
    readonly path?: string,
  ) {
    if ("read" in input) {
      this.width = input.width;
      this.height = input.height;
      this.count = input.num_frames;
      this.provider = input;
      this.timeline = input.timeline;
    } else {
      const first = input[0];
      if (!(first instanceof RasterImage))
        throw new TypeError("Video requires at least one decoded frame");
      this.width = first.width;
      this.height = first.height;
      this.count = input.length;
      if (!this.fits_at_once())
        throw new RangeError(
          "Decoded clip exceeds 64,000,000-byte preload limit",
        );
      for (const image of input) this.check(image);
      this.images = Object.freeze([...input]);
    }
    if (
      ![this.width, this.height, this.count].every(
        (v) => Number.isSafeInteger(v) && v > 0,
      ) ||
      this.width * this.height * 4 > PRELOAD_LIMIT
    )
      throw new RangeError("Invalid video dimensions or frame count");
    this.clipDuration = this.count / frame_rate;
    if (
      !Number.isFinite(frame_rate) ||
      frame_rate <= 0 ||
      !Number.isFinite(this.duration)
    )
      throw new RangeError("Invalid video frame rate");
  }
  private check(frame: RasterImage) {
    if (
      !(frame instanceof RasterImage) ||
      frame.width !== this.width ||
      frame.height !== this.height
    )
      throw new RangeError("Inconsistent video frame");
  }
  get preloaded() {
    return this.images !== undefined;
  }
  get num_frames() {
    return this.count;
  }
  get duration() {
    return this.clipDuration;
  }
  fits_at_once() {
    return this.width * this.height * this.count * 4 <= PRELOAD_LIMIT;
  }
  get_num_frames() {
    return this.count;
  }
  get_all_frames() {
    if (!this.images) this.read_all();
    if (!this.images) throw new Error("Missing decoded clip");
    return this.images;
  }
  read_all() {
    if (this.images) return;
    const count = this.timeline?.length ?? this.count;
    // The threshold governs automatic promotion, not explicit read_all().
    if (!Number.isSafeInteger(count * this.width * this.height * 4))
      throw new RangeError("Invalid decoded video size");
    const frames: RasterImage[] = [];
    // Python read_all iterates decoded frames, never rounded PTS indices.
    for (let i = 0; i < count; i++) {
      const image = this.provider?.read(i);
      if (!image) {
        if (this.timeline)
          throw new Error("Video ended before its timestamp table");
        break;
      }
      frames.push(this.to_rgba(image));
    }
    if (!frames.length) frames.push(this.blank_frame());
    this.images = Object.freeze(frames);
    this.count = frames.length;
    this.clipDuration = this.count / this.frame_rate;
    this.cache.clear();
    this.provider = undefined;
  }
  blank_frame() {
    return new RasterImage(
      this.width,
      this.height,
      new Uint8Array(this.width * this.height * 4),
    );
  }
  to_rgba(frame: RasterImage | Uint8Array) {
    const image =
      frame instanceof RasterImage
        ? frame
        : new RasterImage(this.width, this.height, frame);
    this.check(image);
    return image;
  }
  index_of(frame: VideoTimestamp) {
    const base = this.timeline?.time_base;
    if (frame.pts === null || !base) return this.next_index ?? 0;
    if (!Number.isSafeInteger(frame.pts))
      throw new RangeError("Invalid video PTS");
    const result = nearestEven(
      ((frame.pts * base[0]) / base[1]) * this.frame_rate,
    );
    if (!Number.isSafeInteger(result))
      throw new RangeError("Invalid presentation index");
    return result;
  }
  seek(index: number) {
    if (!Number.isSafeInteger(index) || index < 0)
      throw new RangeError("Invalid video seek");
    this.cursor = this.timeline?.seek(index, this.frame_rate) ?? index;
    this.next_index = null;
  }
  remember(index: number, pixels: RasterImage) {
    this.check(pixels);
    // A decoded timestamp may exceed the container frame-count estimate.
    if (!Number.isSafeInteger(index) || index < 0)
      throw new RangeError("Invalid cached frame index");
    if (this.images) throw new Error("Cannot modify a preloaded clip");
    this.cache.delete(index);
    this.cache.set(index, pixels);
    const capacity = Math.min(
      DEFAULT_CACHE_SIZE,
      Math.floor(PRELOAD_LIMIT / (4 * this.width * this.height)),
    );
    while (this.cache.size > capacity) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
  }
  read_up_to(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= this.count)
      throw new RangeError("Invalid video frame index");
    if (this.images) return this.images[index];
    const provider = this.provider;
    if (!provider) throw new Error("Missing video provider");
    if (!this.timeline) {
      const image = provider.read(index);
      if (image === undefined) return;
      const pixels = this.to_rgba(image);
      this.next_index = index + 1;
      this.remember(index, pixels);
      return pixels;
    }
    if (
      this.cursor === undefined ||
      this.next_index === null ||
      index < this.next_index
    )
      this.seek(index);
    let ordinal = this.cursor ?? 0;
    while (ordinal < this.timeline.length) {
      const at = this.index_of(this.timeline.timestamp(ordinal));
      this.next_index = at + 1;
      this.cursor = ordinal + 1;
      if (at >= index) {
        const frame = provider.read(ordinal);
        if (frame === undefined)
          throw new Error("Video ended before its timestamp table");
        const pixels = this.to_rgba(frame);
        this.remember(at, pixels);
        if (at !== index) this.remember(index, pixels);
        return pixels;
      }
      ordinal++;
    }
    this.cursor = undefined;
    return undefined;
  }
  private cachedOrRead(index: number) {
    const hit = this.cache.get(index);
    if (!hit) return this.read_up_to(index);
    this.remember(index, hit);
    return hit;
  }
  get_frame(index: number): RasterImage {
    if (!Number.isFinite(index))
      throw new RangeError("Invalid video frame index");
    const target = Math.trunc(Math.max(0, Math.min(this.count - 1, index)));
    const image = this.cachedOrRead(target);
    if (image) return image;
    if (this.timeline) {
      // Timestamp gaps need not form a contiguous prefix. Skip only the
      // provably empty tail, then retry descending indices as in get_frame.
      let upper = -1,
        previous = -1;
      for (let i = 0; i < this.timeline.length; i++) {
        const frame = this.timeline.timestamp(i);
        previous =
          frame.pts === null || !this.timeline.time_base
            ? Math.max(0, previous + 1)
            : this.index_of(frame);
        upper = Math.max(upper, previous);
      }
      let retry = Math.min(target - 1, Math.max(0, upper));
      for (let attempts = 0; retry >= 0; retry--, attempts++) {
        if (attempts >= 1024)
          throw new RangeError("Video EOF recovery budget exceeded");
        this.count = retry + 1;
        const pixels = this.cachedOrRead(retry);
        if (pixels) return pixels;
      }
      return this.blank_frame();
    }
    // A random-access host gives a contiguous prefix. Locate its last frame
    // without walking an untrusted container's entire estimated duration.
    let lo = -1,
      hi = target;
    while (hi - lo > 1) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (this.cachedOrRead(mid)) lo = mid;
      else hi = mid;
    }
    this.count = Math.max(1, hi);
    if (lo < 0) {
      const blank = this.blank_frame();
      this.remember(0, blank);
      return blank;
    }
    const last = this.cachedOrRead(lo);
    if (!last) throw new Error("Video source changed during decoding");
    return last;
  }
}

function uniform(value: number) {
  const rounded = Math.fround(value);
  if (!Number.isFinite(rounded)) throw new RangeError("Invalid video frame");
  return rounded;
}
export interface VideoOptions extends ImageOptions {
  time?: number;
  loop?: boolean;
}
export class LayeredPixels extends TextureSource {
  version = 0;
  private stack: readonly RasterImage[];
  constructor(
    layers: readonly RasterImage[],
    readonly key: unknown = null,
  ) {
    super();
    this.stack = this.checked(layers);
  }
  private checked(layers: readonly RasterImage[]) {
    const first = layers[0];
    if (!first) throw new RangeError("Expected nonempty raster layers");
    for (const layer of layers) {
      if (
        !(layer instanceof RasterImage) ||
        layer.width !== first.width ||
        layer.height !== first.height
      )
        throw new RangeError("Expected equal-sized raster layers");
    }
    return Object.isFrozen(layers) ? layers : Object.freeze([...layers]);
  }
  get layers() {
    return this.stack;
  }
  set_layers(layers: readonly RasterImage[]) {
    this.stack = this.checked(layers);
    this.version++;
  }
  sharing_key() {
    return this.key;
  }
  override kind() {
    return "2d-array" as const;
  }
  realize(gpu: Gpu) {
    return this.key === null
      ? new LayeredTexture(this, gpu)
      : new Texture(this, gpu.texture_stack(this.key, this.layers));
  }
  override copy(): LayeredPixels {
    return this.key !== null ? this : new LayeredPixels(this.layers);
  }
}
export class VideoFrames extends LayeredPixels {
  constructor(
    readonly video: VideoSource,
    public loaded = -1,
    layers?: readonly RasterImage[],
  ) {
    super(
      video.preloaded
        ? video.get_all_frames()
        : (layers ?? [video.blank_frame()]),
      video.preloaded ? video : null,
    );
  }
  get preloaded() {
    return this.key !== null;
  }
  [copyResource]() {
    return this.copy();
  }
  override copy(): VideoFrames {
    return this.preloaded
      ? this
      : new VideoFrames(this.video, this.loaded, this.layers);
  }
  load(index: number) {
    if (this.preloaded || this.loaded === index) return;
    this.set_layers([this.video.get_frame(index)]);
    this.loaded = Math.min(index, this.video.num_frames - 1);
  }
  snapshot(index: number) {
    this.load(index);
    return pageAt(this.layers, this.preloaded ? index : 0);
  }
  image_at(index: number) {
    const image = this.layers.at(this.preloaded ? index : 0);
    if (!image) throw new RangeError("Missing frame layer");
    return image;
  }
  get_pixels(index: number) {
    return this.image_at(index).pixels();
  }
}
function layerIndex(frame: number, n: number, loop: boolean) {
  const i = nearestEven(frame);
  return loop ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
}
const videoLayout = uniform_block_dtype(...COMMON_UNIFORMS, ["frame", 1]);
const pageSources = new WeakMap<TexturePage, LayeredPixels>();
export class VideoMobject extends ImageMobject {
  override readonly shader_file: string = "video.wgsl";
  override get textures(): ReadonlyMap<string, TextureSource> {
    if (!this.frames.preloaded) {
      this.frames.load(this.frame_index);
      return new Map([["Texture", this.frames]]);
    }
    const { page } = this.frames.snapshot(this.frame_index);
    let source = pageSources.get(page);
    if (!source) {
      source = new LayeredPixels(page.layers, page);
      pageSources.set(page, source);
    }
    return new Map([["Texture", source]]);
  }
  override get_draw_uniforms() {
    const uniforms = this.get_uniforms();
    return uniforms.set("frame", this.frames.snapshot(this.frame_index).layer);
  }
  protected static override readonly initialization = "manual" as const;
  protected override get uniform_layout() {
    return videoLayout;
  }
  override get_uniforms() {
    return super.get_uniforms().set("frame", this.frame);
  }
  protected override apply_specific_uniforms(block: Uniforms) {
    this.set_frame(block.component("frame"));
  }
  override get_source_size(): readonly [number, number] {
    return [this.source.width, this.source.height];
  }

  frames: VideoFrames;
  private frame = 0;
  loop: boolean;
  constructor(
    source: VideoSource,
    { time = 0, loop = false, ...options }: VideoOptions = {},
  ) {
    if (!(source instanceof VideoSource))
      throw new TypeError("Expected a decoded VideoSource");
    const raw = time * source.frame_rate;
    if (!Number.isFinite(raw)) throw new RangeError("Invalid video frame");
    const index = layerIndex(
      uniform(loop ? raw : Math.max(0, Math.min(source.num_frames - 1, raw))),
      source.num_frames,
      loop,
    );
    const initial = source.get_frame(index);
    super(initial, options);
    this.frames = this.init_texture(
      source,
      Math.min(index, source.num_frames - 1),
      initial,
    );
    this.loop = loop;
    this.initialize_mobject();
    this.set_time(time);
  }
  override init_texture(image: RasterImage): RasterImage;
  override init_texture(
    source: VideoSource,
    loaded?: number,
    pixels?: RasterImage,
  ): VideoFrames;
  override init_texture(
    source: VideoSource | RasterImage,
    loaded = -1,
    pixels?: RasterImage,
  ) {
    if (source instanceof RasterImage) return super.init_texture(source);
    return new VideoFrames(source, loaded, pixels ? [pixels] : undefined);
  }
  get video_path() {
    return this.source.path;
  }
  get source() {
    return this.frames.video;
  }
  get preloaded() {
    return this.frames.preloaded;
  }
  get frame_index() {
    return this.indexFor(this.frame);
  }
  private indexFor(frame: number) {
    return layerIndex(frame, this.get_num_frames(), this.loop);
  }
  override get image() {
    this.frames.load(this.frame_index);
    return this.frames.image_at(this.frame_index);
  }
  get_pixels() {
    return this.image.pixels();
  }
  set_frame(index: number) {
    if (!Number.isFinite(index)) throw new RangeError("Invalid video frame");
    const frame = uniform(
      this.loop
        ? index
        : Math.max(0, Math.min(this.get_num_frames() - 1, index)),
    );
    this.frames.load(this.indexFor(frame));
    this.frame = frame;
    return this;
  }
  set_time(time: number) {
    return this.set_frame(time * this.get_frame_rate());
  }
  increment_time(dt: number) {
    return this.set_time(this.get_time() + dt);
  }
  get_time() {
    return this.frame / this.source.frame_rate;
  }
  get_num_frames() {
    return this.source.num_frames;
  }
  get_frame_rate() {
    return this.source.frame_rate;
  }
  get_duration() {
    return this.source.duration;
  }
  play_from(time = 0) {
    this.set_time(time);
    return this.add_updater((mob, dt) => {
      if (!(mob instanceof VideoMobject))
        throw new TypeError("Expected video updater target");
      mob.increment_time(dt);
    });
  }
  override get animate(): VideoAnimationBuilder {
    return new VideoAnimationBuilder(this);
  }
  animate_set_time(
    time: number,
    run_time = Math.abs(time - this.get_time()),
    rate_func = linear,
  ) {
    return this.animate.set_anim_args({ run_time, rate_func }).set_time(time);
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const m = super.copy();
    m.frames = this.frames.copy();
    return m;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof VideoMobject))
      throw new TypeError("Expected VideoMobject");
    super.copy_data(other);
    // become copies texture and frame uniform, not the receiver's loop policy.
    this.frames = other.frames.copy();
    this.frame = other.frame;
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    alpha: number,
    path_func?: import("../../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof VideoMobject && b instanceof VideoMobject))
      throw new TypeError("Expected video endpoints");
    if (this.skip_uniform_interpolation)
      return super.interpolate(a, b, alpha, path_func);
    // StructuredArray.interpolate uses two float32 products then an add.
    // One final rounding instead can select a different layer at ties.
    const frame = uniform(
      uniform(a.frame * uniform(1 - alpha)) + uniform(b.frame * uniform(alpha)),
    );
    this.frames.load(this.indexFor(frame));
    super.interpolate(a, b, alpha, path_func);
    this.frame = frame;
    return this;
  }
}
export class VideoAnimationBuilder extends AnimationBuilder {
  constructor(mob: VideoMobject) {
    super(mob);
  }
  private get video() {
    if (!(this.target instanceof VideoMobject))
      throw new TypeError("Expected video target");
    return this.target;
  }
  set_time(time: number) {
    return this.invoke(this.video.set_time, time);
  }
  increment_time(dt: number) {
    return this.invoke(this.video.increment_time, dt);
  }
  set_frame(index: number) {
    return this.invoke(this.video.set_frame, index);
  }
}
export class Sprite extends VideoMobject {
  constructor(source: VideoSource, options: VideoOptions = {}) {
    super(source, {
      ...options,
      texture_filter: options.texture_filter ?? "nearest",
    });
  }
}
