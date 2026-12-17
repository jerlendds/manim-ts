// manimlib/renderer/drawing.py. The TS mobject owns mutable geometry rather
// than a persistent ndarray, so compare detached bytes before skipping writes.
import type { Mobject } from "../mobject/mobject.js";
import type { VMobject } from "../mobject/types/vector.js";
import type { Surface } from "../mobject/types/surface.js";
import type { Material, ModuleSpec } from "./material.js";
import type { RenderPass } from "./gpu.js";
import type { Texture } from "./texture-source.js";
import { PipelineState } from "./gpu-state.js";
import { MOBJECT_GROUP, RESOURCE_GROUP } from "./shader-source.js";

function equal(a: Uint8Array | undefined, b: Uint8Array) {
  return a?.length === b.length && a.every((x, i) => x === b[i]);
}
const standard = new PipelineState();
export class Drawing {
  readonly merges: boolean = false;
  readonly records_between: number = 0;
  static draws(m: Mobject) {
    return !!m.shader_file;
  }
  static key(m: Mobject) {
    return JSON.stringify([
      m.shader_file,
      m.data_dtype,
      m.get_draw_uniforms().dtype,
      [...m.textures].map(([name, s]) => [name, s.kind()]),
      m.shader_code_replacements,
      m.shader_code_target,
      m.verts_per_record,
    ]);
  }
  static module_specs(m: Mobject): ModuleSpec[] {
    return [["main", m.shader_file, m.shader_code_replacements]];
  }
  private uniformBytes?: Uint8Array;
  private dataBytes?: Uint8Array;
  private repeats = 0;
  private textures = new Map<string, Texture>();
  private sampler?: GPUSampler;
  private ownGroup?: GPUBindGroup;
  private sharedGroup?: GPUBindGroup;
  invalidated = true;
  uniform_offset = -1;
  data_offset = -1;
  depth_test = false;
  records = 0;
  repeats_uniforms = false;
  members?: Drawing[];
  constructor(
    readonly material: Material,
    readonly mobject: Mobject,
  ) {}
  write_uniforms() {
    const buffer = this.material.uniform_buffer;
    const bytes = this.mobject.get_draw_uniforms().bytes;
    const offset = buffer.claim(bytes.length);
    const changed = !equal(this.uniformBytes, bytes);
    this.invalidated =
      this.depth_test !== this.mobject.depth_test ||
      offset !== this.uniform_offset;
    if (changed || offset !== this.uniform_offset) buffer.put(offset, bytes);
    this.depth_test = this.mobject.depth_test;
    this.uniform_offset = offset;
    this.uniformBytes = bytes;
    return changed;
  }
  write_records() {
    const run = this.members ?? [this],
      { record_size, data_buffer } = this.material;
    const records =
      run.reduce((n, d) => n + d.mobject.get_num_points(), 0) +
      this.records_between * (run.length - 1);
    const offset = data_buffer.claim(records * record_size);
    this.invalidated ||=
      offset !== this.data_offset || records !== this.records;
    let position = offset;
    for (const [i, drawing] of run.entries()) {
      const data = drawing.mobject.get_data();
      const repeats = i === run.length - 1 ? 0 : this.records_between;
      if (
        position !== drawing.data_offset ||
        repeats !== drawing.repeats ||
        !equal(drawing.dataBytes, data.bytes)
      )
        data_buffer.put(position, data.bytes, record_size, repeats);
      drawing.dataBytes = data.bytes;
      drawing.data_offset = position;
      drawing.repeats = repeats;
      position += data.bytes.length + repeats * record_size;
    }
    this.records = records;
  }
  can_follow(previous: Drawing) {
    return (
      this.merges &&
      this.material === previous.material &&
      this.repeats_uniforms &&
      this.depth_test === previous.depth_test
    );
  }
  realize_textures() {
    const { gpu, texture_names } = this.material;
    if (!texture_names.length) return;
    const sources = this.mobject.textures;
    for (const name of texture_names) {
      const source = sources.get(name);
      if (!source) throw new Error("Missing texture " + name);
      let texture = this.textures.get(name);
      if (!texture?.accepts(source)) {
        texture?.dispose();
        texture = source.realize(gpu);
        this.textures.set(name, texture);
        this.ownGroup = undefined;
        this.invalidated = true;
      }
      texture.refresh();
    }
    const sampler = gpu.sampler(this.mobject.texture_filter);
    if (sampler !== this.sampler) {
      this.sampler = sampler;
      this.ownGroup = undefined;
      this.invalidated = true;
    }
  }
  resource_bind_group() {
    const shared = this.material.data_buffer.bind_group;
    if (!shared) throw new Error("Unallocated record buffer");
    if (!this.sampler) return shared;
    if (!this.ownGroup || this.sharedGroup !== shared) {
      this.sharedGroup = shared;
      this.ownGroup = this.material.make_resource_bind_group(
        [...this.textures.values()].map((texture) => texture.view),
        this.sampler,
      );
    }
    return this.ownGroup;
  }
  draw(pass: RenderPass) {
    const group = this.material.uniform_buffer.bind_group;
    if (!group) throw new Error("Unallocated uniform buffer");
    pass.bind(MOBJECT_GROUP, group, [this.uniform_offset]);
    pass.bind(RESOURCE_GROUP, this.resource_bind_group(), [this.data_offset]);
    this.draw_passes(pass);
  }
  draw_passes(pass: RenderPass) {
    this.draw_pass(
      pass,
      "main",
      standard,
      this.material.verts_per_record * this.records,
    );
  }
  draw_pass(
    pass: RenderPass,
    module: string,
    state: PipelineState,
    vertices: number,
    indices?: GPUBuffer,
  ) {
    pass.draw(
      this.material.pipeline(module, state.resolved(this.depth_test)),
      vertices,
      indices,
    );
  }
  dispose() {
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
  }
}

