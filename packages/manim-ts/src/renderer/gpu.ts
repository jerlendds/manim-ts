// Device-local resources for the record-based ManimGL WebGPU pipeline.
import { PipelineState, SharedBuffer } from "./gpu-state.js";
import {
  DATA_BINDING,
  FIRST_TEXTURE_BINDING,
  FRAME_DTYPE,
  FRAME_GROUP,
  SAMPLER_BINDING,
  TEXTURE_KINDS,
  Uniforms,
  type TextureKind,
} from "./shader-source.js";
import type { RasterImage } from "../mobject/types/image.js";

type Encoder = GPURenderPassEncoder | GPURenderBundleEncoder;
export class RenderPass {
  private bound = new Map<number, { group: GPUBindGroup; offsets: number[] }>();
  private pipeline_in_use?: GPURenderPipeline;
  constructor(
    readonly encoder: Encoder,
    readonly frame_bind_group: GPUBindGroup,
  ) {
    this.forget();
  }
  forget() {
    this.bound.clear();
    this.pipeline_in_use = undefined;
    this.bind(FRAME_GROUP, this.frame_bind_group);
  }
  bind(index: number, group: GPUBindGroup, offsets: readonly number[] = []) {
    const prior = this.bound.get(index);
    if (
      prior?.group === group &&
      prior.offsets.length === offsets.length &&
      prior.offsets.every((n, i) => n === offsets[i])
    )
      return;
    const copy = [...offsets];
    this.encoder.setBindGroup(index, group, copy);
    this.bound.set(index, { group, offsets: copy });
  }
  draw(pipeline: GPURenderPipeline, vertices: number, indices?: GPUBuffer) {
    if (pipeline !== this.pipeline_in_use) {
      this.encoder.setPipeline(pipeline);
      this.pipeline_in_use = pipeline;
    }
    if (indices) {
      this.encoder.setIndexBuffer(indices, "uint32");
      this.encoder.drawIndexed(vertices);
    } else this.encoder.draw(vertices);
  }
  replay(bundle: GPURenderBundle) {
    if (!("executeBundles" in this.encoder))
      throw new Error("Cannot nest render bundles");
    this.encoder.executeBundles([bundle]);
    this.forget();
  }
}

export function build_pipeline(
  device: GPUDevice,
  layout: GPUPipelineLayout,
  module: GPUShaderModule,
  state: PipelineState,
  samples: number,
) {
  return device.createRenderPipeline({
    layout,
    vertex: { module, entryPoint: "vs_main", buffers: [] },
    fragment: {
      module,
      entryPoint: "fs_main",
      targets: [
        {
          format: "rgba8unorm",
          writeMask: state.color_write_mask(),
          blend: {
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
            alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
          },
        },
      ],
    },
    primitive: { topology: "triangle-list" },
    depthStencil: state.depth_stencil_descriptor(),
    multisample: { count: samples },
  });
}

