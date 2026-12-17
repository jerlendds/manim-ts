// manimlib/mobject/matrix.py (MIT)
import { DOWN, ORIGIN, LEFT, RIGHT, DEG, type Vec3 } from "../utils/math.js";
import { VMobject, VGroup } from "./types/vector.js";
import { DecimalNumber, type DecimalValue, type DecimalGlyphs, type DecimalOptions } from "./numbers.js";
import type { TexFactory } from "./svg/tex.js";
import { BackgroundRectangle } from "./shape-matchers.js";
export type MatrixEntry = VMobject | string | DecimalValue;
export type MatrixInput<T = MatrixEntry> = readonly (readonly T[])[];
export interface MatrixOptions {
  tex: TexFactory;
  glyphs?: DecimalGlyphs;
  element_config?: DecimalOptions;
  element_tex?: TexFactory;
  v_buff?: number;
  h_buff?: number;
  bracket_h_buff?: number;
  bracket_v_buff?: number;
  height?: number;
  element_alignment_corner?: Vec3;
  ellipses_row?: number;
  ellipses_col?: number;
}
function item<T>(values: readonly T[], i: number): T {
  const value = values[i];
  if (value === undefined)
    throw new RangeError(
      "Index " + i + " out of bounds for length " + values.length,
    );
  return value;
}
function vectorAt(group: VGroup, i: number) {
  const m = item(group.submobjects, i);
  if (!(m instanceof VMobject)) throw new TypeError("Expected vector entry");
  return m;
}
function groupAt(group: VGroup, i: number) {
  const m = vectorAt(group, i);
  if (!(m instanceof VGroup)) throw new TypeError("Expected row or column");
  return m;
}
export function matrixBracketSource(rows: number) {
  return (
    "\\left[\\begin{array}{c}" +
    "\\quad \\\\".repeat(rows) +
    "\\end{array}\\right]"
  );
}
export class Matrix extends VMobject {
  mob_matrix: VMobject[][];
  elements: VMobject[];
  columns: VGroup;
  rows: VGroup;
  brackets: VGroup;
  ellipses: VMobject[] = [];
  constructor(
    matrix: MatrixInput,
    protected readonly config: MatrixOptions,
  ) {
    super();
    const valid = new Set([
      "tex",
      "glyphs",
      "element_config",
      "element_tex",
      "v_buff",
      "h_buff",
      "bracket_h_buff",
      "bracket_v_buff",
      "height",
      "element_alignment_corner",
      "ellipses_row",
      "ellipses_col",
    ]);
    for (const key of Object.keys(config))
      if (!valid.has(key))
        throw new TypeError("Unsupported matrix option: " + key);
    const {
      v_buff = 0.5,
      h_buff = 0.5,
      bracket_h_buff = 0.2,
      bracket_v_buff = 0.25,
      height,
      element_alignment_corner = DOWN,
      ellipses_row,
      ellipses_col,
    } = config;
    this.mob_matrix = this.create_mobject_matrix(
      matrix,
      v_buff,
      h_buff,
      element_alignment_corner,
    );
    this.elements = this.mob_matrix.flat();
    this.rows = new VGroup(...this.mob_matrix.map((row) => new VGroup(...row)));
    this.columns = new VGroup(
      ...item(this.mob_matrix, 0).map(
        (_, i) => new VGroup(...this.mob_matrix.map((row) => item(row, i))),
      ),
    );
    if (height !== undefined) this.rows.set_height(height - 2 * bracket_v_buff);
    this.brackets = this.create_brackets(
      this.rows,
      bracket_v_buff,
      bracket_h_buff,
    );
    this.add(...this.elements, ...this.brackets).center();
    this.swap_entries_for_ellipses(ellipses_row, ellipses_col);
    this.draw_fills_together_if_disjoint();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    const map = new Map(
      this.submobjects.map((m, i) => [m, item(result.submobjects, i)]),
    );
    const remap = (m: VMobject) => {
      const entry = map.get(m);
      if (!(entry instanceof VMobject))
        throw new Error("Matrix member detached");
      return entry;
    };
    result.mob_matrix = this.mob_matrix.map((row) => row.map(remap));
    result.elements = this.elements.map(remap);
    result.ellipses = this.ellipses.map(remap);
    result.rows = new VGroup(
      ...result.mob_matrix.map((row) => new VGroup(...row)),
    );
    result.columns = new VGroup(
      ...item(result.mob_matrix, 0).map(
        (_, i) => new VGroup(...result.mob_matrix.map((row) => item(row, i))),
      ),
    );
    result.brackets = new VGroup(
      ...this.brackets.submobjects.map((m) => {
        if (!(m instanceof VMobject)) throw new TypeError("Invalid bracket");
        return remap(m);
      }),
    );
    return result;
  }
  create_mobject_matrix(
    matrix: MatrixInput,
    v_buff: number,
    h_buff: number,
    corner: Vec3,
  ) {
    const n = matrix[0]?.length;
    if (!n || matrix.some((row) => row.length !== n))
      throw new RangeError("Expected a nonempty rectangular matrix");
    let w = 0,
      h = 0;
    const cells = matrix.map((row) =>
      row.map((value) => {
        const cell = this.element_to_mobject(value);
        w = Math.max(w, cell.get_width());
        h = Math.max(h, cell.get_height());
        return cell;
      }),
    );
    cells.forEach((row, i) =>
      row.forEach((cell, j) =>
        cell.move_to([j * (w + h_buff), -i * (h + v_buff), 0], corner),
      ),
    );
    return cells;
  }
  protected decimal(value: DecimalValue) {
    if (!this.config.glyphs)
      throw new Error("Numeric entries require prepared decimal glyphs");
    return new DecimalNumber(
      value,
      this.config.glyphs,
      this.config.element_config,
    );
  }
  element_to_mobject(value: MatrixEntry): VMobject {
    if (value instanceof VMobject) return value;
    if (
      typeof value === "string" ||
      (typeof value === "number" && Number.isInteger(value))
    )
      return (this.config.element_tex ?? this.config.tex)(String(value));
    return this.decimal(value);
  }
  create_brackets(rows: VGroup, v_buff: number, h_buff: number) {
    const glyphs = this.config.tex(
      matrixBracketSource(rows.submobjects.length),
    );
    glyphs.set_height(rows.get_height() + v_buff);
    const parts = glyphs.submobjects;
    const mid = Math.floor(parts.length / 2);
    if (!mid) throw new RangeError("TeX array requires two bracket outlines");
    return new VGroup(
      new VGroup(...parts.slice(0, mid)).next_to(rows, LEFT, h_buff),
      new VGroup(...parts.slice(mid)).next_to(rows, RIGHT, h_buff),
    );
  }
  get_column(i: number) {
    return groupAt(this.columns, i);
  }
  get_row(i: number) {
    return groupAt(this.rows, i);
  }
  get_columns() {
    return this.columns;
  }
  get_rows() {
    return this.rows;
  }
  set_column_colors(...colors: string[]) {
    colors
      .slice(0, this.columns.submobjects.length)
      .forEach((c, i) => this.get_column(i).set_color(c));
    return this;
  }
  add_background_to_entries() {
    for (const entry of this.elements)
      entry.add_to_back(new BackgroundRectangle(entry));
    return this;
  }
  swap_entry_for_dots(entry: VMobject, dots: VMobject) {
    entry.become(dots.move_to(entry));
    const index = this.elements.indexOf(entry);
    if (index >= 0) this.elements.splice(index, 1);
    if (!this.ellipses.includes(entry)) this.ellipses.push(entry);
  }
  swap_entries_for_ellipses(
    row?: number,
    col?: number,
    height_ratio = 0.65,
    width_ratio = 0.4,
  ) {
    if (
      (row !== undefined && !Number.isInteger(row)) ||
      (col !== undefined && !Number.isInteger(col))
    )
      throw new RangeError("Expected integer ellipsis index");
    const rows = this.mob_matrix.length,
      cols = this.columns.submobjects.length;
    const h = (height_ratio * this.rows.get_height()) / rows,
      w = (width_ratio * this.columns.get_width()) / cols;
    const r = row === undefined ? undefined : this.mob_matrix.at(row);
    const c = col === undefined ? undefined : this.columns.submobjects.at(col);
    if (r)
      for (const entry of r)
        this.swap_entry_for_dots(
          entry,
          this.config.tex("\\vdots").set_height(h),
        );
    if (c && col !== undefined) {
      for (const cells of this.mob_matrix) {
        const entry = cells.at(col);
        if (entry)
          this.swap_entry_for_dots(
            entry,
            this.config.tex("\\hdots").set_width(w),
          );
      }
      r?.at(col)?.rotate(-45 * DEG);
    }
    return this;
  }
  get_mob_matrix() {
    return this.mob_matrix;
  }
  get_entries() {
    return new VGroup(...this.elements);
  }
  get_brackets() {
    return new VGroup(...this.brackets);
  }
  get_ellipses() {
    return new VGroup(...this.ellipses);
  }
}
export interface DecimalMatrixOptions extends Omit<
  MatrixOptions,
  "element_config" | "element_tex"
