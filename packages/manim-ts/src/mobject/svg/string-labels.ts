import type { Span } from "./string.js";

export interface LabelCommand<T> {
  span: Span;
  flag: -1 | 0 | 1;
  attributes?: T;
}

// StringMobject.parse: process the two boundaries of each item separately.
// The ordering at a shared boundary decides both protection and label IDs.
export function parseLabels<T>(
  configured: readonly (readonly [Span, T])[],
  isolated: readonly Span[],
  protectedSpans: readonly Span[],
  commands: readonly LabelCommand<T>[],
  empty: T,
  budget: number,
) {
  if (configured.length + isolated.length + protectedSpans.length > budget)
    throw new RangeError("String selector budget exceeded");
  const events: {
    category: number;
    index: number;
    flag: number;
    position: number;
    other: number;
    span: Span;
    attributes: T;
    command?: LabelCommand<T>;
  }[] = [];
  const add = (
    category: number,
    index: number,
    span: Span,
    attributes: T,
    command?: LabelCommand<T>,
  ) => {
    const [a, b] = span;
    const item = { category, index, span, attributes, command };
    events.push(
      { ...item, flag: 1, position: a, other: b },
      { ...item, flag: -1, position: b, other: a },
    );
  };
  configured.forEach(([span, attrs], i) => add(0, i, span, attrs));
  isolated.forEach((span, i) => add(1, i, span, empty));
  protectedSpans.forEach((span, i) => add(2, i, span, empty));
  commands.forEach((cmd, i) => add(3, i, cmd.span, empty, cmd));
  const rank = (e: (typeof events)[number]) =>
    e.flag * (e.position === e.other ? -1 : 2);
  events.sort(
    (a, b) =>
      a.position - b.position ||
      rank(a) - rank(b) ||
      b.other - a.other ||
      a.flag * a.category - b.flag * b.category ||
      a.flag * a.index - b.flag * b.index,
  );
  const labels: [Span, T][] = [];
  const brackets: LabelCommand<T>[] = [];
  const stack: {
    category: number;
    index: number;
    depth: number;
    parent?: LabelCommand<T>;
  }[] = [];
  let depth = 0;
  for (const { category, index, flag, span, attributes, command } of events) {
    if (category >= 2) {
      depth += flag;
      if (flag === 1 || !command) continue;
      if (command.flag === 1) brackets.push(command);
      else if (command.flag === -1) {
        const open = brackets.pop();
        if (!open) throw new SyntaxError("Unmatched closing command");
        if (open.attributes !== undefined)
          labels.push([[open.span[1], span[0]], open.attributes]);
      }
    } else if (flag === 1)
      stack.push({ category, index, depth, parent: brackets.at(-1) });
    else {
      const start = stack.pop();
      if (start?.category !== category || start.index !== index)
        console.warn("Partly overlapping substring", span);
      else if (!depth && !start.depth) {
        if (start.parent !== brackets.at(-1))
          console.warn("Substring crosses a command boundary", span);
        else labels.push([span, attributes]);
      }
    }
    if (labels.length > budget)
      throw new RangeError("String label budget exceeded");
  }
  if (brackets.length) throw new SyntaxError("Unclosed command");
  return labels;
}

// Labels are numbered on close, so larger IDs open first at a shared start.
export function labelledBody(
  chars: readonly string[],
  spans: readonly Span[],
  open: (id: number) => string,
  close: string | ((id: number) => string),
  escape: (char: string) => string,
) {
  const starts = new Map<number, number[]>(),
    ends = new Map<number, number[]>();
  const finish = (id: number) =>
    typeof close === "string" ? close : close(id);
  spans.forEach(([a, b], id) => {
    if (!id) return;
    if (
      !Number.isSafeInteger(a) ||
      !Number.isSafeInteger(b) ||
      a < 0 ||
      a > b ||
      b > chars.length
    )
      throw new RangeError("Invalid label span");
    const labels = starts.get(a) ?? [];
    labels.push(id);
    starts.set(a, labels);
    if (a !== b) {
      const ids = ends.get(b) ?? [];
      ids.push(id);
      ends.set(b, ids);
    }
  });
  const pieces: string[] = [];
  for (let i = 0; i <= chars.length; i++) {
    const ending = ends.get(i);
    if (ending) for (const id of ending) pieces.push(finish(id));
    const ids = starts.get(i);
    if (ids) {
      for (const id of ids)
        if (spans[id]?.[1] === i) pieces.push(open(id), finish(id));
      for (const id of ids.reverse())
        if (spans[id]?.[1] !== i) pieces.push(open(id));
    }
    const c = chars[i];
    if (c !== undefined) pieces.push(escape(c));
  }
  return pieces.join("");
}
