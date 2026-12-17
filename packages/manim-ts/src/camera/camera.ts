import { type FractalCommand, PlaneFractal } from "../mobject/fractals.js";
import { type TextureCommand, textureCommand } from "../renderer/texture.js";
import { Uniforms, FRAME_DTYPE } from "../renderer/shader-source.js";
import { defaults } from "../defaults.js";
import { CameraFrame, type CameraFrameOptions } from "./camera-frame.js";
import { Point, Mobject } from "../mobject/mobject.js";
import { DotCloud } from "../mobject/types/dot-cloud.js";
import {
  RasterImage,
  TexturedSurface,
  ImageMobject,
} from "../mobject/types/image.js";
import {
  type Vec3,
  mul,
  matvec,
  sub,
  add,
  interpolate,
  normalize,
  cross,
  dot,
  get_dist,
} from "../utils/math.js";
import { VectorBatch, expandVector } from "../renderer/expand.js";
import { VMobject } from "../mobject/types/vector.js";
import { Surface } from "../mobject/types/surface.js";
import { expandSurface } from "../renderer/mesh.js";

export type DrawCommand =
  | FractalCommand
  | TextureCommand
  | {
      kind: "surface";
      clipDistances?: boolean;
      triangles: Float32Array<ArrayBuffer>;
      depth_test?: boolean;
    }
  | { kind: "dots"; depth_test?: boolean; first: number; count: number }
  | {
      kind: "vector";
      clipDistances?: boolean;
      depth_test?: boolean;
      fill: Float32Array<ArrayBuffer>;
      border: Float32Array<ArrayBuffer>;
      stroke: Float32Array<ArrayBuffer>;
      stroke_behind?: boolean;
    };
export interface Frame {
  bundle_draws?: boolean;
  samples?: 0 | 1 | 4;
  commands?: readonly DrawCommand[];
  width: number;
  height: number;
  dots: Float32Array<ArrayBuffer>;
  dotClip?: Float32Array<ArrayBuffer>;
  dotLighting?: Float32Array<ArrayBuffer>;
  background?: readonly [number, number, number, number];
}
export interface SnapshotSource {
  read(): Promise<Uint8Array>;
}
export interface SnapshotRenderer extends SnapshotSource {
  render(frame: Frame): void;
  render_scene?(camera: Camera, ...roots: Mobject[]): void;
}
export type PixelShape = readonly [number, number];
export interface CameraWindow {
  get_size(): PixelShape;
}
function pixelShape(width: number, height: number): PixelShape {
  for (const n of [width, height])
    if (!Number.isSafeInteger(n) || n <= 0)
      throw new RangeError("Invalid resolution");
  return Object.freeze([width, height] as const);
}
export class Camera {
  readonly default_pixel_shape: PixelShape;
  private targetShape: PixelShape;
  private outputScopes = 0;
  private followWindow = false;
  private windowTarget?: CameraWindow;
  get window() {
    return this.windowTarget;
  }
  set window(value: CameraWindow | undefined) {
    this.windowTarget = value;
    this.followWindow = value !== undefined;
  }
  get draw_at_window_size() {
    return this.followWindow && this.outputScopes === 0;
  }
  set draw_at_window_size(value: boolean) {
    this.followWindow = value;
  }
  get pixel_shape() {
    return this.targetShape;
  }
  get width() {
    return this.targetShape[0];
  }
  get height() {
    return this.targetShape[1];
  }
  readonly frame_uniforms = new Uniforms(FRAME_DTYPE);

