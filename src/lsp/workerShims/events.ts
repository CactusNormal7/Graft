/** The part of Node's EventEmitter the server's settings store uses. */
type Listener = (...args: unknown[]) => void;

export class EventEmitter {
  static EventEmitter = EventEmitter;
  private listenersByName = new Map<string, Listener[]>();

  on(name: string, listener: Listener): this {
    this.listenersByName.set(name, [...(this.listenersByName.get(name) ?? []), listener]);
    return this;
  }

  emit(name: string, ...args: unknown[]): boolean {
    const listeners = this.listenersByName.get(name) ?? [];
    for (const listener of listeners) listener(...args);
    return listeners.length > 0;
  }
}

export default EventEmitter;
