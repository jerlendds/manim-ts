export const Keys = Object.freeze({
  BACKSPACE: 8,
  TAB: 9,
  ENTER: 13,
  ESCAPE: 27,
  SPACE: 32,
  DELETE: 127,
  LEFT: 0xe000,
  RIGHT: 0xe001,
  UP: 0xe002,
  DOWN: 0xe003,
  SHIFT: 0xe004,
  CTRL: 0xe005,
  ALT: 0xe006,
  CMD: 0xe007,
});
export const Mods = Object.freeze({
  SHIFT: 1,
  CTRL: 2,
  ALT: 4,
  CMD: 8,
  CTRL_OR_CMD: 10,
  ANY: 11,
});
const names = new Map(
  Object.entries({
    Backspace: Keys.BACKSPACE,
    Tab: Keys.TAB,
    Enter: Keys.ENTER,
    Escape: Keys.ESCAPE,
    Delete: Keys.DELETE,
    ArrowLeft: Keys.LEFT,
    ArrowRight: Keys.RIGHT,
    ArrowUp: Keys.UP,
    ArrowDown: Keys.DOWN,
    Shift: Keys.SHIFT,
    Control: Keys.CTRL,
    Alt: Keys.ALT,
    Meta: Keys.CMD,
  }),
);
export function to_key(name: string) {
  return (
    names.get(name) ??
    (Array.from(name).length === 1
      ? name.toLowerCase().codePointAt(0)
      : undefined)
  );
}
const modifiers = new Map(
  Object.entries({
    Shift: Mods.SHIFT,
    Control: Mods.CTRL,
    Alt: Mods.ALT,
    Meta: Mods.CMD,
  }),
);
export function to_mods(names: readonly string[]) {
  return names.reduce((sum, n) => sum + (modifiers.get(n) ?? 0), 0);
}
