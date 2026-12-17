// manimlib/mobject/frame.py
import { BLACK, GREY_E, FRAME_HEIGHT } from "../constants.js";
import { Rectangle } from "./geometry.js";
import type { VectorStyle } from "./types/vector.js";
export interface ScreenOptions extends VectorStyle {
  aspect_ratio?: number;
  height?: number;
}
export class ScreenRectangle extends Rectangle {
  constructor({
    aspect_ratio = 16 / 9,
    height = 4,
    ...style
  }: ScreenOptions = {}) {
    super({ ...style, width: aspect_ratio * height, height });
  }
}
export class FullScreenRectangle extends ScreenRectangle {
  constructor(options: ScreenOptions = {}) {
    super({
      height: FRAME_HEIGHT,
      fill_color: GREY_E,
      fill_opacity: 1,
      stroke_width: 0,
      ...options,
    });
  }
}
export class FullScreenFadeRectangle extends FullScreenRectangle {
  constructor(
    options: Pick<
      VectorStyle,
      "stroke_width" | "fill_color" | "fill_opacity"
    > = {},
  ) {
    // At this pin the fade subclass does not pass through arbitrary kwargs.
    for (const key of Object.keys(options))
      if (!["stroke_width", "fill_color", "fill_opacity"].includes(key))
        throw new TypeError("Unsupported fade rectangle option: " + key);
    super({
      stroke_width: 0,
      fill_color: BLACK,
      fill_opacity: 0.7,
      ...options,
    });
  }
}
