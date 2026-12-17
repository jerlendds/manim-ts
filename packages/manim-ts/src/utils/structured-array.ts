// manimlib/utils/structured_array.py. Layout offsets/stride are in bytes;
// field lengths and typed-array indices are measured in float32 components.
import { resize_array } from "./iterables.js";
import type { UniformLayout, UniformMember } from "../renderer/shader-source.js";

export type FieldBlend = (
  left: Float32Array,
  right: Float32Array,
  alpha: number,
) => ArrayLike<number>;
type FieldValue = number | ArrayLike<number>;
const MAX_BYTES = 256 * 1024 * 1024;

export function record_dtype(...members: UniformMember[]): UniformLayout {
  let offset = 0;
  const fields = members.map(([name, size, count = 1]) => {
    const field = Object.freeze({ name, size, count, offset });
    offset += 4 * size * count;
    return field;
  });
  const layout = Object.freeze({
    itemsize: offset,
    fields: Object.freeze(fields),
  });
  validate(layout);
  return layout;
}

const checked = new WeakSet<UniformLayout>();
function validate(layout: UniformLayout) {
  if (checked.has(layout)) return;
  if (
    !Number.isSafeInteger(layout.itemsize) ||
    layout.itemsize < 0 ||
    layout.itemsize % 4 ||
    layout.itemsize > MAX_BYTES
  )
    throw new RangeError("Invalid record stride");
  const names = new Set<string>();
  let end = 0;
  for (const { name, offset, size, count } of layout.fields) {
    if (!name || names.has(name))
      throw new TypeError("Duplicate or empty record field");
    names.add(name);
    if (
      !Number.isSafeInteger(offset) ||
      offset % 4 ||
      offset < end ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      !Number.isSafeInteger(count) ||
      count < 1
    )
      throw new RangeError("Invalid record field " + name);
    end = offset + size * count * 4;
    if (end > layout.itemsize)
      throw new RangeError("Field exceeds record: " + name);
  }
  if (
    Object.isFrozen(layout) &&
    Object.isFrozen(layout.fields) &&
    layout.fields.every(Object.isFrozen)
  )
    checked.add(layout);
}
function sameLayout(a: UniformLayout, b: UniformLayout) {
  return (
    a === b ||
    (a.itemsize === b.itemsize &&
      a.fields.length === b.fields.length &&
      a.fields.every((f, i) => {
        const g = b.fields[i];
        return (
          g &&
          g.name === f.name &&
          g.offset === f.offset &&
          g.size === f.size &&
          g.count === f.count
        );
      }))
  );
}
function component(a: ArrayLike<number>, i: number) {
  const x = a[i];
  if (x === undefined) throw new RangeError("Missing record component");
  return x;
}

