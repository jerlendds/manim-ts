// ManimGL transform_matching_parts.py. Shape equality, not color, decides fallback pairs.
import { Mobject } from "../mobject/mobject.js";
import { VGroup, VMobject } from "../mobject/types/vector.js";
import { AnimationGroup } from "./composition.js";
import { Transform, type TransformOptions } from "./transform.js";
import { type Animation } from "./animation.js";
import { type Scene } from "../scene/scene.js";
import { FadeInFromPoint, FadeOutToPoint } from "./fading.js";
import { StringMobject } from "../mobject/svg/string.js";

type Pair = readonly [Mobject, Mobject];
type MatchType = new (
  a: Mobject,
  b: Mobject,
  options: TransformOptions,
) => Animation;
export interface MatchingOptions extends TransformOptions {
  matched_pairs?: Iterable<Pair>;
  match_animation?: MatchType;
  mismatch_animation?: MatchType;
}
export interface StringMatchingOptions extends MatchingOptions {
  matched_keys?: Iterable<string>;
  key_map?: Readonly<Record<string, string>>;
}

function* shapes(
  a: readonly Mobject[],
  b: readonly Mobject[],
): Generator<Pair> {
  // Product uses snapshots: accepting a pair removes entries from both working lists.
  const left = a.slice(),
    right = b.slice();
  for (const x of left)
    for (const y of right) if (x.has_same_shape_as(y)) yield [x, y];
}

export class TransformMatchingParts extends AnimationGroup {
  readonly anims: Animation[] = [];
  readonly source_pieces: Mobject[];
  readonly target_pieces: Mobject[];
  readonly match_animation: MatchType;
  readonly mismatch_animation: MatchType;
  readonly anim_config: TransformOptions;
  constructor(
    readonly source: Mobject,
    readonly target: Mobject,
    {
      matched_pairs = [],
      match_animation = Transform,
      mismatch_animation = Transform,
      run_time = 2,
      lag_ratio = 0,
      ...config
    }: MatchingOptions = {},
  ) {
    super(AnimationGroup.defer_group, { run_time, lag_ratio });
    this.match_animation = match_animation;
    this.mismatch_animation = mismatch_animation;
    this.anim_config = config;
    this.source_pieces = source.family_members_with_points();
    this.target_pieces = target.family_members_with_points();
    const { source_pieces: left, target_pieces: right, anims } = this;
    for (const [a, b] of matched_pairs) this.add_transform(a, b);
    for (const [a, b] of this.find_pairs_with_matching_shapes(left, right))
      this.add_transform(a, b);
    const accounted = new Set(anims.flatMap((a) => a.mobject.get_family()));
    for (const piece of left)
      if (!accounted.has(piece)) {
        anims.push(new FadeOutToPoint(piece, target.get_center(), config));
        for (const member of piece.get_family()) accounted.add(member);
      }
    for (const piece of right)
      if (!accounted.has(piece)) {
        anims.push(new FadeInFromPoint(piece, source.get_center(), config));
        for (const member of piece.get_family()) accounted.add(member);
      }
    this.initialize_group(anims, { run_time, lag_ratio });
  }
  add_transform(a: Mobject, b: Mobject) {
    const {
      source_pieces: left,
      target_pieces: right,
      anims,
      match_animation,
      mismatch_animation,
      anim_config: config,
    } = this;
    const xs = a.family_members_with_points(),
      ys = b.family_members_with_points();
    if (
      !xs.length ||
      !ys.length ||
      !xs.every((x) => left.includes(x)) ||
      !ys.every((y) => right.includes(y))
    )
      return;
    const Type = a.has_same_shape_as(b) ? match_animation : mismatch_animation;
    anims.push(new Type(a, b, config));
    for (const [pieces, used] of [
      [left, xs],
      [right, ys],
    ] as const)
      for (const piece of used) {
        const index = pieces.indexOf(piece);
        if (index < 0)
          throw new RangeError("Repeated matched piece outside source family");
        pieces.splice(index, 1);
      }
  }
  find_pairs_with_matching_shapes(
    a: readonly Mobject[],
    b: readonly Mobject[],
  ) {
    return Array.from(shapes(a, b));
  }
  override clean_up_from_scene(scene: Scene) {
    super.clean_up_from_scene(scene);
    scene.remove(this.mobject);
    scene.add(this.target);
  }
}
export class TransformMatchingShapes extends TransformMatchingParts {}

