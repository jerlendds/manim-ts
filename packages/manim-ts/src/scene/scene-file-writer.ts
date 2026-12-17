// Node adapter for manimlib/scene/scene_file_writer.py; never import in browser entry.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, link, lstat, mkdtemp, open, rm } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Frame } from "../camera/camera.js";
import type { Scene } from "./scene.js";
import { FrameStream, type Renderer } from "../renderer/renderer.js";
import { get_full_sound_file_path } from "../assets.js";

type Extension = ".mp4" | ".mov" | ".gif";
type Pixels = Uint8Array | Frame;
const sampleRate = 48000;
const maxAudioBytes = 128 * 1024 * 1024;
const maxDimension = 8192;
export interface EncodingOptions {
  ffmpeg_bin?: string;
  video_codec?: string;
  pixel_format?: string;
  crf?: number | null;
  saturation?: number;
  gamma?: number;
  signal?: AbortSignal;
}
export interface SceneFileWriterOptions extends EncodingOptions {
  write_to_movie?: boolean;
  subdivide_output?: boolean;
  png_mode?: "RGB" | "RGBA";
  save_last_frame?: boolean;
  movie_file_extension?: Extension;
  output_directory?: string;
  file_name?: string;
  open_file_upon_completion?: boolean;
  show_file_location_upon_completion?: boolean;
  quiet?: boolean;
  total_frames?: number;
  progress_description_len?: number;
  renderer?: Pick<Renderer, "render" | "read" | "render_scene">;
  native?: boolean;
  onProgress?: (current: number, total: number, description: string) => void;
  onReady?: (path: string) => void;
  openFile?: (path: string, reveal: boolean) => void | Promise<void>;
}
function executable(name = "ffmpeg") {
  if (name !== "ffmpeg" && name !== "ffmpeg.exe")
    throw new TypeError("Only the installed FFmpeg executable is supported");
  return name;
}
function inputFlags(width: number, height: number, fps: number) {
  if (
    ![width, height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= maxDimension,
    ) ||
    !(fps > 0 && fps <= 1000)
  )
    throw new RangeError("Expected dimensions <=8192 and 0<fps<=1000");
  return [
    "-f",
    "rawvideo",
    "-s",
    width + "x" + height,
    "-pix_fmt",
    "rgba",
    "-r",
    String(fps),
    "-i",
    "pipe:0",
    "-an",
    "-threads",
    "2",
  ];
}
function encoding({
  video_codec = "libx264",
  pixel_format = "yuv420p",
  crf,
  saturation = 1,
  gamma = 1,
}: EncodingOptions) {
  if (
    !/^[a-zA-Z0-9_]*$/.test(video_codec) ||
    !/^[a-zA-Z0-9_]*$/.test(pixel_format)
  )
    throw new TypeError("Invalid codec or pixel format");
  if (!(gamma >= 0.1 && gamma <= 10 && saturation >= 0 && saturation <= 3))
    throw new RangeError("Invalid saturation or gamma");
  if (crf != null && (!Number.isInteger(crf) || crf < 0 || crf > 63))
    throw new RangeError("Invalid CRF");
  const args: string[] = [];
  // Even an identity eq filter can cause an RGB/YUV round trip.
  if (saturation !== 1 || gamma !== 1)
    args.push("-vf", "eq=saturation=" + saturation + ":gamma=" + gamma);
  if (video_codec) args.push("-vcodec", video_codec);
  if (pixel_format) args.push("-pix_fmt", pixel_format);
  if (crf != null) args.push("-crf", String(crf));
  return args;
}
const env = { PATH: process.env.PATH, LC_ALL: "C" };
const logFlags = ["-nostdin", "-v", "error"];
// No independent frame queue: every write must drain before the caller produces
// another sample. Interrupts and failed closes never publish partial files.
class Encoder {
  private readonly proc;
  private readonly closed: Promise<number | null>;
  private error?: Error;
  private diagnostic = "";
  private busy = false;
  constructor(
    args: string[],
    private readonly options: EncodingOptions,
  ) {
    options.signal?.throwIfAborted();
    this.proc = spawn(executable(options.ffmpeg_bin), [...logFlags, ...args], {
      stdio: ["pipe", "ignore", "pipe"],
      signal: options.signal,
      killSignal: "SIGKILL",
      env,
    });
    this.closed = new Promise((resolve) => this.proc.once("close", resolve));
    this.proc.on("error", (e) => {
      this.error = e;
    });
    this.proc.stdin.on("error", (e) => {
      this.error ??= e;
    });
    this.proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.diagnostic = (this.diagnostic + chunk).slice(-4096);
    });
  }
  private async bounded<T>(task: Promise<T>) {
    const timer = setTimeout(() => this.proc.kill("SIGKILL"), 120000);
    try {
      return await task;
    } finally {
      clearTimeout(timer);
    }
  }
  async write(data: Uint8Array) {
    if (this.busy) throw new Error("Await each frame before writing the next");
    this.options.signal?.throwIfAborted();
    if (this.error) throw this.error;
    this.busy = true;
    try {
      await this.bounded(
        new Promise<void>((resolve, reject) =>
          this.proc.stdin.write(data, (e) => (e ? reject(e) : resolve())),
        ),
      );
    } finally {
      this.busy = false;
    }
  }
  async finish() {
    if (this.busy) throw new Error("Frame write still pending");
    this.proc.stdin.end();
    const code = await this.bounded(this.closed);
    this.options.signal?.throwIfAborted();
    if (this.error) throw this.error;
    if (code !== 0)
      throw new Error("FFmpeg exited " + code + ": " + this.diagnostic);
  }
  async abort() {
    if (this.proc.exitCode === null && this.proc.signalCode === null)
      this.proc.kill("SIGKILL");
    await this.closed;
  }
}
interface Overlay {
  samples: Int16Array;
  start: number;
  gain: number;
  background: number;
}
function amplitude(db: number) {
  const factor = 10 ** (db / 20);
  if (!Number.isFinite(factor)) throw new RangeError("Invalid gain");
  return factor;
}
const clamp = (n: number) => Math.min(32767, Math.max(-32768, Math.floor(n)));
class AudioTimeline {
  // AudioSegment.silent() starts with 1000 ms, not an empty buffer.
  private end = sampleRate;
  private clips: Overlay[] = [];
  private byteCount = 0;
  add(
    samples: Int16Array,
    time = this.end / sampleRate,
    gain = 0,
    background = 0,
  ) {
    if (
      !Number.isFinite(time) ||
      time < 0 ||
      time > 86400 ||
      samples.length % 2
    )
      throw new RangeError("Expected stereo PCM and a timestamp within 24h");
    if (
      this.clips.length >= 4096 ||
      this.byteCount + samples.byteLength > maxAudioBytes
    )
      throw new RangeError("Audio exceeds 4096 clips or 128 MiB PCM");
    const start = Math.trunc(time * 1000) * 48;
    this.clips.push({
      samples: samples.slice(),
      start,
      gain: amplitude(gain),
      background: amplitude(background),
    });
    this.byteCount += samples.byteLength;
    const seconds =
      time + samples.length / (2 * sampleRate) - this.end / sampleRate;
    if (seconds > 0) this.end += Math.ceil(seconds * 1000) * 48;
  }
  *blocks(): Generator<Uint8Array> {
    const sorted = this.clips.slice().sort((a, b) => a.start - b.start);
    let pending = 0;
    const active = new Set<Overlay>();
    for (let start = 0; start < this.end; start += 16384) {
      const frames = Math.min(16384, this.end - start);
      const bytes = Buffer.alloc(frames * 4);
      while (pending < sorted.length) {
        const clip = sorted[pending];
        if (!clip || clip.start >= start + frames) break;
        pending++;
        active.add(clip);
      }
      // Overlay order is insertion order, even when timestamps run backwards.
      for (const clip of active.size ? this.clips : []) {
        if (!active.has(clip)) continue;
        const delta = (start - clip.start) * 2;
        const end = Math.min(2 * frames, clip.samples.length - delta);
        for (let i = Math.max(0, -delta); i < end; i++) {
          const prev = clamp(bytes.readInt16LE(2 * i) * clip.background);
          const value = clamp((clip.samples[delta + i] ?? 0) * clip.gain);
          bytes.writeInt16LE(clamp(prev + value), 2 * i);
        }
        if (end + delta >= clip.samples.length) active.delete(clip);
      }
      yield bytes;
    }
  }
}
async function decodeSound(path: string, options: EncodingOptions) {
  const timeout = AbortSignal.timeout(60000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  signal.throwIfAborted();
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size)
      throw new TypeError("Expected regular audio file");
    const proc = spawn(
      executable(options.ffmpeg_bin),
      [
        ...logFlags,
        "-max_alloc",
        "128000000",
        "-protocol_whitelist",
        "pipe",
        "-format_whitelist",
        "wav,mp3,flac,ogg,aac,mov,matroska,webm",
        "-threads",
        "2",
        "-i",
        "pipe:0",
        "-vn",
        "-ac",
        "2",
        "-ar",
        String(sampleRate),
        "-f",
        "s16le",
        "pipe:1",
      ],
      { stdio: [file.fd, "pipe", "pipe"], env, signal, killSignal: "SIGKILL" },
    );
    const closed = new Promise<number | null>((resolve) =>
      proc.once("close", resolve),
    );
    let failure: Error | undefined;
    proc.on("error", (e) => {
      failure = e;
    });
    try {
      if (!proc.stderr || !proc.stdout)
        throw new Error("Missing FFmpeg output pipes");
      let diagnostic = "",
        length = 0;
      const chunks: Buffer[] = [];
      proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        diagnostic = (diagnostic + chunk).slice(-4096);
      });
      for await (const chunk of proc.stdout) {
        if (!Buffer.isBuffer(chunk)) throw new TypeError("Invalid audio bytes");
        length += chunk.length;
        if (length > maxAudioBytes)
          throw new RangeError("Decoded sound exceeds 128 MiB");
        chunks.push(chunk);
      }
      const code = await closed;
      signal.throwIfAborted();
      if (failure) throw failure;
      if (code !== 0 || !length || length % 4)
        throw new Error("Cannot decode audio: " + diagnostic);
      const bytes = Buffer.concat(chunks);
      return Int16Array.from({ length: length / 2 }, (_, i) =>
        bytes.readInt16LE(2 * i),
      );
    } finally {
      if (proc.exitCode === null && proc.signalCode === null)
        proc.kill("SIGKILL");
      await closed;
    }
  } finally {
    await file.close();
  }
}

