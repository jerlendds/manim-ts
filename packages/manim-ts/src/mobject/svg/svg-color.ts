import { nearestEven as nearest } from "../../utils/rounding.js";
// svgelements 1.9.6 Color.parse_color_lookup (MIT, LICENSE.svgelements.txt).
// First match wins, including the nonstandard first aliceblue. Source SHA256
// 4edfb37ec0ee00cc884c6d7f1fa8084393d3819c2136fa1c78fb0a0fb71f9576
const keywords = new Map(
  Object.entries({
    aliceblue: "faf8ff",
    antiquewhite: "faebd7",
    aqua: "00ffff",
    aquamarine: "7fffd4",
    azure: "f0ffff",
    beige: "f5f5dc",
    bisque: "ffe4c4",
    black: "000000",
    blanchedalmond: "ffebcd",
    blue: "0000ff",
    blueviolet: "8a2be2",
    brown: "a52a2a",
    burlywood: "deb887",
    cadetblue: "5f9ea0",
    chartreuse: "7fff00",
    chocolate: "d2691e",
    coral: "ff7f50",
    cornflowerblue: "6495ed",
    cornsilk: "fff8dc",
    crimson: "dc143c",
    cyan: "00ffff",
    darkblue: "00008b",
    darkcyan: "008b8b",
    darkgoldenrod: "b8860b",
    darkgray: "a9a9a9",
    darkgreen: "006400",
    darkgrey: "a9a9a9",
    darkkhaki: "bdb76b",
    darkmagenta: "8b008b",
    darkolivegreen: "556b2f",
    darkorange: "ff8c00",
    darkorchid: "9932cc",
    darkred: "8b0000",
    darksalmon: "e9967a",
    darkseagreen: "8fbc8f",
    darkslateblue: "483d8b",
    darkslategray: "2f4f4f",
    darkslategrey: "2f4f4f",
    darkturquoise: "00ced1",
    darkviolet: "9400d3",
    deeppink: "ff1493",
    deepskyblue: "00bfff",
    dimgray: "696969",
    dimgrey: "696969",
    dodgerblue: "1e90ff",
    firebrick: "b22222",
    floralwhite: "fffaf0",
    forestgreen: "228b22",
    fuchsia: "ff00ff",
    gainsboro: "dcdcdc",
    ghostwhite: "f8f8ff",
    gold: "ffd700",
    goldenrod: "daa520",
    gray: "808080",
    grey: "808080",
    green: "008000",
    greenyellow: "adff2f",
    honeydew: "f0fff0",
    hotpink: "ff69b4",
    indianred: "cd5c5c",
    indigo: "4b0082",
    ivory: "fffff0",
    khaki: "f0e68c",
    lavender: "e6e6fa",
    lavenderblush: "fff0f5",
    lawngreen: "7cfc00",
    lemonchiffon: "fffacd",
    lightblue: "add8e6",
    lightcoral: "f08080",
    lightcyan: "e0ffff",
    lightgoldenrodyellow: "fafad2",
    lightgray: "d3d3d3",
    lightgreen: "90ee90",
    lightgrey: "d3d3d3",
    lightpink: "ffb6c1",
    lightsalmon: "ffa07a",
    lightseagreen: "20b2aa",
    lightskyblue: "87cefa",
    lightslategray: "778899",
    lightslategrey: "778899",
    lightsteelblue: "b0c4de",
    lightyellow: "ffffe0",
    lime: "00ff00",
    limegreen: "32cd32",
    linen: "faf0e6",
    magenta: "ff00ff",
    maroon: "800000",
    mediumaquamarine: "66cdaa",
    mediumblue: "0000cd",
    mediumorchid: "ba55d3",
    mediumpurple: "9370db",
    mediumseagreen: "3cb371",
    mediumslateblue: "7b68ee",
    mediumspringgreen: "00fa9a",
    mediumturquoise: "48d1cc",
    mediumvioletred: "c71585",
    midnightblue: "191970",
    mintcream: "f5fffa",
    mistyrose: "ffe4e1",
    moccasin: "ffe4b5",
    navajowhite: "ffdead",
    navy: "000080",
    oldlace: "fdf5e6",
    olive: "808000",
    olivedrab: "6b8e23",
    orange: "ffa500",
    orangered: "ff4500",
    orchid: "da70d6",
    palegoldenrod: "eee8aa",
    palegreen: "98fb98",
    paleturquoise: "afeeee",
    palevioletred: "db7093",
    papayawhip: "ffefd5",
    peachpuff: "ffdab9",
    peru: "cd853f",
    pink: "ffc0cb",
    plum: "dda0dd",
    powderblue: "b0e0e6",
    purple: "800080",
    red: "ff0000",
    rosybrown: "bc8f8f",
    royalblue: "4169e1",
    saddlebrown: "8b4513",
    salmon: "fa8072",
    sandybrown: "f4a460",
    seagreen: "2e8b57",
    seashell: "fff5ee",
    sienna: "a0522d",
    silver: "c0c0c0",
    skyblue: "87ceeb",
    slateblue: "6a5acd",
    slategray: "708090",
    slategrey: "708090",
    snow: "fffafa",
    springgreen: "00ff7f",
    steelblue: "4682b4",
    tan: "d2b48c",
    teal: "008080",
    thistle: "d8bfd8",
    tomato: "ff6347",
    turquoise: "40e0d0",
    violet: "ee82ee",
    wheat: "f5deb3",
    white: "ffffff",
    whitesmoke: "f5f5f5",
    yellow: "ffff00",
    yellowgreen: "9acd32",
  }),
);