export class StructuredArray {
  private storage: Float32Array;
  private rowCount: number;
  readonly defaults: Float32Array;
  private byteView: Uint8Array;
  version = 1;
  skip_interpolation = false;
  blend_in_one_pass = false;
  readonly dtype: UniformLayout;
  constructor(dtype: UniformLayout, length = 0) {
    validate(dtype);
    this.dtype = checked.has(dtype)
      ? dtype
      : Object.freeze({
          itemsize: dtype.itemsize,
          fields: Object.freeze(
            dtype.fields.map((f) => Object.freeze({ ...f })),
          ),
        });
    this.rowCount = length;
    this.storage = new Float32Array(this.size(length));
    this.byteView = new Uint8Array(this.storage.buffer);
    this.defaults = new Float32Array(this.stride).fill(1);
  }
  private size(length: number) {
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 16777216 ||
      length * this.dtype.itemsize > MAX_BYTES
    )
      throw new RangeError("Record allocation exceeds budget");
    return length * this.stride;
  }
  get stride() {
    return this.dtype.itemsize / 4;
  }
  get length() {
    return this.rowCount;
  }
  get array() {
    return this.storage;
  }
  get floats() {
    return this.storage;
  }
  get bytes() {
    return this.byteView;
  }
  get rows_or_defaults() {
    return this.length ? this.array : this.defaults;
  }
  set_array(
    array: Float32Array,
    length = this.stride ? array.length / this.stride : 0,
  ) {
    if (this.size(length) !== array.length)
      throw new RangeError("Partial record");
    this.storage = array;
    this.rowCount = length;
    this.byteView = new Uint8Array(
      array.buffer,
      array.byteOffset,
      array.byteLength,
    );
  }
  note_change() {
    this.version++;
  }
  being_written<T>(write: (rows: Float32Array) => T): T {
    try {
      return write(this.rows_or_defaults);
    } finally {
      this.note_change();
    }
  }
  keys() {
    return this.dtype.fields
      .map((f) => f.name)
      .filter((name) => !name.startsWith("_"));
  }
  [Symbol.iterator]() {
    return this.keys()[Symbol.iterator]();
  }
  has(name: string) {
    return (
      !name.startsWith("_") && this.dtype.fields.some((f) => f.name === name)
    );
  }
  private field(name: string) {
    const field = this.dtype.fields.find((f) => f.name === name);
    if (!field) throw new RangeError("Unknown record field: " + name);
    return field;
  }
  read(index: number, name: string, offset = 0) {
    return component(this.row(index, name), offset);
  }
  /** Single-row view; writes must be reported through note_change(). */
  row(index: number, name?: string) {
    if (index < 0) index += this.length;
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.length)
      throw new RangeError("Invalid record index");
    const start = index * this.stride;
    if (name === undefined)
      return this.array.subarray(start, start + this.stride);
    const f = this.field(name),
      at = start + f.offset / 4;
    return this.array.subarray(at, at + f.size * f.count);
  }
  /** A packed field copy, even when this would happen to be contiguous. */
  column(name: string) {
    const f = this.field(name),
      width = f.size * f.count;
    const result = new Float32Array(width * this.length);
    for (let i = 0; i < this.length; i++) {
      const start = i * this.stride + f.offset / 4;
      result.set(this.array.subarray(start, start + width), i * width);
    }
    return result;
  }
  get(name: string): number | Float32Array {
    return this.column(name);
  }
  set(name: string, value: FieldValue) {
    const f = this.field(name),
      width = f.size * f.count;
    if (
      typeof value !== "number" &&
      value.length !== width &&
      value.length !== width * this.length
    )
      throw new RangeError("Invalid shape for " + name);
    if (value instanceof Float32Array && value.buffer === this.array.buffer)
      value = value.slice();
    for (let i = 0; i < this.length; i++) {
      const base = i * this.stride + f.offset / 4;
      if (typeof value === "number") this.array.fill(value, base, base + width);
      else
        for (let j = 0; j < width; j++)
          this.array[base + j] = component(
            value,
            (value.length === width ? 0 : i * width) + j,
          );
    }
    this.note_change();
    return this;
  }
  update(values: Readonly<Record<string, FieldValue>>) {
    for (const [key, value] of Object.entries(values))
      if (this.has(key)) this.set(key, value);
    return this;
  }
  resize(
    length: number,
    resize_func?: (
      rows: Float32Array,
      length: number,
      stride: number,
    ) => Float32Array,
  ) {
    this.size(length);
    if (!length && this.length) this.defaults.set(this.row(0));
    // Growing from empty must never expose defaults through a same-size
    // identity return from the resizing callback.
    const src = !this.length && length ? this.defaults.slice() : this.array;
    if (this.stride === 0) this.set_array(src, length);
    else
      this.set_array(
        (resize_func ?? resize_array)(src, length, this.stride),
        length,
      );
    this.note_change();
  }
  has_layout(dtype: UniformLayout) {
    return sameLayout(this.dtype, dtype);
  }
  match(other: StructuredArray) {
    if (this.has_layout(other.dtype) && this.length === other.length) {
      this.array.set(other.array);
      this.note_change();
    } else
      for (const key of this)
        if (other.has(key)) this.set(key, other.column(key));
    return this;
  }
  prepare_interpolation(a: StructuredArray, b: StructuredArray) {
    this.skip_interpolation =
      a.array.length === b.array.length &&
      a.array.every((x, i) => x === b.array[i]);
    this.blend_in_one_pass =
      this.has_layout(a.dtype) &&
      this.has_layout(b.dtype) &&
      this.length === a.length &&
      this.length === b.length;
  }
  turn_off_interpolation_skip() {
    this.skip_interpolation = false;
    this.blend_in_one_pass = false;
  }
  interpolate(
    a: StructuredArray,
    b: StructuredArray,
    alpha: number,
    alternatives: Readonly<Record<string, FieldBlend>> = {},
  ) {
    if (this.skip_interpolation) return;
    const x = Math.fround(1 - alpha),
      y = Math.fround(alpha);
    const blend = (p: number, q: number) =>
      Math.fround(Math.fround(x * p) + Math.fround(y * q));
    if (this.blend_in_one_pass) {
      if (
        this.length !== a.length ||
        this.length !== b.length ||
        !this.has_layout(a.dtype) ||
        !this.has_layout(b.dtype)
      )
        throw new Error("Prepared interpolation layout changed");
      for (let i = 0; i < this.array.length; i++)
        this.array[i] = blend(component(a.array, i), component(b.array, i));
    }
    for (const key of this) {
      const fn = Object.hasOwn(alternatives, key)
        ? alternatives[key]
        : undefined;
      if ((!fn && this.blend_in_one_pass) || !a.has(key) || !b.has(key))
        continue;
      const p = a.column(key),
        q = b.column(key);
      if (fn) {
        this.set(key, fn(p, q, alpha));
        continue;
      }
      const f = this.field(key),
        width = f.size * f.count;
      if (
        ![p, q].every(
          (v) => v.length === width || v.length === this.length * width,
        )
      )
        throw new RangeError("Incompatible field shapes: " + key);
      const result = new Float32Array(this.length * width);
      for (let i = 0; i < result.length; i++)
        result[i] = blend(
          component(p, i % p.length),
          component(q, i % q.length),
        );
      this.set(key, result);
    }
    this.note_change();
  }
  copy() {
    const result = new StructuredArray(this.dtype);
    this.copy_into(result);
    return result;
  }
  protected copy_into(result: StructuredArray) {
    result.set_array(this.array.slice(), this.length);
    result.defaults.set(this.defaults);
    result.skip_interpolation = this.skip_interpolation;
    result.blend_in_one_pass = this.blend_in_one_pass;
    result.version = this.version + 1;
  }
}
