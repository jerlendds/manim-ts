import type { Mobject } from "../mobject/mobject.js";
import type { Gpu } from "./gpu.js";
import type { PipelineState } from "./gpu-state.js";
import {
  get_shader_code,
  DATA_BINDING,
  FIRST_TEXTURE_BINDING,
  SAMPLER_BINDING,
  type TextureKind,
  type ShaderLibrary,
} from "./shader-source.js";

export type Replacements = Readonly<Record<string, string>>;
export type ModuleSpec = readonly [string, string, Replacements];
export class Material {
  readonly record_size;
  readonly verts_per_record;
  readonly texture_names: string[];
  readonly texture_kinds: TextureKind[];
  readonly resource_layout: GPUBindGroupLayout;
  readonly pipeline_layout: GPUPipelineLayout;
  readonly uniform_buffer;
  readonly data_buffer;
  readonly modules = new Map<string, GPUShaderModule>();
  constructor(
    readonly gpu: Gpu,
    mobject: Mobject,
    specs: readonly ModuleSpec[],
    private readonly library?: ShaderLibrary,
  ) {
    const textures = mobject.textures;
    this.texture_names = [...textures.keys()];
    this.texture_kinds = [...textures.values()].map((source) => source.kind());
    this.record_size = mobject.data_dtype.itemsize;
    this.verts_per_record = mobject.verts_per_record;
    [this.resource_layout, this.pipeline_layout] = gpu.bind_layouts(
      this.texture_kinds,
    );
    this.uniform_buffer = gpu.uniform_buffer(
      mobject.get_draw_uniforms().dtype.itemsize,
    );
    this.data_buffer = gpu.data_buffer(this.record_size);
    for (const [name, file, replacements] of specs)
      this.modules.set(
        name,
        gpu.module(this.get_code(mobject, file, replacements)),
      );
  }
  get_code(mobject: Mobject, file: string, replacements: Replacements) {
    let code = get_shader_code(
      file,
      mobject.data_dtype,
      mobject.get_draw_uniforms().dtype,
      this.library,
      this.texture_names,
      this.texture_kinds,
    );
    if (code === null) throw new Error("Missing WGSL shader: " + file);
    for (const [pattern, replacement] of Object.entries(replacements)) {
      // Python replacement group references use backslashes rather than $.
      code = code.replace(
        new RegExp(pattern, "g"),
        replacement.replaceAll("$", "$$$$").replace(/\\(\d+)/g, "$$$1"),
      );
    }
    return code;
  }
  pipeline(name: string, state: PipelineState) {
    const module = this.modules.get(name);
    if (!module) throw new Error("Unknown shader module: " + name);
    return this.gpu.pipeline(this.pipeline_layout, module, state);
  }
  make_resource_bind_group(
    views: readonly GPUTextureView[],
    sampler: GPUSampler,
  ) {
    const { buffer, window } = this.data_buffer;
    if (!buffer || views.length !== this.texture_names.length)
      throw new Error("Missing drawing resources");
    return this.gpu.device.createBindGroup({
      layout: this.resource_layout,
      entries: [
        { binding: DATA_BINDING, resource: { buffer, size: window } },
        { binding: SAMPLER_BINDING, resource: sampler },
        ...views.map((resource, i) => ({
          binding: FIRST_TEXTURE_BINDING + i,
          resource,
        })),
      ],
    });
  }
}
