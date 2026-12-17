import { defaults } from "./defaults.js";
import { mul, UP, DOWN, LEFT, RIGHT, ORIGIN } from "./utils/math.js";
const cfg = defaults();
export const BLUE_E = cfg.colors.blue_e;
export const BLUE_D = cfg.colors.blue_d;
export const BLUE_C = cfg.colors.blue_c;
export const BLUE_B = cfg.colors.blue_b;
export const BLUE_A = cfg.colors.blue_a;
export const TEAL_E = cfg.colors.teal_e;
export const TEAL_D = cfg.colors.teal_d;
export const TEAL_C = cfg.colors.teal_c;
export const TEAL_B = cfg.colors.teal_b;
export const TEAL_A = cfg.colors.teal_a;
export const GREEN_E = cfg.colors.green_e;
export const GREEN_D = cfg.colors.green_d;
export const GREEN_C = cfg.colors.green_c;
export const GREEN_B = cfg.colors.green_b;
export const GREEN_A = cfg.colors.green_a;
export const YELLOW_E = cfg.colors.yellow_e;
export const YELLOW_D = cfg.colors.yellow_d;
export const YELLOW_C = cfg.colors.yellow_c;
export const YELLOW_B = cfg.colors.yellow_b;
export const YELLOW_A = cfg.colors.yellow_a;
export const GOLD_E = cfg.colors.gold_e;
export const GOLD_D = cfg.colors.gold_d;
export const GOLD_C = cfg.colors.gold_c;
export const GOLD_B = cfg.colors.gold_b;
export const GOLD_A = cfg.colors.gold_a;
export const RED_E = cfg.colors.red_e;
export const RED_D = cfg.colors.red_d;
export const RED_C = cfg.colors.red_c;
export const RED_B = cfg.colors.red_b;
export const RED_A = cfg.colors.red_a;
export const MAROON_E = cfg.colors.maroon_e;
export const MAROON_D = cfg.colors.maroon_d;
export const MAROON_C = cfg.colors.maroon_c;
export const MAROON_B = cfg.colors.maroon_b;
export const MAROON_A = cfg.colors.maroon_a;
export const PURPLE_E = cfg.colors.purple_e;
export const PURPLE_D = cfg.colors.purple_d;
export const PURPLE_C = cfg.colors.purple_c;
export const PURPLE_B = cfg.colors.purple_b;
export const PURPLE_A = cfg.colors.purple_a;
export const GREY_E = cfg.colors.grey_e;
export const GREY_D = cfg.colors.grey_d;
export const GREY_C = cfg.colors.grey_c;
export const GREY_B = cfg.colors.grey_b;
export const GREY_A = cfg.colors.grey_a;
export const WHITE = cfg.colors.white;
export const BLACK = cfg.colors.black;
export const GREY_BROWN = cfg.colors.grey_brown;
export const DARK_BROWN = cfg.colors.dark_brown;
export const LIGHT_BROWN = cfg.colors.light_brown;
export const PINK = cfg.colors.pink;
export const LIGHT_PINK = cfg.colors.light_pink;
export const GREEN_SCREEN = cfg.colors.green_screen;
export const ORANGE = cfg.colors.orange;
export const PURE_RED = cfg.colors.pure_red;
export const PURE_GREEN = cfg.colors.pure_green;
export const PURE_BLUE = cfg.colors.pure_blue;
export const SMALL_BUFF = cfg.sizes.small_buff;
export const MED_SMALL_BUFF = cfg.sizes.med_small_buff;
export const MED_LARGE_BUFF = cfg.sizes.med_large_buff;
export const LARGE_BUFF = cfg.sizes.large_buff;
export const DEFAULT_MOBJECT_TO_EDGE_BUFF =
  cfg.sizes.default_mobject_to_edge_buff;
export const DEFAULT_MOBJECT_TO_MOBJECT_BUFF =
  cfg.sizes.default_mobject_to_mobject_buff;
export const DEFAULT_MOBJECT_COLOR = cfg.mobject.default_mobject_color;
export const DEFAULT_LIGHT_COLOR = cfg.mobject.default_light_color;
export const DEFAULT_STROKE_WIDTH = cfg.vmobject.default_stroke_width;
export const DEFAULT_VMOBJECT_STROKE_COLOR = cfg.vmobject.default_stroke_color;
export const DEFAULT_VMOBJECT_FILL_COLOR = cfg.vmobject.default_fill_color;
export const BLUE = BLUE_C;
export const TEAL = TEAL_C;
export const GREEN = GREEN_C;
export const YELLOW = YELLOW_C;
export const GOLD = GOLD_C;
export const RED = RED_C;
export const MAROON = MAROON_C;
export const PURPLE = PURPLE_C;
export const GREY = GREY_C;
export const MANIM_COLORS = Object.freeze(Object.values(cfg.colors)),
  COLORMAP_3B1B = Object.freeze([BLUE_E, GREEN, YELLOW, RED]);
export const NULL_POINTS = Object.freeze([ORIGIN]);
export function dimensions(width: number, height: number, frameHeight: number) {
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0) ||
    !(frameHeight > 0 && Number.isFinite(frameHeight))
  )
    throw new RangeError("Invalid frame dimensions");
  const ASPECT_RATIO = width / height,
    FRAME_HEIGHT = frameHeight,
    FRAME_WIDTH = frameHeight * ASPECT_RATIO,
    FRAME_X_RADIUS = FRAME_WIDTH / 2,
    FRAME_Y_RADIUS = FRAME_HEIGHT / 2;
  return {
    DEFAULT_RESOLUTION: Object.freeze([width, height]),
    DEFAULT_PIXEL_WIDTH: width,
    DEFAULT_PIXEL_HEIGHT: height,
    ASPECT_RATIO,
    FRAME_HEIGHT,
    FRAME_WIDTH,
    FRAME_X_RADIUS,
    FRAME_Y_RADIUS,
    FRAME_SHAPE: Object.freeze([FRAME_WIDTH, FRAME_HEIGHT]),
    TOP: Object.freeze(mul(UP, FRAME_Y_RADIUS)),
    BOTTOM: Object.freeze(mul(DOWN, FRAME_Y_RADIUS)),
    LEFT_SIDE: Object.freeze(mul(LEFT, FRAME_X_RADIUS)),
    RIGHT_SIDE: Object.freeze(mul(RIGHT, FRAME_X_RADIUS)),
  };
}
export const {
  DEFAULT_RESOLUTION,
  DEFAULT_PIXEL_WIDTH,
  DEFAULT_PIXEL_HEIGHT,
  ASPECT_RATIO,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  FRAME_X_RADIUS,
  FRAME_Y_RADIUS,
  FRAME_SHAPE,
  TOP,
  BOTTOM,
  LEFT_SIDE,
  RIGHT_SIDE,
} = dimensions(1920, 1080, cfg.sizes.frame_height);
