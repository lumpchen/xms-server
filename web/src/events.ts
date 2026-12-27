// Server-sent events client: the browser edition's replacement for Tauri's `listen`.
// One shared EventSource is opened lazily; handlers subscribe by event name.

export type UnlistenFn = () => void;

type Handler = (payload: any) => void;

let source: EventSource | null = null;
const listeners = new Map<string, Set<Handler>>();

function ensureSource(): EventSource {
  if (!source) {
    source = new EventSource("/api/events");
  }
  return source;
}

/** Subscribe to a server event (`scan-started`, `scan-progress`, `ask-token`, ...). */
export function onEvent<T = any>(event: string, handler: (payload: T) => void): UnlistenFn {
  const es = ensureSource();
  let set = listeners.get(event);
  if (!set) {
    set = new Set<Handler>();
    listeners.set(event, set);
    es.addEventListener(event, (e) => {
      let payload: unknown = null;
      try {
        payload = JSON.parse((e as MessageEvent).data);
      } catch {
        payload = null;
      }
      listeners.get(event)?.forEach((h) => h(payload));
    });
  }
  set.add(handler as Handler);
  return () => {
    set?.delete(handler as Handler);
  };
}
