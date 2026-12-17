// Node-only bounded video adapter. No shell, remote URLs, external playlists or
// arbitrary codec flags. Give the demuxer a seekable read-only descriptor.
import { spawn } from "node:child_process";
import { open, mkdtemp, rm, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { constants, readSync } from "node:fs";
import { VideoProbe, probeArgs } from "./video-probe.js";
import { decodePNG } from "./png.js";
import { RasterImage } from "../mobject/types/image.js";
import { VideoSource, PRELOAD_LIMIT } from "../mobject/types/video.js";

const limit = PRELOAD_LIMIT;
const common = [
  "-v",
  "error",
  "-max_alloc",
  "128000000",
  "-protocol_whitelist",
  "fd",
  "-format_whitelist",
  "avi,mov,matroska,webm,gif",
  "-max_pixels",
  String(limit / 4),
  "-threads",
  "2",
];

async function processClip(
  program: "ffprobe" | "ffmpeg",
  args: string[],
  fd: number,
  signal: AbortSignal,
  consume: (chunk: Buffer) => void | Promise<void>,
) {
  signal.throwIfAborted();
  const child = spawn(program, args, {
    stdio: [fd, "pipe", "pipe"],
    signal,
    killSignal: "SIGKILL",
    env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  const closed = new Promise<number | null>((resolve) =>
    child.once("close", resolve),
  );
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  let diagnostic = "";
  try {
    if (!child.stderr || !child.stdout)
      throw new Error("Missing FFmpeg output pipes");
    child.stderr.setEncoding("utf8").on("data", (message: string) => {
      diagnostic = (diagnostic + message).slice(-4096);
    });
    for await (const chunk of child.stdout) {
      if (!Buffer.isBuffer(chunk)) throw new TypeError("Expected byte output");
      await consume(chunk);
    }
    const code = await closed;
    signal.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0)
      throw new Error(program + " exited " + code + ": " + diagnostic);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await closed;
  }
}
/** Local still-image adapter. Keep the descriptor open from signature check
 * through decoding; never hand a filename or unrestricted demuxer to FFmpeg. */
export async function readRasterFile(
  path: string,
  signal?: AbortSignal,
  budget = 64 * 1024 * 1024,
) {
  signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const size = info.size;
    if (!info.isFile() || !size || size > Math.min(budget, 64 * 1024 * 1024))
      throw new RangeError(
        "Expected a nonempty raster file within the input budget",
      );
    const header = Buffer.alloc(8);
    await file.read(header, 0, header.length, 0);
    const magic = header.toString("latin1", 0, 6);
    const format =
      header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
        ? "jpeg_pipe"
        : magic === "GIF87a" || magic === "GIF89a"
          ? "gif"
          : null;
    if (!format) {
      const bytes = await file.readFile({ signal });
      if (bytes.length !== size) throw new Error("Raster changed during read");
      return { image: await decodePNG(bytes, signal), size };
    }

    const deadline = AbortSignal.timeout(60_000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    // Encode one straight-alpha frame as PNG so the existing bounded decoder
    // checks dimensions and scanline lengths without a second probe process.
    const chunks: Buffer[] = [];
    let length = 0;
    await processClip(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-max_alloc",
        "128000000",
        "-protocol_whitelist",
        "fd",
        "-f",
        format,
        "-max_pixels",
        String(limit / 4),
        "-threads",
        "2",
        "-noautorotate",
        "-i",
        "fd:",
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-an",
        "-threads",
        "1",
        "-pix_fmt",
        "rgba",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      file.fd,
      stop,
      (chunk) => {
        length += chunk.length;
        if (length > 64 * 1024 * 1024)
          throw new RangeError("Raster output exceeds 64 MiB");
        chunks.push(chunk);
      },
    );
    return {
      image: await decodePNG(Buffer.concat(chunks, length), stop),
      size,
    };
  } finally {
    await file.close();
  }
}

/** Decode the first video stream of a trusted regular file. Requires FFmpeg
 * with fd: input. Preload only: <=64 MB straight RGBA, <=100k frames, 60s. */
export function readVideo(path: string, signal?: AbortSignal) {
  return decode(path, signal, 60_000);
}
interface Spool {
  file: FileHandle;
  maxBytes: number;
}
async function decode(
  path: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  spool?: Spool,
): Promise<VideoSource> {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const flags = constants.O_RDONLY | constants.O_NONBLOCK;
  const clip = await open(path, flags);
  try {
    const stat = await clip.stat();
    if (!stat.isFile() || !stat.size)
      throw new TypeError("Expected nonempty regular video file");
    // Separate open file descriptions: probing must not advance decoder state.
    const probe = await open(path, flags);
    const metadata = new VideoProbe(!!spool);
    try {
      const check = await probe.stat();
      if (stat.dev !== check.dev || stat.ino !== check.ino)
        throw new Error("Video changed before probing");
      await processClip(
        "ffprobe",
        [...common, ...probeArgs(!!spool), "-i", "fd:"],
        probe.fd,
        stop,
        (chunk) => metadata.push(chunk),
      );
    } finally {
      await probe.close();
    }
    const { width, height, fps, count, timeline } = metadata.finish();
    const stride = width * height * 4;
    if (!Number.isSafeInteger(stride) || stride < 4 || stride > limit)
      throw new RangeError("Invalid decoded dimensions");
    if (spool && timeline && timeline.length * stride > spool.maxBytes)
      throw new RangeError("Decoded clip exceeds disk budget");
    const frames: RasterImage[] = [];
    const buffer = Buffer.alloc(spool ? 0 : stride);
    let offset = 0;
    await processClip(
      "ffmpeg",
      [
        "-nostdin",
        "-xerror",
        ...common,
        "-noautorotate",
        "-i",
        "fd:",
        "-map",
        "0:v:0",
        "-an",
        "-threads",
        "1",
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "rgba",
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      clip.fd,
      stop,
      async (chunk) => {
        let start = 0;
        if (spool) {
          if (offset + chunk.length > spool.maxBytes)
            throw new RangeError("Decoded clip exceeds disk budget");
          while (start < chunk.length) {
            stop.throwIfAborted();
            const { bytesWritten } = await spool.file.write(
              chunk,
              start,
              chunk.length - start,
              offset,
            );
            if (!bytesWritten) throw new Error("Video spool write stalled");
            start += bytesWritten;
            offset += bytesWritten;
          }
          return;
        }
        while (start < chunk.length) {
          if (frames.length >= 100000 || (frames.length + 1) * stride > limit)
            throw new RangeError("Video exceeds preload limit");
          const copied = chunk.copy(buffer, offset, start);
          start += copied;
          offset += copied;
          if (offset === stride) {
            frames.push(new RasterImage(width, height, buffer));
            offset = 0;
          }
        }
      },
    );
    stop.throwIfAborted();
    if (spool) {
      if (!offset || offset % stride)
        throw new Error("Incomplete spooled video frame");
      if (!timeline || timeline.length !== offset / stride)
        throw new Error("Frame count differs between ffprobe and FFmpeg");
      const finalStat = await clip.stat();
      if (finalStat.size !== stat.size || finalStat.mtimeMs !== stat.mtimeMs)
        throw new Error("Video changed during decode");
      return new VideoSource(
        {
          width,
          height,
          timeline,
          num_frames: count,
          read(index) {
            signal?.throwIfAborted();
            const fd = spool.file.fd;
            if (fd < 0) throw new Error("Video spool is closed");
            const pixels = Buffer.allocUnsafe(stride);
            let position = 0;
            while (position < stride) {
              const bytes = readSync(
                fd,
                pixels,
                position,
                stride - position,
                index * stride + position,
              );
              if (!bytes) throw new Error("Truncated video spool");
              position += bytes;
            }
            return new RasterImage(width, height, pixels);
          },
        },
        fps,
        path,
      );
    }
    if (offset || !frames.length) throw new Error("Incomplete video frames");
    return new VideoSource(frames, fps, path);
  } finally {
    await clip.close();
  }
}

export interface VideoSpoolOptions {
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  directory?: string;
}
/** Decode once into an unlinked file (POSIX). Random access after opening
 * is synchronous so a frame update never depends on promise completion order.
 * Keep the handle alive while using any scene, updater or copy of the clip. */
export async function openVideo(
  path: string,
  {
    maxBytes = 2 ** 31,
    timeoutMs = 300_000,
    signal,
    directory = tmpdir(),
  }: VideoSpoolOptions = {},
) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 4)
    throw new RangeError("Expected positive video disk budget");
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 2147483647
  )
    throw new RangeError("Invalid decode timeout");
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(directory, "manim-video-"));
  const target = join(dir, "frames.rgba");
  let file: FileHandle | undefined;
  try {
    try {
      file = await open(target, "wx+", 0o600);
      await unlink(target);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const source = await decode(path, signal, timeoutMs, { file, maxBytes });
    const handle = file;
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= handle.close());
    return { source, close, [Symbol.asyncDispose]: close };
  } catch (error) {
    await file?.close();
    throw error;
  }
}