  bundle_draws = defaults().camera.bundle_draws;
  draw_together = defaults().camera.draw_together;
  frame!: CameraFrame;
  light_source!: Point;
  renderer?: SnapshotRenderer;
  light_source_position: Vec3 = [-10, 10, 10];
  fps = defaults().camera.fps;
  constructor(
    width = 1920,
    height = 1080,
    public background: readonly [number, number, number, number] = [0, 0, 0, 1],
    /** Combined packed vector and surface data per capture. Excludes CPU temporaries and point clouds. */
    readonly maxVectorBytes = 64 * 1024 * 1024,
    readonly samples: 0 | 1 | 4 = 0,
    private readonly referenceShape?: readonly [number, number],
  ) {
    this.default_pixel_shape = pixelShape(width, height);
    this.targetShape = this.default_pixel_shape;
    if (![0, 1, 4].includes(samples))
      throw new RangeError("Expected 0, 1 or 4 samples");
    if (!Number.isSafeInteger(maxVectorBytes) || maxVectorBytes < 0)
      throw new RangeError("Invalid vector byte budget");
    this.init_frame();
    this.init_renderer();
    this.init_target();
    this.init_light_source();
  }
  init_frame(config: CameraFrameOptions = {}) {
    this.frame = new CameraFrame(config, this.referenceShape);
  }
  // Browser and CLI hosts own the GPU and its lifetime. An attached renderer
  // draws on capture, so reading the last frame never advances scene state.
  init_renderer(renderer?: SnapshotRenderer) {
    this.renderer = renderer;
  }
  init_light_source(position: Vec3 = this.light_source_position) {
    this.light_source_position = position;
    this.light_source = new Point(position);
  }
  static get_attachments(
    background: Frame["background"],
    color: GPUTextureView,
    depth: GPUTextureView,
    resolveTarget?: GPUTextureView,
  ): GPURenderPassDescriptor {
    return {
      colorAttachments: [
        {
          view: color,
          resolveTarget,
          loadOp: "clear",
          storeOp: "store",
          clearValue: background ? [...background] : [0, 0, 0, 1],
        },
      ],
      depthStencilAttachment: {
        view: depth,
        depthLoadOp: "clear",
        depthClearValue: 1,
        depthStoreOp: "store",
        stencilLoadOp: "clear",
        stencilClearValue: 0,
        stencilStoreOp: "store",
      },
    };
  }
  init_target(shape: PixelShape = this.get_target_shape()) {
    this.targetShape = pixelShape(...shape);
  }
  resize_target() {
    const [width, height] = this.get_target_shape();
    if (width !== this.width || height !== this.height)
      this.init_target([width, height]);
  }
  // Depth, not a captured boolean: asynchronous nested scopes can settle
  // out of order, and a preview can disconnect before a readback resolves.
  async at_output_resolution<T>(body: () => T | Promise<T>): Promise<T> {
    this.outputScopes++;
    try {
      this.resize_target();
      return await body();
    } finally {
      this.outputScopes--;
      this.resize_target();
    }
  }
  async get_frame_bytes(source: SnapshotSource | undefined = this.renderer) {
    if (!source) throw new Error("A snapshot renderer is required");
    const [width, height] = this.pixel_shape;
    const data = await source.read();
    if (data.byteLength !== 4 * width * height)
      throw new RangeError("Readback does not match camera resolution");
    return data;
  }
  async get_image(source: SnapshotSource | undefined = this.renderer) {
    return new RasterImage(
      this.width,
      this.height,
      await this.get_frame_bytes(source),
    );
  }
  get_pixel_size() {
    return this.frame.get_width() / this.width;
  }
  get_pixel_shape() {
    return this.pixel_shape;
  }
  get_target_shape(): PixelShape {
    return this.draw_at_window_size && this.window
      ? this.window.get_size()
      : this.default_pixel_shape;
  }
  get_pixel_width() {
    return this.width;
  }
  get_pixel_height() {
    return this.height;
  }
  get_aspect_ratio() {
    return this.width / this.height;
  }
  get_frame_width() {
    return this.frame.get_width();
  }
  get_frame_height() {
    return this.frame.get_height();
  }
  get_frame_shape() {
    return this.frame.get_shape();
  }
  get_frame_center() {
    return this.frame.get_center();
  }
  get_location() {
    return this.frame.get_implied_camera_location();
  }
  resize_frame_shape(fixed_dimension = false) {
    if (fixed_dimension)
      this.frame.set_width(
        this.get_frame_height() * this.get_aspect_ratio(),
        true,
      );
    else
      this.frame.set_height(
        this.get_frame_width() / this.get_aspect_ratio(),
        true,
      );
  }
  refresh_uniforms() {
    const frame = this.frame,
      scale = frame.get_scale(),
      focal = frame.get_focal_distance();
    const light = this.light_source.get_location(),
      cameraPosition = frame.get_implied_camera_location(),
      pixelSize = this.get_pixel_size();
    const view = frame.get_view_matrix();
    const columnMajor: number[] = [];
    for (let col = 0; col < 4; col++)
      for (const row of view) {
        const value = row[col];
        if (value === undefined) throw new RangeError("Incomplete view matrix");
        columnMajor.push(value);
      }
    this.frame_uniforms.update({
      view: columnMajor,
      frame_scale: scale,
      frame_rescale_factors: [
        2 / frame.reference_shape[0],
        2 / frame.reference_shape[1],
        scale / focal,
      ],
      pixel_size: pixelSize,
      camera_position: cameraPosition,
      light_position: light,
    });
    // CPU expansion uses the same samples before rounding the uniform block.
    return { light, scale, focal, cameraPosition, pixelSize };
  }
  capture(...roots: Mobject[]): Frame {
    this.resize_target();
    const { light, scale, focal, cameraPosition, pixelSize } =
      this.refresh_uniforms();
    let remaining = this.maxVectorBytes;
    const reserveVertices = (count: number, stride = 48) => {
      remaining -= count * stride;
      if (remaining < 0)
        throw new RangeError("Frame exceeds vector byte budget");
    };
    const data: number[] = [];
    let lighting: number[] | undefined, dotClip: number[] | undefined;
    const center = this.frame.get_center(),
      inverse = this.frame.get_inverse_camera_rotation_matrix();
    const projected = (v: Vec3, relative: boolean, fixed: number): Vec3 => {
      const moved = mul(
        matvec(inverse, relative ? v : sub(v, center)),
        1 / scale,
      );
      const [x, y, z] =
        fixed === 0 ? moved : add(mul(moved, 1 - fixed), mul(v, fixed));
      return [
        (x * this.width) / this.frame.reference_shape[0],
        (y * this.height) / this.frame.reference_shape[1],
        (z * scale) / focal,
      ];
    };
    const commands: DrawCommand[] = [];
    const batch = new VectorBatch(commands);
    const clipPoint = (
      v: Vec3,
      fixed: number,
    ): readonly [number, number, number, number] => {
      const [x, y, z] = projected(v, false, fixed);
      return [
        (2 * x) / this.width,
        (2 * y) / this.height,
        0.5 * (1 - 1.1 * z),
        1 - z,
      ];
    };
    let first = 0,
      depth_test = false;
    const flushDots = () => {
      const end = data.length / 16;
      if (end > first)
        commands.push({ kind: "dots", first, count: end - first, depth_test });
      first = end;
    };
    // Resolve visits every occurrence. Stable z sorting never mutates scene/update order.
    const visible = roots
      .flatMap((r) => r.get_family())
      .filter((m) => m.has_points())
      .sort((a, b) => a.z_index - b.z_index);
    for (const m of visible) {
      if (!(m instanceof VMobject)) batch.flush();
      if (
        m.get_color_program() &&
        (!(m instanceof VMobject || m instanceof Surface) ||
          m instanceof TexturedSurface)
      ) {
        throw new TypeError(
          "No portable vertex color stage for " +
            m.constructor.name +
            "; fragment color programs are unsupported",
        );
      }
      const fixed = m.fixed_frame_factor,
        frameScale = interpolate(scale, 1, fixed);
      const pixel = (pixelSize * frameScale) / scale;
      if (m.depth_test !== depth_test) {
        flushDots();
        depth_test = m.depth_test;
      }
      if (m instanceof PlaneFractal) {
        flushDots();
        reserveVertices(6);
        commands.push(
          m.command((p) => clipPoint(p, fixed), cameraPosition, light),
        );
        continue;
      }
      if (m instanceof ImageMobject || m instanceof TexturedSurface) {
        flushDots();
        commands.push(
          textureCommand(
            m,
            (p) => clipPoint(p, fixed),
            cameraPosition,
            light,
            reserveVertices,
          ),
        );
        continue;
      }
      if (m instanceof Surface) {
        flushDots();
        commands.push({
          kind: "surface",
          clipDistances: !!m.clip_planes.length,
          depth_test,
          triangles: expandSurface(
            m,
            (p) => clipPoint(p, fixed),
            cameraPosition,
            light,
            reserveVertices,
          ),
        });
        continue;
      }
      if (m instanceof VMobject && m.has_points()) {
        flushDots();
        const command = expandVector(m, {
          reserveVertices: (n) =>
            reserveVertices(n, m.clip_planes.length ? 64 : 48),
          clipPoint: (v) => clipPoint(v, fixed),
          cameraPosition,
          light,
          scale: frameScale,
          pixelSize: pixel,
        });
        if (this.draw_together) batch.append(m, command);
        else commands.push(command);
        continue;
      }
      if (!(m instanceof DotCloud)) continue;
      const lit = m.shading.some((x) => x !== 0);
      if (lit && !lighting)
        lighting = new Array<number>(data.length / 2).fill(0);
      for (const { point, radius, rgba } of m.records()) {
        if (radius === 0) continue;
        const toward = normalize(sub(cameraPosition, point));
        const right = mul(normalize(cross([0, 1, 1], toward)), radius);
        const up = mul(normalize(cross(toward, right)), radius);
        if (m.clip_planes.length && !dotClip)
          dotClip = new Array<number>((data.length / 16) * 12).fill(0);
        if (dotClip)
          dotClip.push(
            ...m.clip_distances(point),
            ...m.clip_distances(right, true),
            ...m.clip_distances(up, true),
          );
        // Dot-local orthonormal basis; normalize distances by radius.
        if (lighting) {
          if (lit) {
            const l = mul(sub(light, point), 1 / radius);
            lighting.push(
              dot(l, right) / radius,
              dot(l, up) / radius,
              dot(l, toward),
              get_dist(cameraPosition, point) / radius,
              ...m.shading,
              0,
            );
          } else lighting.push(0, 0, 0, 0, 0, 0, 0, 0);
        }
        data.push(
          ...projected(point, false, fixed),
          radius,
          ...rgba,
          m.anti_alias_width * pixel,
          m.glow_factor,
          ...projected(right, true, fixed),
          ...projected(up, true, fixed),
        );
      }
    }
    batch.flush();
    flushDots();
    const frame: Frame = {
      commands,
      bundle_draws: this.bundle_draws,
      samples: this.samples,
      background: this.background,
      width: this.width,
      height: this.height,
      dots: new Float32Array(data),
      dotClip: dotClip ? new Float32Array(dotClip) : undefined,
      dotLighting: lighting ? new Float32Array(lighting) : undefined,
    };
    this.renderer?.render(frame);
    return frame;
  }
}
export class ThreeDCamera extends Camera {
  constructor(
    width = 1920,
    height = 1080,
    background?: Camera["background"],
    maxVectorBytes?: number,
    samples: 0 | 1 | 4 = 4,
    referenceShape?: readonly [number, number],
  ) {
    super(width, height, background, maxVectorBytes, samples, referenceShape);
  }
}