class Output {
  count = 0;
  private constructor(
    readonly destination: string,
    private readonly dir: string,
    private readonly tmp: string,
    private readonly encoder: Encoder,
    private readonly bytes: number,
    private readonly options: EncodingOptions,
  ) {}
  static async create(
    destination: string,
    width: number,
    height: number,
    fps: number,
    options: EncodingOptions,
    png?: "RGB" | "RGBA",
  ) {
    const args = inputFlags(width, height, fps);
    args.push(
      ...(png
        ? ["-frames:v", "1", "-pix_fmt", png === "RGBA" ? "rgba" : "rgb24"]
        : encoding(options)),
    );
    const dir = await mkdtemp(join(dirname(destination), ".manim-"));
    try {
      const tmp = join(dir, "video" + extname(destination));
      const encoder = new Encoder([...args, tmp], options);
      return new Output(
        destination,
        dir,
        tmp,
        encoder,
        width * height * 4,
        options,
      );
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async write(data: Uint8Array) {
    if (data.byteLength !== this.bytes)
      throw new RangeError("Invalid RGBA frame length");
    await this.encoder.write(data);
    this.count++;
  }
  async finish(audio?: (input: string, result: string) => Promise<void>) {
    try {
      if (!this.count) throw new RangeError("No frames");
      await this.encoder.finish();
      let result = this.tmp;
      if (audio) {
        result = join(this.dir, "muxed" + extname(this.tmp));
        await audio(this.tmp, result);
      }
      this.options.signal?.throwIfAborted();
      await link(result, this.destination);
      return this.count;
    } finally {
      await this.abort();
    }
  }
  async abort() {
    await this.encoder.abort();
    await rm(this.dir, { recursive: true, force: true });
  }
}
export interface MovieOptions extends EncodingOptions {
  width: number;
  height: number;
  fps: number;
  lossless?: boolean;
}
/** Local-only, raw top-down RGBA8 input. Never replaces an existing destination. */
export async function writeMovie(
  path: string,
  frames: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options: MovieOptions,
) {
  const { width, height, fps, lossless } = options;
  if (
    !path.endsWith(".mp4") ||
    (!lossless &&
      (options.pixel_format ?? "yuv420p") === "yuv420p" &&
      (width % 2 || height % 2))
  )
    throw new RangeError(
      "Expected MP4, dimensions <=8192 (even for yuv420p), 0<fps<=1000",
    );
  options.signal?.throwIfAborted();
  const out = await Output.create(
    resolve(path),
    width,
    height,
    fps,
    lossless
      ? { ...options, video_codec: "libx264rgb", pixel_format: "rgb24", crf: 0 }
      : options,
  );
  try {
    for await (const frame of frames) await out.write(frame);
    return await out.finish();
  } catch (e) {
    await out.abort();
    throw e;
  }
}

import { EndScene } from "./scene.js";
import { type AnimationType } from "../animation/animation.js";
export class SceneFileWriter {
  private readonly config: SceneFileWriterOptions;
  private readonly root: string;
  private readonly ext: Extension;
  private output?: Output;
  private audio?: AudioTimeline;
  private active = false;
  private inserting = false;
  private description = "";
  private written = 0;
  private playing = false;
  private writing = false;
  private readonly ready: string[] = [];
  ended_with_interrupt = false;
  constructor(
    readonly scene: Scene,
    options: SceneFileWriterOptions = {},
  ) {
    if (options.native && !options.renderer?.render_scene)
      throw new Error("Native drawing requires a WebGPU renderer");
    this.ext = options.movie_file_extension ?? ".mp4";
    if (![".mp4", ".mov", ".gif"].includes(this.ext))
      throw new RangeError("Unsupported movie extension");
    this.config =
      this.ext === ".gif"
        ? { video_codec: "gif", pixel_format: "rgb8", ...options }
        : { ...options };
    const name = this.get_output_file_name();
    if (!name || name === "." || name === ".." || /[\\/\0]/.test(name))
      throw new TypeError("Expected a file name, not a path");
    const stem = basename(name, extname(name));
    if (!stem || stem === "." || stem === "..")
      throw new TypeError("Invalid output stem");
    this.root = resolve(options.output_directory ?? ".", stem);
    if (this.should_open_file() && !options.openFile)
      throw new Error("Opening output requires an openFile adapter");
  }
  get includes_sound() {
    return !!this.audio;
  }
  get write_to_movie() {
    return this.inserting || !!this.config.write_to_movie;
  }
  get_output_file_name() {
    return (
      this.config.file_name ||
      [
        this.scene.constructor.name,
        this.scene.start_at_animation_number,
        this.scene.end_at_animation_number,
      ]
        .filter((v) => v !== undefined)
        .join("_")
    );
  }
  get_output_file_rootname() {
    return this.root;
  }
  async init_output_directories() {
    if (this.config.save_last_frame) await this.init_image_file_path();
    if (this.write_to_movie) await this.init_movie_file_path();
    if (this.config.subdivide_output) await this.init_partial_movie_directory();
  }
  private async ensure_directory(path: string) {
    await mkdir(path, { recursive: true });
    if ((await lstat(path)).isSymbolicLink())
      throw new Error("Output directory must not be a symlink");
    return path;
  }
  async init_image_file_path() {
    const path = this.get_image_file_path();
    await this.ensure_directory(dirname(path));
    return path;
  }
  async init_movie_file_path() {
    const path = this.get_movie_file_path();
    await this.ensure_directory(dirname(path));
    return path;
  }
  init_partial_movie_directory() {
    return this.ensure_directory(this.root);
  }
  get_movie_file_path() {
    return this.root + this.ext;
  }
  get_image_file_path() {
    return this.root + ".png";
  }
  get_next_partial_movie_path() {
    return join(
      this.root,
      String(this.scene.num_plays).padStart(5, "0") + this.ext,
    );
  }
  get_insert_file_path(index: number) {
    return join(
      dirname(this.root),
      "inserts",
      basename(this.root) + "_" + index + this.ext,
    );
  }
  use_fast_encoding() {
    if (this.output) throw new Error("Cannot change active encoder");
    this.config.video_codec = "libx264rgb";
    this.config.pixel_format = "rgb32";
  }
  has_progress_display() {
    return !!this.config.onProgress;
  }
  set_progress_display_description(file = "", sub_desc = "") {
    const n = this.config.progress_description_len ?? 40;
    if (!Number.isInteger(n) || n < 3 || n > 4096)
      throw new RangeError("Invalid progress description length");
    const label =
      (file || basename(this.get_movie_file_path())) + " " + sub_desc;
    this.description =
      label.length > n ? label.slice(0, n - 3) + "..." : label.padEnd(n);
  }
  should_open_file() {
    return !!(
      this.config.open_file_upon_completion ||
      this.config.show_file_location_upon_completion
    );
  }
  private report(path: string) {
    this.ready.push(path);
    this.print_file_ready_message(path);
  }
  print_file_ready_message(path: string) {
    if (!this.config.quiet) this.config.onReady?.(path);
  }
  async open_file() {
    for (const path of this.ready)
      await this.config.openFile?.(
        path,
        !!this.config.show_file_location_upon_completion,
      );
  }
  init_audio() {
    this.audio = undefined;
  }
  create_audio_segment() {
    return new AudioTimeline();
  }
  async open_movie_pipe(path: string) {
    if (this.output) throw new Error("Movie pipe already open");
    this.output = await this.prepare(path);
  }
  private requireActive() {
    if (!this.active) throw new Error("Writer not active");
    this.config.signal?.throwIfAborted();
  }
  private async prepare(path: string, png = false) {
    const { width, height } = this.scene.camera;
    await this.ensure_directory(dirname(path));
    return Output.create(
      path,
      width,
      height,
      this.scene.fps,
      this.config,
      png ? (this.config.png_mode ?? "RGBA") : undefined,
    );
  }
  async begin() {
    if (this.active) throw new Error("Writer already active");
    this.config.signal?.throwIfAborted();
    await this.init_output_directories();
    this.ready.length = 0;
    this.written = 0;
    this.set_progress_display_description();
    if (this.write_to_movie && !this.config.subdivide_output)
      await this.open_movie_pipe(this.get_movie_file_path());
    this.active = true;
  }
  async begin_animation() {
    this.requireActive();
    if (
      this.write_to_movie &&
      this.config.subdivide_output &&
      !this.inserting
    ) {
      if (this.output) throw new Error("Animation already open");
      await this.open_movie_pipe(this.get_next_partial_movie_path());
    }
  }
  /** Mux into the private staging directory before publishing the movie. */
  async add_sound_to_video(input: string, result: string, audio = this.audio) {
    if (!audio) throw new Error("No audio to mux");
    const mux = new Encoder(
      [
        "-i",
        input,
        "-f",
        "s16le",
        "-ar",
        String(sampleRate),
        "-ac",
        "2",
        "-i",
        "pipe:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        result,
      ],
      this.config,
    );
    try {
      for (const block of audio.blocks()) await mux.write(block);
      await mux.finish();
    } finally {
      await mux.abort();
    }
  }
  async close_movie_pipe(audio?: AudioTimeline) {
    const out = this.output;
    if (!out) throw new Error("Movie pipe not open");
    this.output = undefined;
    await out.finish(
      audio
        ? (input, result) => this.add_sound_to_video(input, result, audio)
        : undefined,
    );
    this.report(out.destination);
  }
  async end_animation() {
    if (this.write_to_movie && this.config.subdivide_output && !this.inserting)
      await this.close_movie_pipe();
  }
  async begin_insert() {
    this.requireActive();
    if (this.output) throw new Error("Cannot insert into an active encoder");
    for (let index = 0; index < 100000; index++) {
      const path = this.get_insert_file_path(index);
      try {
        await lstat(path);
      } catch (e) {
        if (!(e instanceof Error && "code" in e && e.code === "ENOENT"))
          throw e;
        await this.open_movie_pipe(path);
        this.inserting = true;
        return path;
      }
    }
    throw new RangeError("Insert file limit");
  }
  async cancel_insert() {
    if (!this.inserting) return;
    const out = this.output;
    this.output = undefined;
    this.inserting = false;
    await out?.abort();
  }
  async end_insert() {
    if (!this.inserting) throw new Error("No insert in progress");
    try {
      await this.close_movie_pipe();
    } finally {
      this.inserting = false;
    }
  }
  private async pixels(input?: Pixels) {
    if (input instanceof Uint8Array) return input;
    const renderer = this.config.renderer;
    if (!renderer) throw new Error("Supply a renderer or top-down RGBA bytes");
    if (!input && this.config.native && renderer.render_scene) {
      renderer.render_scene(this.scene.camera, ...this.scene.mobjects);
      return renderer.read();
    }
    const frame = input ?? this.scene.camera.capture(...this.scene.mobjects);
    if (
      frame.width !== this.scene.camera.width ||
      frame.height !== this.scene.camera.height
    )
      throw new RangeError("Frame resolution mismatch");
    renderer.render(frame);
    return renderer.read();
  }
  async write_frame(frame?: Pixels) {
    this.requireActive();
    if (!this.write_to_movie) return;
    if (!this.output) throw new Error("Movie pipe not open");
    if (this.writing)
      throw new Error("Await each frame before submitting another");
    this.writing = true;
    try {
      await this.output.write(await this.pixels(frame));
    } finally {
      this.writing = false;
    }
    this.written++;
    this.config.onProgress?.(
      this.written,
      this.config.total_frames ?? 0,
      this.description,
    );
  }
  private async consume(frames: Iterable<{ frame: Frame } | number>) {
    this.requireActive();
    if (this.playing) throw new Error("Await previous playback");
    this.playing = true;
    try {
      // The scene generator owns skip transitions. A skipped or empty
      // segment must not open an encoder or allocate a GPU readback.
      let stream: FrameStream | undefined;
      try {
        for (const step of frames) {
          this.config.signal?.throwIfAborted();
          if (!this.write_to_movie) continue;
          if (!stream) {
            const renderer = this.config.renderer;
            if (!renderer)
              throw new Error("Animated output requires a renderer");
            await this.begin_animation();
            stream = new FrameStream(renderer, {
              write: (bytes) => this.write_frame(bytes),
            });
          }
          if (typeof step === "number") {
            const renderer = this.config.renderer;
            if (!renderer?.render_scene)
              throw new Error("Missing native renderer");
            renderer.render_scene(this.scene.camera, ...this.scene.mobjects);
            await stream.send();
          } else await stream.send(step.frame);
        }
        await stream?.drain();
      } catch (error) {
        await stream?.cancel();
        throw error;
      }
      if (stream) await this.end_animation();
    } catch (e) {
      if (!(e instanceof EndScene)) await this.abort();
      throw e;
    } finally {
      this.playing = false;
    }
  }
  play(...animations: AnimationType[]) {
    return this.consume(
      this.config.native
        ? this.scene.record_times(...animations)
        : this.scene.frames(...animations),
    );
  }
  wait(duration = this.scene.default_wait_time, stop?: () => boolean) {
    return this.consume(
      this.config.native
        ? this.scene.record_wait_times(duration, stop)
        : this.scene.wait_frames(duration, stop),
    );
  }
  add_audio_segment(
    samples: Int16Array,
    time?: number,
    gain_to_background = 0,
    gain = 0,
  ) {
    if (
      !this.config.write_to_movie ||
      this.config.subdivide_output ||
      this.ext === ".gif"
    )
      throw new Error("Audio requires a continuous MP4 or MOV");
    const audio = this.audio ?? this.create_audio_segment();
    audio.add(samples, time, gain, gain_to_background);
    this.audio = audio;
  }
  async add_sound(
    path: string,
    time?: number,
    gain = 0,
    gain_to_background = 0,
  ) {
    this.add_audio_segment(
      await decodeSound(await get_full_sound_file_path(path), this.config),
      time,
      gain_to_background,
      gain,
    );
  }
  async save_final_image(frame?: Pixels) {
    const path = this.get_image_file_path();
    const bytes = await this.pixels(frame);
    const out = await this.prepare(path, true);
    try {
      await out.write(bytes);
      await out.finish();
      this.report(path);
    } catch (e) {
      await out.abort();
      throw e;
    }
  }
  async finish() {
    if (this.playing || this.writing || this.inserting)
      throw new Error("Finish current playback or insert first");
    try {
      this.requireActive();
      if (this.ended_with_interrupt) return;
      if (this.output) await this.close_movie_pipe(this.audio);
      if (this.config.save_last_frame) {
        if (this.config.native) {
          this.scene.advance_preview(0);
          await this.save_final_image();
        } else await this.save_final_image(this.scene.preview_frame(0));
      }
      if (this.should_open_file()) await this.open_file();
    } finally {
      await this.abort();
    }
  }
  async abort() {
    const out = this.output;
    this.active = false;
    this.inserting = false;
    this.output = undefined;
    this.init_audio();
    await out?.abort();
  }
}
