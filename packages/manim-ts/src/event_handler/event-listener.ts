import { EventType, type EventPayload } from "./event-type.js";
import type { Mobject } from "../mobject/mobject.js";

export type EventCallback<K extends EventType> = (
  mob: Mobject,
  data: EventPayload[K],
) => boolean | void;
export interface ListenerRecord {
  readonly mobject: Mobject;
  readonly event_type: EventType;
  readonly callback: EventCallback<never>;
}
export class EventListener<K extends EventType> implements ListenerRecord {
  constructor(
    readonly mobject: Mobject,
    readonly event_type: K,
    readonly callback: EventCallback<K>,
  ) {}
  equals(other: ListenerRecord) {
    return (
      this.mobject === other.mobject &&
      this.event_type === other.event_type &&
      this.callback === other.callback
    );
  }
}
