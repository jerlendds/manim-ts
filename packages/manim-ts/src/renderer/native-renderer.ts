// Direct record-based path for WebGPU hosts. Unlike the portable frame path,
// geometry expansion and arbitrary shader replacements run in WGSL.
import type { Camera } from "../camera/camera.js";
import type { Mobject } from "../mobject/mobject.js";
import type { Gpu, RenderPass } from "./gpu.js";
import { Bundling, type SharedBuffer } from "./gpu-state.js";
import { Drawing } from "./drawing.js";
import { Material } from "./material.js";
import type { ShaderLibrary } from "./shader-source.js";

export class NativeRenderer {
  readonly bundling: Bundling;
  private materials = new Map<typeof Drawing, Map<string, Material>>();
  private drawn: Drawing[] = [];
  private leaders: Drawing[] = [];
  private lengths: number[] = [];
  private samples: number;
  constructor(
    readonly gpu: Gpu,
    bundle = true,
    public may_merge = true,
    private readonly library?: ShaderLibrary,
  ) {
    this.bundling = new Bundling(bundle);
    this.samples = gpu.samples;
  }
  capture(
    camera: Camera,
    roots: Iterable<Mobject>,
    attachments: GPURenderPassDescriptor,
  ) {
    camera.resize_target();
    camera.refresh_uniforms();
    this.gpu.frame_uniforms.match(camera.frame_uniforms);
    this.gpu.samples = camera.samples || 1;
    this.draw(roots, attachments);
  }
  draw(mobjects: Iterable<Mobject>, attachments: GPURenderPassDescriptor) {
    const { gpu, bundling } = this;
    const prior = this.drawn;
    const drawings = this.resolve(mobjects);
    if (
      drawings.length !== prior.length ||
      drawings.some((d, i) => d !== prior[i])
    )
      bundling.invalidate();

    const rebinds = gpu.rebinds;
    gpu.begin_writes();
    for (const d of drawings) {
      d.write_uniforms();
      d.realize_textures();
      if (d.invalidated) bundling.invalidate();
    }
    const lengths = this.group(drawings);
    if (
      lengths.length !== this.lengths.length ||
      lengths.some((n, i) => n !== this.lengths[i])
    )
      bundling.invalidate();
    this.lengths = lengths;
    for (const leader of this.leaders) {
      leader.write_records();
      if (leader.invalidated) bundling.invalidate();
    }
    gpu.end_writes();
    if (
      gpu.rebinds !== rebinds ||
      gpu.samples !== this.samples ||
      !bundling.allowed
    )
      bundling.invalidate();
    this.samples = gpu.samples;
    const bundle = bundling.take(() =>
      gpu.bundle((pass) => this.make_draws(pass)),
    );
    gpu.render_pass(attachments, (pass) =>
      bundle ? pass.replay(bundle) : this.make_draws(pass),
    );
  }
  make_draws(pass: RenderPass) {
    for (const d of this.leaders) d.draw(pass);
  }
  compare_uniforms(drawings: readonly Drawing[]) {
    const matching = new Map<SharedBuffer, boolean[]>();
    for (const d of drawings) {
      const buffer = d.material.uniform_buffer;
      let claims = matching.get(buffer);
      if (!claims) {
        claims = buffer.matching_claims();
        matching.set(buffer, claims);
      }
      d.repeats_uniforms = claims[d.uniform_offset / buffer.window] ?? false;
    }
  }
  group(drawings: readonly Drawing[]) {
    this.leaders = [];
    if (this.may_merge) this.compare_uniforms(drawings);
    let prior: Drawing | undefined, leader: Drawing | undefined;
    for (const d of drawings) {
      d.members = undefined;
      if (this.may_merge && leader && prior && d.can_follow(prior)) {
        (leader.members ??= [leader]).push(d);
      } else {
        this.leaders.push(d);
        leader = d;
      }
      prior = d;
    }
    return this.leaders.map((d) => d.members?.length ?? 1);
  }
  resolve(mobjects: Iterable<Mobject>) {
    // A root and one of its children can both appear. Keep one set of
    // offsets per occurrence, not one per object identity.
    const held = new Map<Mobject, Drawing[]>();
    for (const d of this.drawn) {
      let list = held.get(d.mobject);
      if (!list) held.set(d.mobject, (list = []));
      list.push(d);
    }
    const result: Drawing[] = [];
    for (const root of mobjects)
      for (const m of root.get_family()) {
        const kind = m.drawing_class;
        if (!m.has_points() || !kind.draws(m)) continue;
        const material = this.material_for(m, kind);
        const existing = held.get(m)?.shift();
        if (existing && existing.material === material) result.push(existing);
        else {
          existing?.dispose();
          result.push(new kind(material, m));
        }
      }
    for (const list of held.values()) for (const d of list) d.dispose();
    this.drawn = result;
    return result.sort((a, b) => a.mobject.z_index - b.mobject.z_index);
  }
  material_for(m: Mobject, kind = m.drawing_class) {
    let cache = this.materials.get(kind);
    if (!cache) this.materials.set(kind, (cache = new Map()));
    const key = kind.key(m);
    let material = cache.get(key);
    if (!material) {
      material = new Material(this.gpu, m, kind.module_specs(m), this.library);
      cache.set(key, material);
    }
    return material;
  }
  dispose() {
    for (const d of this.drawn) d.dispose();
    this.drawn = [];
    this.leaders = [];
    this.materials.clear();
    this.bundling.invalidate();
  }
}
