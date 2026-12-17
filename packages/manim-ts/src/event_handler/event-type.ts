import type { Vec3 } from "../utils/math.js";

export enum EventType {
  MouseMotionEvent = "mouse_motion_event",
  MousePressEvent = "mouse_press_event",
  MouseReleaseEvent = "mouse_release_event",
  MouseDragEvent = "mouse_drag_event",
  MouseScrollEvent = "mouse_scroll_event",
  KeyPressEvent = "key_press_event",
  KeyReleaseEvent = "key_release_event",
}
type Press = { point: Vec3; button: number; mods: number };
type Key = { symbol: number; modifiers: number };
export interface EventPayload {
  [EventType.MouseMotionEvent]: { point: Vec3; d_point: Vec3 };
  [EventType.MousePressEvent]: Press;
  [EventType.MouseReleaseEvent]: Press;
  [EventType.MouseDragEvent]: {
    point: Vec3;
    d_point: Vec3;
    buttons: number;
    modifiers: number;
  };
  [EventType.MouseScrollEvent]: { point: Vec3; offset: Vec3 };
  [EventType.KeyPressEvent]: Key;
  [EventType.KeyReleaseEvent]: Key;
}
