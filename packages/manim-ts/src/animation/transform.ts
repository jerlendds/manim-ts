// Adapted from manimlib/animation/transform.py.
import {
  type AnimationOptions,
  FamilyAnimation,
  Animation,
} from "./animation.js";
import {
  matvec,
  type Matrix3,
  type Vec3,
  type PathFunction,
  OUT,
  straight_path,
  path_along_arc,
} from "../utils/math.js";
import {
  Mobject,
  Group,
  type ComplexMap,
  type BoundAnimationMethod,
  AnimationBuilder,
} from "../mobject/mobject.js";
import type { Scene } from "../scene/scene.js";

export interface TransformOptions extends AnimationOptions {
  path_arc?: number;
  path_arc_axis?: Vec3;
  path_func?: PathFunction;
}
export class Transform extends FamilyAnimation<TransformOptions> {
  private aligned?: Mobject;
  constructor(
    mobject: Mobject,
    public target_mobject: Mobject,
    options: TransformOptions = {},
  ) {
    super(mobject, options, ["path_arc", "path_arc_axis", "path_func"]);
    this.init_path_func();
  }
  replace_mobject_with_target_in_scene = false;
  get path_arc() {
    return this.options.path_arc ?? 0;
  }
  set path_arc(value: number) {
    this.options.path_arc = value;
  }
  get path_arc_axis() {
    return this.options.path_arc_axis ?? OUT;
  }
  set path_arc_axis(value: Vec3) {
    this.options.path_arc_axis = value;
  }
  get path_func() {
    return this.options.path_func;
  }
  set path_func(value: PathFunction | undefined) {
    this.options.path_func = value;
  }
  update_config(options: TransformOptions) {
    if (options.run_time !== undefined) this.set_run_time(options.run_time);
    if (options.name !== undefined) this.set_name(options.name);
    if (options.lag_ratio !== undefined) this.lag_ratio = options.lag_ratio;
    if (options.time_span !== undefined) this.time_span = options.time_span;
    Object.assign(this.options, options);
    if (options.path_arc !== undefined)
      this.path_func = path_along_arc(
        options.path_arc,
        options.path_arc_axis ?? OUT,
      );
    return this;
  }
  init_path_func() {
    this.path_func ??=
      this.path_arc === 0
        ? straight_path
        : path_along_arc(this.path_arc, this.path_arc_axis);
  }
  check_target_mobject_validity() {
    if (!(this.target_mobject instanceof Mobject))
      throw new TypeError(
        this.constructor.name + ".create_target must return a Mobject",
      );
  }
  override clean_up_from_scene(scene: Scene) {
    super.clean_up_from_scene(scene);
    if (this.replace_mobject_with_target_in_scene)
      scene.remove(this.mobject).add(this.target_mobject);
  }
  get target_copy() {
    if (!this.aligned) throw new Error("begin() required");
    return this.aligned;
  }
  override get_all_mobjects() {
    return [
      this.mobject,
      this.starting_mobject,
      this.target_mobject,
      this.target_copy,
    ];
  }
  override get_all_families_zipped() {
    return this.zip_families([
      this.mobject,
      this.starting_mobject,
      this.target_copy,
    ]);
  }
  override get_interpolation_ends(): [Mobject, Mobject] {
    return [this.starting_mobject, this.target_copy];
  }
  protected create_target() {
    return this.target_mobject;
  }
  override begin() {
    this.target_mobject = this.create_target();
    this.check_target_mobject_validity();
    const aligned = this.mobject.is_aligned_with(this.target_mobject);
    this.aligned = aligned ? this.target_mobject : this.target_mobject.copy();
    if (!aligned) this.mobject.align_data_and_family(this.aligned);
    super.begin();
  }
  protected interpolate_submobject(
    m: Mobject,
    from: Mobject,
    t: number,
    i: number,
  ) {
    const to = this.families[i]?.[2];
    if (!to) throw new RangeError("Missing endpoint");
    m.interpolate(from, to, t, this.path_func);
  }
}
export class ReplacementTransform extends Transform {
  override replace_mobject_with_target_in_scene = true;
}
export class TransformFromCopy extends ReplacementTransform {
  constructor(m: Mobject, target: Mobject, options: TransformOptions = {}) {
    super(m.copy(), target, options);
  }
}
export class MoveToTarget extends Transform {
  constructor(m: Mobject, options: TransformOptions = {}) {
    if (!m.target) throw new Error("MoveToTarget requires generate_target()");
    super(m, m.target, options);
    this.check_validity_of_input(m);
  }
  check_validity_of_input(m: Mobject) {
    if (!m.target) throw new Error("MoveToTarget requires generate_target()");
  }
}
// Python resolves the transform class lazily in _AnimationBuilder.build.
declare module "../mobject/mobject.js" {
  interface AnimationBuilder {
    build(): Animation;
  }
}
export class _MethodAnimation extends MoveToTarget {
  constructor(
    mobject: Mobject,
    readonly methods: readonly BoundAnimationMethod[],
    options: TransformOptions = {},
  ) {
    super(mobject, options);
  }
}
AnimationBuilder.prototype.build = function () {
  if (this.overridden_animation !== undefined) {
    if (!(this.overridden_animation instanceof Animation))
      throw new TypeError("Override must return an Animation");
    return this.overridden_animation;
  }
  return new _MethodAnimation(this.mobject, this.methods, this.options);
};