/** Scoped counterpart of VideoSource._sources. The library, not a scene copy,
 * owns every disk descriptor. Concurrent requests coalesce by absolute path. */
export class VideoLibrary {
  private readonly pending = new Map<string, ReturnType<typeof openVideo>>();
  private readonly controller = new AbortController();
  private closing?: Promise<void>;
  private readonly options: VideoSpoolOptions;
  constructor(options: VideoSpoolOptions = {}) {
    this.options = {
      ...options,
      signal: options.signal
        ? AbortSignal.any([options.signal, this.controller.signal])
        : this.controller.signal,
    };
  }
  async get(path: string, preload?: boolean | null) {
    const key = resolve(path);
    this.options.signal?.throwIfAborted();
    let job = this.pending.get(key);
    const first = !job;
    if (!job) {
      job = openVideo(key, this.options);
      this.pending.set(key, job);
    }
    let clip: Awaited<ReturnType<typeof openVideo>>;
    try {
      clip = await job;
    } catch (error) {
      if (this.pending.get(key) === job) this.pending.delete(key);
      throw error;
    }
    this.options.signal?.throwIfAborted();
    const { source } = clip;
    if (!source.preloaded && (preload ?? (first && source.fits_at_once()))) {
      source.read_all();
      await clip.close();
    }
    this.options.signal?.throwIfAborted();
    return source;
  }
  close() {
    if (!this.closing) {
      this.controller.abort();
      const jobs = Array.from(this.pending.values());
      this.pending.clear();
      this.closing = Promise.allSettled(jobs).then(async (results) => {
        const handles = results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        const closed = await Promise.allSettled(
          handles.map((handle) => handle.close()),
        );
        const errors = closed.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (errors.length)
          throw new AggregateError(errors, "Failed to close video sources");
      });
    }
    return this.closing;
  }
  [Symbol.asyncDispose]() {
    return this.close();
  }
}