// Longest contiguous common block, with Python SequenceMatcher's ordering and
// autojunk policy. Popular symbols may extend a block but cannot seed it.
function longest(a: readonly string[], b: readonly string[]) {
  const positions = new Map<string, number[]>();
  b.forEach((s, j) => {
    const row = positions.get(s) ?? [];
    row.push(j);
    positions.set(s, row);
  });
  let x = 0,
    y = 0,
    size = 0,
    previous = new Map<number, number>();
  for (const [i, s] of a.entries()) {
    const row = positions.get(s);
    const next = new Map<number, number>();
    if (row && (b.length < 200 || row.length <= 1 + Math.floor(b.length / 100)))
      for (const j of row) {
        const n = (previous.get(j - 1) ?? 0) + 1;
        next.set(j, n);
        if (n > size) {
          x = i - n + 1;
          y = j - n + 1;
          size = n;
        }
      }
    previous = next;
  }
  while (x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
    x--;
    y--;
    size++;
  }
  while (
    x + size < a.length &&
    y + size < b.length &&
    a[x + size] === b[y + size]
  )
    size++;
  return { x, y, size };
}
function symbols(obj: StringMobject) {
  const values = obj.get_symbol_substrings();
  const offsets = [0];
  let length = 0;
  for (const s of values) {
    length += obj.substr_to_path_count(s);
    offsets.push(length);
  }
  function offset(i: number) {
    const n = offsets[i];
    if (n === undefined) throw new RangeError("Missing symbol offset");
    return n;
  }
  function slice(start: number, n: number) {
    const glyphs = obj.submobjects.slice(start, start + n);
    if (!glyphs.every((g) => g instanceof VMobject))
      throw new TypeError("Non-vector symbol");
    return new VGroup(...glyphs);
  }
  return { values, offset, slice };
}
function blocks(
  source: StringMobject,
  target: StringMobject,
  keys: Iterable<string>,
  map: Readonly<Record<string, string>>,
) {
  const a = symbols(source),
    b = symbols(target);
  const result: [VMobject, VMobject][] = [];
  const pair = (left: string, right: string) => {
    const x = source.select_parts(left),
      y = target.select_parts(right);
    result.push([x, y]);
    // The upstream masks by glyph index, not by accumulated symbol count.
    const xs = new Set(x.family_members_with_points()),
      ys = new Set(y.family_members_with_points());
    source.submobjects.forEach((g, i) => {
      if (i < a.values.length && xs.has(g)) a.values[i] = "Null1";
    });
    target.submobjects.forEach((g, i) => {
      if (i < b.values.length && ys.has(g)) b.values[i] = "Null2";
    });
  };
  for (const [x, y] of Object.entries(map)) pair(x, y);
  for (const key of keys) pair(key, key);
  while (true) {
    const { x, y, size } = longest(a.values, b.values);
    if (!size) return result;
    const n = a.offset(x + size) - a.offset(x);
    result.push([a.slice(a.offset(x), n), b.slice(b.offset(y), n)]);
    a.values.fill("Null1", x, x + size);
    b.values.fill("Null2", y, y + size);
  }
}
export class TransformMatchingStrings extends TransformMatchingParts {
  constructor(
    source: StringMobject,
    target: StringMobject,
    {
      matched_keys = [],
      key_map = {},
      matched_pairs = [],
      ...options
    }: StringMatchingOptions = {},
  ) {
    super(source, target, {
      ...options,
      matched_pairs: [
        ...matched_pairs,
        ...blocks(source, target, matched_keys, key_map),
      ],
    });
  }
  matching_blocks(
    source: StringMobject,
    target: StringMobject,
    matched_keys: Iterable<string> = [],
    key_map: Readonly<Record<string, string>> = {},
  ) {
    return blocks(source, target, matched_keys, key_map);
  }
}
export class TransformMatchingTex extends TransformMatchingStrings {}