export function stack_view(texture: GPUTexture) {
  return texture.createView({ dimension: "2d-array" });
}
type Layouts = readonly [GPUBindGroupLayout, GPUPipelineLayout];
export class Gpu {
  readonly frame_uniforms = new Uniforms(FRAME_DTYPE);
  private frame_version = 0;
  readonly frame_buffer: GPUBuffer;
  readonly frame_layout: GPUBindGroupLayout;
  readonly mobject_layout: GPUBindGroupLayout;
  readonly frame_bind_group: GPUBindGroup;
  rebinds = 0;
  private modules = new Map<string, GPUShaderModule>();
  private images = new Map<string | RasterImage, GPUTexture>();
  private stacks = new Map<
    unknown,
    { texture: GPUTexture; view: GPUTextureView }
  >();
  private samplers = new Map<string, GPUSampler>();
  private layouts = new Map<string, Layouts>();
  private pipelines = new Map<
    GPUPipelineLayout,
    Map<GPUShaderModule, Map<string, GPURenderPipeline>>
  >();
  private buffers = new Map<string, SharedBuffer>();
  get queue() {
    return this.device.queue;
  }
  constructor(
    readonly device: GPUDevice,
    public samples = 1,
    private readonly readImage?: (path: string) => RasterImage,
  ) {
    const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.frame_buffer = device.createBuffer({
      size: this.frame_uniforms.bytes.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.frame_layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility, buffer: { type: "uniform" } }],
    });
    this.frame_bind_group = device.createBindGroup({
      layout: this.frame_layout,
      entries: [{ binding: 0, resource: { buffer: this.frame_buffer } }],
    });
    this.mobject_layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility,
          buffer: { type: "uniform", hasDynamicOffset: true },
        },
      ],
    });
  }
  module(code: string) {
    let module = this.modules.get(code);
    if (!module) {
      module = this.device.createShaderModule({ code });
      this.modules.set(code, module);
    }
    return module;
  }
  texture(path: string | RasterImage) {
    let texture = this.images.get(path);
    if (!texture) {
      const image = typeof path === "string" ? this.readImage?.(path) : path;
      if (!image) throw new Error("No prepared raster for " + path);
      texture = this.upload([image]);
      this.images.set(path, texture);
    }
    return texture;
  }
  layer_texture(layers: readonly RasterImage[]) {
    const first = layers[0],
      limits = this.device.limits;
    if (
      !first ||
      layers.length > limits.maxTextureArrayLayers ||
      Math.max(first.width, first.height) > limits.maxTextureDimension2D
    )
      throw new RangeError("Invalid WebGPU texture dimensions");
    return this.device.createTexture({
      size: [first.width, first.height, layers.length],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }
  write_layers(texture: GPUTexture, layers: readonly RasterImage[]) {
    const { width, height, depthOrArrayLayers } = texture;
    if (
      layers.length !== depthOrArrayLayers ||
      layers.some((image) => image.width !== width || image.height !== height)
    )
      throw new RangeError("Texture shape changed");
    for (const [z, image] of layers.entries())
      this.queue.writeTexture(
        { texture, origin: { z } },
        image.pixels(),
        { bytesPerRow: width * 4 },
        { width, height },
      );
  }
  private upload(layers: readonly RasterImage[]) {
    const texture = this.layer_texture(layers);
    try {
      this.write_layers(texture, layers);
      return texture;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }
  texture_stack(key: unknown, layers: readonly RasterImage[]) {
    let stack = this.stacks.get(key);
    if (!stack) {
      const texture = this.upload(layers);
      stack = { texture, view: stack_view(texture) };
      this.stacks.set(key, stack);
    }
    return stack.view;
  }
  sampler(mode: "nearest" | "linear" = "linear") {
    let sampler = this.samplers.get(mode);
    if (!sampler) {
      if (mode !== "nearest" && mode !== "linear")
        throw new TypeError("Unsupported filter");
      sampler = this.device.createSampler({ minFilter: mode, magFilter: mode });
      this.samplers.set(mode, sampler);
    }
    return sampler;
  }
  bind_layouts(kinds: readonly TextureKind[] = []): Layouts {
    const key = kinds.join(",");
    const existing = this.layouts.get(key);
    if (existing) return existing;
    const visibility = GPUShaderStage.FRAGMENT;
    const entries: GPUBindGroupLayoutEntry[] = [
      {
        binding: DATA_BINDING,
        visibility: visibility | GPUShaderStage.VERTEX,
        buffer: { type: "read-only-storage", hasDynamicOffset: true },
      },
    ];
    if (kinds.length)
      entries.push({
        binding: SAMPLER_BINDING,
        visibility,
        sampler: { type: "filtering" },
      });
    kinds.forEach((kind, i) =>
      entries.push({
        binding: FIRST_TEXTURE_BINDING + i,
        visibility,
        texture: { viewDimension: TEXTURE_KINDS[kind][1] },
      }),
    );
    const resources = this.device.createBindGroupLayout({ entries });
    const layout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.frame_layout, this.mobject_layout, resources],
    });
    const result = [resources, layout] as const;
    this.layouts.set(key, result);
    return result;
  }
  pipeline(
    layout: GPUPipelineLayout,
    module: GPUShaderModule,
    state: PipelineState,
  ) {
    let modules = this.pipelines.get(layout);
    if (!modules) this.pipelines.set(layout, (modules = new Map()));
    let variants = modules.get(module);
    if (!variants) modules.set(module, (variants = new Map()));
    const key = JSON.stringify([state, this.samples]);
    let pipeline = variants.get(key);
    if (!pipeline) {
      pipeline = build_pipeline(
        this.device,
        layout,
        module,
        state,
        this.samples,
      );
      variants.set(key, pipeline);
    }
    return pipeline;
  }
  uniform_buffer(size: number) {
    return this.shared_buffer(
      "uniform:" + size,
      this.mobject_layout,
      GPUBufferUsage.UNIFORM,
      this.device.limits.minUniformBufferOffsetAlignment,
      256 * size,
    );
  }
  data_buffer(size: number) {
    return this.shared_buffer(
      "records:" + size,
      this.bind_layouts()[0],
      GPUBufferUsage.STORAGE,
      this.device.limits.minStorageBufferOffsetAlignment,
      4096 * size,
    );
  }
  shared_buffer(
    key: string,
    layout: GPUBindGroupLayout,
    usage: GPUBufferUsageFlags,
    alignment: number,
    capacity: number,
  ) {
    let shared = this.buffers.get(key);
    if (!shared) {
      shared = new SharedBuffer(
        this.device,
        layout,
        usage,
        alignment,
        capacity,
        () => {
          this.rebinds++;
        },
      );
      this.buffers.set(key, shared);
    }
    return shared;
  }
  begin_writes() {
    for (const b of this.buffers.values()) b.reset();
  }
  end_writes() {
    for (const b of this.buffers.values()) b.upload();
    this.send_frame_uniforms();
  }
  send_frame_uniforms() {
    if (this.frame_version === this.frame_uniforms.version) return;
    this.queue.writeBuffer(this.frame_buffer, 0, this.frame_uniforms.bytes);
    this.frame_version = this.frame_uniforms.version;
  }
  render_pass(
    attachments: GPURenderPassDescriptor,
    draw: (pass: RenderPass) => void,
  ) {
    const command = this.device.createCommandEncoder();
    const encoder = command.beginRenderPass(attachments);
    try {
      draw(new RenderPass(encoder, this.frame_bind_group));
    } finally {
      encoder.end();
    }
    this.queue.submit([command.finish()]);
  }
  bundle(draw: (pass: RenderPass) => void) {
    const encoder = this.device.createRenderBundleEncoder({
      colorFormats: ["rgba8unorm"],
      depthStencilFormat: "depth24plus-stencil8",
      sampleCount: this.samples,
    });
    draw(new RenderPass(encoder, this.frame_bind_group));
    return encoder.finish();
  }
  dispose() {
    this.frame_buffer.destroy();
    for (const texture of this.images.values()) texture.destroy();
    for (const stack of this.stacks.values()) stack.texture.destroy();
    for (const shared of this.buffers.values()) shared.dispose();
    this.buffers.clear();
    this.images.clear();
    this.stacks.clear();
    this.samplers.clear();
    this.layouts.clear();
    this.modules.clear();
    this.pipelines.clear();
  }
}