> {
  glyphs: DecimalGlyphs;
  num_decimal_places?: number;
  decimal_config?: DecimalOptions;
}
export class DecimalMatrix extends Matrix {
  constructor(
    readonly float_matrix: MatrixInput<DecimalValue>,
    {
      num_decimal_places = 2,
      decimal_config,
      ...options
    }: DecimalMatrixOptions,
  ) {
    super(float_matrix, {
      ...options,
      element_config: { num_decimal_places, ...decimal_config },
    });
  }
  override element_to_mobject(value: MatrixEntry) {
    if (value instanceof VMobject || typeof value === "string")
      throw new TypeError("Numeric entry required");
    return this.decimal(value);
  }
}
export class IntegerMatrix extends DecimalMatrix {
  constructor(
    matrix: MatrixInput<DecimalValue>,
    options: DecimalMatrixOptions,
  ) {
    super(matrix, { num_decimal_places: 0, ...options });
  }
}
export class TexMatrix extends Matrix {
  constructor(
    matrix: MatrixInput<string>,
    options: Omit<MatrixOptions, "element_config" | "glyphs">,
  ) {
    super(matrix, options);
  }
}
export class MobjectMatrix extends Matrix {
  constructor(
    group: VGroup,
    {
      n_rows,
      n_cols,
      ...options
    }: MatrixOptions & { n_rows?: number; n_cols?: number },
  ) {
    const n = group.submobjects.length;
    const rows =
      n_rows ?? Math.floor(n_cols === undefined ? Math.sqrt(n) : n / n_cols);
    const cols = n_cols ?? Math.floor(n / rows);
    if (
      !Number.isSafeInteger(rows) ||
      !Number.isSafeInteger(cols) ||
      rows < 1 ||
      cols < 1 ||
      rows * cols > n
    )
      throw new RangeError("Insufficient entries for matrix dimensions");
    super(
      Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => vectorAt(group, r * cols + c)),
      ),
      { height: 4, element_alignment_corner: ORIGIN, ...options },
    );
  }
}