export class SurfaceDrawing extends Drawing {
  declare readonly mobject: Surface;
  private order_buffer?: GPUBuffer;
  private order_count = 0;
  private ordered = false;
  override write_uniforms() {
    const changed = super.write_uniforms(),
      was = this.ordered,
      count = this.order_count;
    this.ordered =
      (this.mobject.sort_to_camera || !this.mobject.is_opaque()) &&
      this.order_triangles_by_depth();
    this.invalidated ||= was !== this.ordered || count !== this.order_count;
    return changed;
  }
  order_triangles_by_depth() {
    const [first, middles] = this.mobject.get_triangles();
    if (!first.length) return false;
    const [x, y, z] =
      this.material.gpu.frame_uniforms.vector("camera_position");
    const sorted = middles
      .map(([a, b, c], i) => ({
        index: first[i]!,
        distance: (a - x) ** 2 + (b - y) ** 2 + (c - z) ** 2,
      }))
      .sort((a, b) => b.distance - a.distance);
    const indices = new Uint32Array(3 * sorted.length);
    sorted.forEach(({ index }, i) =>
      indices.set([index, index + 1, index + 2], i * 3),
    );
    this.write_order_buffer(indices);
    return true;
  }
  write_order_buffer(indices: Uint32Array<ArrayBuffer>) {
    const { device, queue } = this.material.gpu;
    if (this.order_buffer?.size !== indices.byteLength) {
      this.order_buffer?.destroy();
      this.order_buffer = device.createBuffer({
        size: indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
    }
    queue.writeBuffer(this.order_buffer, 0, indices);
    this.order_count = indices.length;
  }
  override draw_passes(pass: RenderPass) {
    if (this.ordered)
      this.draw_pass(
        pass,
        "main",
        standard,
        this.order_count,
        this.order_buffer,
      );
    else super.draw_passes(pass);
  }
  override dispose() {
    super.dispose();
    this.order_buffer?.destroy();
  }
}
const count = new PipelineState(false, false, false, "always", [
  ["keep", "increment-wrap", "increment-wrap"],
  ["keep", "decrement-wrap", "decrement-wrap"],
]);
const border = new PipelineState(null, true, true, "equal");
const cover = new PipelineState(null, true, true, "not-equal", [
  ["keep", "zero", "zero"],
  ["keep", "zero", "zero"],
]);
export class VDrawing extends Drawing {
  declare readonly mobject: VMobject;
  override readonly merges = true;
  override readonly records_between = 1;
  private stroke_behind = false;
  private fill_group?: VMobject;
  private has_fill = false;
  static override draws(_m: Mobject) {
    return true;
  }
  static override module_specs(m: Mobject): ModuleSpec[] {
    const fill =
      m.shader_code_target === "stroke" ? {} : m.shader_code_replacements;
    const stroke =
      m.shader_code_target === "fill" ? {} : m.shader_code_replacements;
    return [
      ["fill", "fill.wgsl", fill],
      ["stroke", "stroke.wgsl", stroke],
      [
        "border",
        "stroke.wgsl",
        {
          ...stroke,
          "const IS_FILL_BORDER: bool = false;":
            "const IS_FILL_BORDER: bool = true;",
        },
      ],
    ];
  }
  override write_uniforms() {
    const changed = super.write_uniforms();
    const { stroke_behind, fill_group } = this.mobject,
      fill = this.mobject.has_fill();
    this.invalidated ||=
      stroke_behind !== this.stroke_behind ||
      fill_group !== this.fill_group ||
      fill !== this.has_fill;
    this.stroke_behind = stroke_behind;
    this.fill_group = fill_group;
    this.has_fill = fill;
    return changed;
  }
  override can_follow(prior: Drawing) {
    return (
      prior instanceof VDrawing &&
      super.can_follow(prior) &&
      this.stroke_behind === prior.stroke_behind &&
      ((!this.has_fill && !prior.has_fill) ||
        (!!this.fill_group && this.fill_group === prior.fill_group))
    );
  }
  get_num_curves() {
    return Math.floor(this.records / 2);
  }
  stroke_vertices(extra_curves = 0) {
    return 6 * 31 * (this.get_num_curves() + extra_curves);
  }
  draw_fill(pass: RenderPass) {
    if (!this.has_fill) return;
    const n = 6 * this.get_num_curves();
    this.draw_pass(pass, "fill", count, n);
    this.draw_fill_border(pass);
    this.draw_pass(pass, "fill", cover, n);
  }
  draw_fill_border(pass: RenderPass) {
    this.draw_pass(pass, "border", border, this.stroke_vertices(1));
  }
  draw_stroke(pass: RenderPass) {
    this.draw_pass(pass, "stroke", standard, this.stroke_vertices());
  }
  override draw_passes(pass: RenderPass) {
    if (this.stroke_behind) this.draw_stroke(pass);
    this.draw_fill(pass);
    if (!this.stroke_behind) this.draw_stroke(pass);
  }
}
