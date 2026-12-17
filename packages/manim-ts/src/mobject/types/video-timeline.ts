// VideoSource.seek and index_of use stream ticks, not media-relative seconds.
// Keep the rational through the keyframe comparison; division followed by
// multiplication in JS can put an exact keyframe just before its own tick.
export type VideoRatio = readonly [numerator: number, denominator: number];
export interface VideoTimestamp {
  readonly pts: number | null;
  readonly key_frame?: boolean;
}
export const MAX_VIDEO_TIMESTAMPS = 1_000_000;

function ratio(value: VideoRatio): VideoRatio {
  if (!value.every((x) => Number.isSafeInteger(x) && x > 0))
    throw new RangeError("Invalid video rational");
  return Object.freeze([value[0], value[1]] as const);
}

export class VideoTimeline {
  readonly time_base?: VideoRatio;
  readonly average_rate?: VideoRatio;
  private readonly ticks: Float64Array;
  private readonly keys: Uint32Array;
  constructor(
    frames: Iterable<VideoTimestamp>,
    time_base?: VideoRatio,
    average_rate?: VideoRatio,
  ) {
    this.time_base = time_base && ratio(time_base);
    this.average_rate = average_rate && ratio(average_rate);
    const ticks: number[] = [],
      keys: number[] = [];
    for (const { pts, key_frame } of frames) {
      if (ticks.length >= MAX_VIDEO_TIMESTAMPS)
        throw new RangeError("Video timestamp budget exceeded");
      if (pts !== null && !Number.isSafeInteger(pts))
        throw new RangeError("Invalid video PTS");
      if (key_frame && pts !== null) keys.push(ticks.length);
      ticks.push(pts ?? NaN);
    }
    if (!ticks.length) throw new RangeError("Empty video timeline");
    this.ticks = Float64Array.from(ticks);
    // A timestamp discontinuity must not invalidate the binary search.
    this.keys = Uint32Array.from(
      keys.sort((a, b) => this.tick(a) - this.tick(b) || a - b),
    );
  }
  get length() {
    return this.ticks.length;
  }
  private tick(index: number) {
    const value = this.ticks[index];
    if (value === undefined) throw new RangeError("Missing video timestamp");
    return value;
  }
  timestamp(index: number): VideoTimestamp {
    const value = this.tick(index);
    return { pts: Number.isNaN(value) ? null : value };
  }
  /** Return a decoded ordinal, not a presentation index. */
  seek(index: number, fps: number) {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      !(fps > 0 && Number.isFinite(fps))
    )
      throw new RangeError("Invalid video seek");
    if (!this.time_base || !this.keys.length) return 0;
    const [num, den] = this.time_base,
      rate = this.average_rate;
    const tick =
      rate && rate[0] / rate[1] === fps
        ? Number(
            (BigInt(index) * BigInt(rate[1]) * BigInt(den)) /
              (BigInt(rate[0]) * BigInt(num)),
          )
        : Math.trunc(((index / fps) * den) / num);
    let lo = 0,
      hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1,
        ordinal = this.keys[mid];
      if (ordinal === undefined) throw new RangeError("Missing keyframe");
      if (this.tick(ordinal) <= tick) lo = mid + 1;
      else hi = mid;
    }
    return this.keys[lo - 1] ?? 0;
  }
}
