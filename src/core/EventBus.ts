import type { GameEventMap } from '../types/game';

type Handler<T> = (payload: T) => void;

export class EventBus {
  private readonly listeners = new Map<keyof GameEventMap, Set<Handler<unknown>>>();

  on<K extends keyof GameEventMap>(
    event: K,
    handler: (payload: GameEventMap[K]) => void
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const wrapped = handler as Handler<unknown>;
    set.add(wrapped);
    return () => {
      const current = this.listeners.get(event);
      if (!current) return;
      current.delete(wrapped);
      if (current.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  emit<K extends keyof GameEventMap>(
    event: K,
    ...args: GameEventMap[K] extends void ? [payload?: GameEventMap[K]] : [payload: GameEventMap[K]]
  ): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    const payload = args[0] as GameEventMap[K];
    for (const handler of Array.from(set)) {
      (handler as Handler<GameEventMap[K]>)(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
