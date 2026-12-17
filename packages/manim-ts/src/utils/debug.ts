// manimlib/utils/debug.py. Preserve shared descendants in traversal order;
// the same object gets the same diagnostic ID on every visit.
import { BLACK } from "../constants.js";
import type { Mobject } from "../mobject/mobject.js";
import { Integer, type DecimalGlyphs } from "../mobject/numbers.js";
import { VGroup } from "../mobject/types/vector.js";

const ids = new WeakMap<Mobject, number>();
let nextId = 1;

export function print_family(
  mobject: Mobject,
  n_tabs = 0,
  log: (line: string) => void = (line) => console.debug(line),
): void {
  let id = ids.get(mobject);
  if (id === undefined) {
    id = nextId++;
    ids.set(mobject, id);
  }
  log("\t".repeat(Math.max(0, n_tabs)) + mobject.constructor.name + " " + id);
  for (const child of mobject.submobjects) print_family(child, n_tabs + 1, log);
}

export function index_labels(
  mobject: Mobject,
  glyphs: DecimalGlyphs,
  label_height = 0.15,
): VGroup {
  const labels = new VGroup();
  let index = 0;
  for (const child of mobject) {
    const label = new Integer(index++, glyphs);
    label.set_height(label_height).move_to(child).set_backstroke(BLACK, 5);
    labels.add(label);
  }
  return labels;
}
