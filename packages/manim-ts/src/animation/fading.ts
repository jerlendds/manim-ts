// Paired and vector-only fades from manimlib/animation/fading.py (3Blue1Brown, MIT).
import { there_and_back, type Vec3, ORIGIN, mul, sub } from "../utils/math.js";
import { DotCloud } from "../mobject/types/dot-cloud.js";
import { Group, Mobject } from "../mobject/mobject.js";
import { FamilyAnimation, type AnimationOptions } from "./animation.js";
import { Transform, type TransformOptions } from "./transform.js";
import { type Scene } from "../scene/scene.js";
import { VMobject } from "../mobject/types/vector.js";

interface FadeOptions extends TransformOptions {
  shift?: Vec3;
  scale?: number;
}
export abstract class Fade extends Transform {
  protected readonly shift: Vec3;
  protected readonly scale: number;
  constructor(
    m: Mobject,
    { shift = ORIGIN, scale = 1, ...options }: FadeOptions = {},
  ) {
    super(m, m, options);
    this.shift = shift;
    this.scale = scale;
  }
}
export class FadeIn extends Fade {
  protected override create_target() {
    return this.mobject.copy();
  }
  protected override create_starting_mobject() {
    if (this.scale === 0) throw new RangeError("FadeIn scale cannot be zero");
    return this.mobject
      .copy()
      .set_opacity(0)
      .scale(1 / this.scale)
      .shift(mul(this.shift, -1));
  }
}
export class FadeOut extends Fade {
  constructor(m: Mobject, options: FadeOptions = {}) {
    super(m, { remover: true, final_alpha_value: 0, ...options });
  }
  protected override create_target() {
    return this.mobject
      .copy()
      .set_opacity(0)
      .shift(this.shift)
      .scale(this.scale);
  }
}
export class FadeInFromPoint extends FadeIn {
  constructor(m: Mobject, p: Vec3, options: TransformOptions = {}) {
    super(m, { ...options, shift: sub(m.get_center(), p), scale: Infinity });
  }
}
export class FadeOutToPoint extends FadeOut {
  constructor(m: Mobject, p: Vec3, options: TransformOptions = {}) {
    super(m, { ...options, shift: sub(p, m.get_center()), scale: 0 });
  }
}

export interface FadeTransformOptions extends TransformOptions {
  stretch?: boolean;
  dim_to_match?: number;
}

function pair(group: Mobject): [Mobject, Mobject] {
  const [first, second] = group.submobjects;
  if (!first || !second)
    throw new RangeError("Expected a pair of fade endpoints");
  return [first, second];
}

/** Fade two distinct records into each other without aligning their point counts.
 * Each half interpolates only against a ghost of itself. */
export class FadeTransform extends Transform {
  readonly stretch: boolean;
  readonly dim_to_match: number;
  constructor(
    source: Mobject,
    readonly to_add_on_completion: Mobject,
    { stretch = true, dim_to_match = 1, ...options }: FadeTransformOptions = {},
  ) {
    const group = new Group(source.save_state(), to_add_on_completion.copy());
    super(group, group, options);
    this.stretch = stretch;
    this.dim_to_match = dim_to_match;
  }

  get ending_mobject() {
    return this.target_mobject;
  }
  override get_all_mobjects() {
    return [this.mobject, this.starting_mobject, this.ending_mobject];
  }
  protected override create_target() {
    return this.mobject.copy();
  }
  override begin() {
    // The pin runs Animation.begin (including the initial interpolate(0))
    // *before* replacing the two ghost endpoints. Keep the live pair untouched.
    super.begin();
    try {
      if (!this.start) throw new Error("Missing fade start");
      const [left, right] = pair(this.start);
      const [outgoing, incoming] = pair(this.target_mobject);
      this.ghost_to(right, left);
      this.ghost_to(outgoing, incoming);
      this.prepare_interpolation();
    } catch (error) {
      this.cancel();
      throw error;
    }
  }
  ghost_to(source: Mobject, target: Mobject) {
    source.replace(target, this.dim_to_match, this.stretch);
    source.set_shading(...target.get_shading());
    if (target.is_fixed_in_frame()) source.fix_in_frame();
    else source.unfix_from_frame();
    // Uniforms transfer recursively; per-record stroke color and geometry stay
    // with the original shape and only become transparent.
    for (const part of source.get_family()) {
      if (part instanceof VMobject && target instanceof VMobject) {
        part.match_fill_uniforms(target);
        part.fill_border_width = target.fill_border_width;
        part.anti_alias_width = target.anti_alias_width;
        part.joint_roundness = target.joint_roundness;
        part.flat_stroke = target.flat_stroke;
        part.stroke_width_in_scene_units = target.stroke_width_in_scene_units;
      }
      if (part instanceof DotCloud && target instanceof DotCloud) {
        part.anti_alias_width = target.anti_alias_width;
        part.glow_factor = target.glow_factor;
      }
    }
    source.set_opacity(0);
  }
  override clean_up_from_scene(scene: Scene) {
    scene.remove(this.mobject);
    const [source] = pair(this.mobject);
    // Python become aligns the saved family, including any invisible children
    // added by FadeTransformPieces, before copying its data.
    if (source.saved_state) source.align_family(source.saved_state);
    source.restore();
    if (!this.options.remover) scene.add(this.to_add_on_completion);
  }
}

export class FadeTransformPieces extends FadeTransform {
  override begin() {
    const [source, target] = pair(this.mobject);
    source.align_family(target);
    super.begin();
  }
  override ghost_to(source: Mobject, target: Mobject) {
    const targets = target.get_family();
    source.get_family().forEach((part, i) => {
      const endpoint = targets[i];
      if (endpoint) super.ghost_to(part, endpoint);
    });
  }
}

export class VFadeIn extends FamilyAnimation {
  constructor(m: VMobject, options: AnimationOptions = {}) {
    super(m, { suspend_mobject_updating: false, ...options });
  }
  protected interpolate_submobject(m: Mobject, start: Mobject, alpha: number) {
    if (!(m instanceof VMobject && start instanceof VMobject))
      throw new TypeError("Vector fade requires a VMobject family");
    m.set_stroke(undefined, undefined, alpha * start.get_stroke_opacity());
    m.set_fill(undefined, alpha * start.get_fill_opacity());
  }
}
export class VFadeOut extends VFadeIn {
  constructor(m: VMobject, options: AnimationOptions = {}) {
    super(m, { remover: true, final_alpha_value: 0, ...options });
  }
  protected override interpolate_submobject(
    m: Mobject,
    start: Mobject,
    alpha: number,
  ) {
    super.interpolate_submobject(m, start, 1 - alpha);
  }
}
export class VFadeInThenOut extends VFadeIn {
  constructor(m: VMobject, options: AnimationOptions = {}) {
    super(m, {
      remover: true,
      final_alpha_value: 0.5,
      rate_func: there_and_back,
      ...options,
    });
  }
}
