import { EventType, type EventPayload } from "./event-type.js";
import { type ListenerRecord, EventListener } from "./event-listener.js";
import { type Vec3, ORIGIN } from "../utils/math.js";
import type { Mobject } from "../mobject/mobject.js";

function matches<K extends EventType>(
  record: ListenerRecord,
  type: K,
): record is EventListener<K> {
  return record instanceof EventListener && record.event_type === type;
}
export class EventDispatcher {
  private readonly lists = new Map<EventType, ListenerRecord[]>();
  private mouse_point: Vec3 = ORIGIN;
  private mouse_drag_point: Vec3 = ORIGIN;
  private draggable: ListenerRecord[] = [];
  readonly pressed_keys = new Set<number>();
  private list(type: EventType) {
    let list = this.lists.get(type);
    if (!list) {
      list = [];
      this.lists.set(type, list);
    }
    return list;
  }
  add_listner<K extends EventType>(listener: EventListener<K>) {
    this.list(listener.event_type).push(listener);
    return this;
  }
  remove_listner<K extends EventType>(listener: EventListener<K>) {
    const list = this.list(listener.event_type);
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (item && listener.equals(item)) list.splice(i, 1);
    }
    return this;
  }
  // Explicit lifecycle extension: remove even captured or locally cleared handlers.
  detach(mob: Mobject) {
    for (const list of [...this.lists.values(), this.draggable]) {
      for (let i = list.length - 1; i >= 0; i--)
        if (list[i]?.mobject === mob) list.splice(i, 1);
    }
  }
  dispatch<K extends EventType>(type: K, data: EventPayload[NoInfer<K>]) {
    if ("symbol" in data) {
      if (type === EventType.KeyPressEvent) this.pressed_keys.add(data.symbol);
      else this.pressed_keys.delete(data.symbol);
    } else if (type === EventType.MouseMotionEvent)
      this.mouse_point = data.point;
    else if (type === EventType.MouseDragEvent)
      this.mouse_drag_point = data.point;
    else if (type === EventType.MousePressEvent) {
      this.draggable = this.list(EventType.MouseDragEvent).filter((l) =>
        l.mobject.is_point_touching(this.mouse_point),
      );
    } else if (type === EventType.MouseReleaseEvent) this.draggable = [];
    const drag = type === EventType.MouseDragEvent;
    let result: boolean | void = undefined;
    for (const l of drag ? this.draggable : this.list(type)) {
      if (!matches(l, type)) continue;
      if (
        !drag &&
        "point" in data &&
        !l.mobject.is_point_touching(this.mouse_point)
      )
        continue;
      result = l.callback(l.mobject, data);
      if (result === false) return false;
    }
    return result;
  }
  get_listners_count() {
    let n = 0;
    for (const list of this.lists.values()) n += list.length;
    return n;
  }
  get_mouse_point() {
    return this.mouse_point;
  }
  get_mouse_drag_point() {
    return this.mouse_drag_point;
  }
  is_key_pressed(symbol: number) {
    return this.pressed_keys.has(symbol);
  }
}
export const EVENT_DISPATCHER = new EventDispatcher();
