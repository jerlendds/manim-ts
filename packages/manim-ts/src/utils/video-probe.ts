// Parse numeric ffprobe sections incrementally. Never accumulate full probe
// output or accept metadata tags as indexes, timestamps or stream dimensions.
import {
  MAX_VIDEO_TIMESTAMPS,
  VideoTimeline,
  type VideoRatio,
  type VideoTimestamp,
} from "../mobject/types/video-timeline.js";

function rational(value: string | undefined): VideoRatio | undefined {
  if (!value || !/^\d+\/\d+$/.test(value)) return;
  const [n, d] = value.split("/").map(Number);
  if (n && d && Number.isSafeInteger(n) && Number.isSafeInteger(d))
    return [n, d];
}
function positive(value: string | undefined) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
function nearestCount(value: number) {
  const whole = Math.floor(value);
  return Math.max(
    1,
    value - whole === 0.5 && whole % 2 === 0 ? whole : Math.round(value),
  );
}
export function probeArgs(timed: boolean) {
  const entries =
    "stream=width,height,r_frame_rate,avg_frame_rate,time_base,nb_frames,duration_ts:format=duration";
  return [
    "-select_streams",
    "v:0",
    "-show_entries",
    timed ? entries + ":frame=pts,key_frame:frame_side_data=" : entries,
    "-of",
    "compact=p=1:nk=0",
  ];
}
export class VideoProbe {
  private stream?: Map<string, string>;
  private duration = 0;
  private tail = "";
  private readonly frames: VideoTimestamp[] = [];
  constructor(private readonly timed: boolean) {}
  push(chunk: Buffer) {
    const lines = (this.tail + chunk.toString("latin1")).split("\n");
    this.tail = lines.pop() ?? "";
    if (this.tail.length > 16384)
      throw new RangeError("Oversized ffprobe record");
    for (const line of lines) this.line(line);
  }
  private line(line: string) {
    if (line.length > 16384) throw new RangeError("Oversized ffprobe record");
    const [section, ...members] = line.trim().split("|");
    if (section !== "stream" && section !== "format" && section !== "frame")
      return;
    const values = new Map<string, string>();
    for (const entry of members) {
      const eq = entry.indexOf("=");
      if (eq < 1) break; // Nested side-data section, not part of the record.
      values.set(entry.slice(0, eq), entry.slice(eq + 1));
    }
    if (section === "stream") {
      if (this.stream) throw new Error("Expected one video stream");
      this.stream = values;
    } else if (section === "format")
      this.duration = positive(values.get("duration"));
    else if (this.timed) {
      if (this.frames.length >= MAX_VIDEO_TIMESTAMPS)
        throw new RangeError("Video timestamp budget exceeded");
      const raw = values.get("pts");
      const pts = raw === undefined || raw === "N/A" ? null : Number(raw);
      if (pts !== null && !Number.isSafeInteger(pts))
        throw new RangeError("Unsupported video timestamp");
      this.frames.push({ pts, key_frame: values.get("key_frame") === "1" });
    }
  }
  finish() {
    if (this.tail) this.line(this.tail);
    this.tail = "";
    const stream = this.stream;
    if (!stream) throw new Error("Missing video stream metadata");
    const width = positive(stream.get("width")),
      height = positive(stream.get("height"));
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      !width ||
      !height
    )
      throw new RangeError("Invalid video dimensions");
    const rate =
      rational(stream.get("avg_frame_rate")) ??
      rational(stream.get("r_frame_rate")) ??
      ([30, 1] as const);
    const fps = rate[0] / rate[1];
    const base = rational(stream.get("time_base"));
    const seconds =
      (base ? (positive(stream.get("duration_ts")) * base[0]) / base[1] : 0) ||
      this.duration;
    const count =
      positive(stream.get("nb_frames")) ||
      (seconds ? nearestCount(seconds * fps) : this.frames.length);
    const timeline = this.timed
      ? new VideoTimeline(this.frames, base, rate)
      : undefined;
    this.frames.length = 0;
    return { width, height, fps, count, timeline };
  }
}