const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export function scalar(input: string, units = false): number {
  const text = input.trim();
  if (units) {
    const suffix = /(px|pt|pc|cm|mm|in)$/i.exec(text)?.[1];
    if (suffix) {
      const n = scalar(text.slice(0, -suffix.length));
      switch (suffix.toLowerCase()) {
        case "px":
          return n;
        case "pt":
          return (n * 4) / 3;
        case "pc":
          return n * 16;
        case "cm":
          return n * 96 * 0.393701;
        case "mm":
          return n * 96 * 0.0393701;
        case "in":
          return n * 96;
      }
    }
  }
  const n = Number(text);
  if (!numeric.test(text) || !Number.isFinite(Math.fround(n)))
    throw new RangeError(
      "Invalid or unsupported SVG number: " + input.slice(0, 48),
    );
  return n;
}
const clamp = (v: number) => Math.min(1, Math.max(0, v));
function hsl(h: number, s: number, l: number) {
  const high = l < 0.5 ? l * (1 + s) : l + s - l * s,
    low = 2 * l - high;
  return [h + 1 / 3, h, h - 1 / 3].map((t) => {
    if (t < 0) t++;
    if (t > 1) t--;
    if (6 * t < 1) return 255 * (low + (high - low) * 6 * t);
    if (2 * t < 1) return 255 * high;
    if (3 * t < 2) return 255 * (low + (high - low) * (2 / 3 - t) * 6);
    return 255 * low;
  });
}
function percentage(v: string) {
  if (!v.endsWith("%")) throw new TypeError("Expected an SVG percentage");
  return scalar(v.slice(0, -1));
}
function channels(fn: string, a: string, b: string, c: string) {
  if (fn.startsWith("hsl"))
    return hsl(
      scalar(a) / 360,
      clamp(percentage(b) / 100),
      clamp(percentage(c) / 100),
    );
  if (a.endsWith("%"))
    return [a, b, c].map((v) => nearest(percentage(v) * (255 / 100)));
  return [a, b, c].map((v) => {
    const n = scalar(v);
    if (!Number.isInteger(n))
      throw new RangeError("Expected integer RGB components");
    return n;
  });
}
/** Separate paint opacity overrides (rather than multiplies) color alpha. */
export function svgColor(input: string, opacity?: string) {
  const value = input.trim().toLowerCase();
  if (value === "none") return undefined;
  let hex = keywords.get(value.replaceAll(" ", "")),
    alpha = 1;
  if (value === "transparent") {
    hex = "000000";
    alpha = 0;
  }
  if (!hex) {
    const digits = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(
      value,
    )?.[1];
    if (digits) {
      const expanded =
        digits.length <= 4 ? Array.from(digits, (c) => c + c).join("") : digits;
      hex = expanded.slice(0, 6);
      if (expanded.length === 8) alpha = parseInt(expanded.slice(6), 16) / 255;
    } else {
      const match = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(value);
      const args = match?.[2]?.split(",").map((v) => v.trim()) ?? [];
      const [a, b, c, d] = args;
      if (!match?.[1] || !a || !b || !c || args.length > 4)
        throw new TypeError("Unsupported SVG paint: " + value.slice(0, 48));
      hex = channels(match[1], a, b, c)
        .map((v) =>
          Math.trunc(Math.min(255, Math.max(0, v)))
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
      if (d !== undefined) alpha = scalar(d);
    }
  }
  if (opacity !== undefined) alpha = scalar(opacity);
  return { color: "#" + hex, opacity: nearest(clamp(alpha) * 255) / 255 };
}