// A callback on the copy replaces Python's bound method and argument tuple.
// Capture the source state at begin(), not at animation construction.
export class ApplyMethod<T extends Mobject = Mobject> extends Transform {
  declare readonly mobject: T;
  constructor(
    mobject: T,
    public method: (target: T) => void,
    options: TransformOptions = {},
  ) {
    super(mobject, mobject, options);
    this.check_validity_of_input(method);
  }
  check_validity_of_input(method: (target: T) => void) {
    if (typeof method !== "function")
      throw new TypeError("Expected a method callback");
  }
  protected override create_target() {
    const target = this.mobject.copy();
    this.method(target);
    return target;
  }
}

export class ApplyPointwiseFunction extends ApplyMethod {
  constructor(
    fn: (p: Vec3) => Vec3,
    mobject: Mobject,
    options: TransformOptions = {},
  ) {
    super(mobject, (target) => target.apply_function(fn), {
      run_time: 3,
      ...options,
    });
  }
}
export class ApplyPointwiseFunctionToCenter extends Transform {
  readonly function: (p: Vec3) => Vec3;
  constructor(
    fn: (p: Vec3) => Vec3,
    mobject: Mobject,
    options: TransformOptions = {},
  ) {
    super(mobject, mobject, options);
    this.function = fn;
  }
  protected override create_target() {
    return this.mobject
      .copy()
      .move_to(this.function(this.mobject.get_center()));
  }
}
export class FadeToColor extends ApplyMethod {
  constructor(mobject: Mobject, color: string, options: TransformOptions = {}) {
    super(mobject, (target) => target.set_color(color), options);
  }
}
export class ScaleInPlace extends ApplyMethod {
  constructor(
    mobject: Mobject,
    factor: number | Vec3,
    options: TransformOptions = {},
  ) {
    super(
      mobject,
      (target) => {
        if (typeof factor === "number") target.scale(factor);
        else {
          const [x, y, z] = factor;
          target.apply_matrix(
            [
              [Math.max(1e-8, x), 0, 0],
              [0, Math.max(1e-8, y), 0],
              [0, 0, Math.max(1e-8, z)],
            ],
            target.get_center(),
          );
        }
      },
      options,
    );
  }
}
export class ShrinkToCenter extends ScaleInPlace {
  constructor(mobject: Mobject, options: TransformOptions = {}) {
    super(mobject, 0, options);
  }
}
export class Restore extends Transform {
  constructor(mobject: Mobject, options: TransformOptions = {}) {
    if (!mobject.saved_state)
      throw new Error("Trying to restore without having saved");
    super(mobject, mobject.saved_state, options);
  }
}
export class ApplyFunction<T extends Mobject = Mobject> extends Transform {
  declare readonly mobject: T;
  readonly function: (target: T) => Mobject;
  constructor(
    fn: (target: T) => Mobject,
    mobject: T,
    options: TransformOptions = {},
  ) {
    super(mobject, mobject, options);
    this.function = fn;
  }
  protected override create_target() {
    const target = this.function(this.mobject.copy());
    if (!(target instanceof Mobject))
      throw new TypeError("ApplyFunction must return a Mobject");
    return target;
  }
}
type MatrixInput = readonly (readonly number[])[];
function toMatrix3(matrix: MatrixInput): Matrix3 {
  const n = matrix.length;
  if (
    (n !== 2 && n !== 3) ||
    matrix.some((row) => row.length !== n || !row.every(Number.isFinite))
  )
    throw new RangeError("Expected a finite 2x2 or 3x3 matrix");
  const row = (i: number): Vec3 => [
    matrix[i]?.[0] ?? 0,
    matrix[i]?.[1] ?? 0,
    matrix[i]?.[2] ?? Number(i === 2),
  ];
  return [row(0), row(1), row(2)];
}
export class ApplyMatrix extends ApplyPointwiseFunction {
  constructor(
    matrix: MatrixInput,
    mobject: Mobject,
    options: TransformOptions = {},
  ) {
    const rows = toMatrix3(matrix);
    super((p) => matvec(rows, p), mobject, options);
  }
  initialize_matrix(matrix: MatrixInput) {
    return toMatrix3(matrix);
  }
}
export class ApplyComplexFunction extends ApplyMethod {
  readonly function: ComplexMap;
  constructor(
    fn: ComplexMap,
    mobject: Mobject,
    options: TransformOptions = {},
  ) {
    const w = fn({ real: 1, imag: 0 });
    const path_arc =
      typeof w === "number" ? Math.atan2(0, w) : Math.atan2(w.imag, w.real);
    super(mobject, (target) => target.apply_complex_function(fn), {
      ...options,
      path_arc,
    });
    this.function = fn;
  }
}
export class CyclicReplace extends Transform {
  constructor(objects: readonly Mobject[], options?: TransformOptions);
  constructor(...objects: Mobject[]);
  constructor(...args: [readonly Mobject[], TransformOptions?] | Mobject[]) {
    let group: Group,
      options: TransformOptions = {};
    if (isObjectList(args)) group = new Group(...args);
    else {
      group = new Group(...args[0]);
      options = args[1] ?? {};
    }
    super(group, group, { path_arc: Math.PI / 2, ...options });
  }
  protected override create_target() {
    const target = this.mobject.copy();
    const sources = this.mobject.submobjects;
    if (!sources.length)
      throw new RangeError("CyclicReplace needs at least one object");
    target.submobjects.forEach((child, i) => {
      const next = sources[(i + 1) % sources.length];
      if (!next) throw new RangeError("Missing cyclic target");
      child.move_to(next.get_center());
    });
    return target;
  }
}
function isObjectList(
  args: [readonly Mobject[], TransformOptions?] | Mobject[],
): args is Mobject[] {
  return !args.length || args[0] instanceof Mobject;
}
export class Swap extends CyclicReplace {}
