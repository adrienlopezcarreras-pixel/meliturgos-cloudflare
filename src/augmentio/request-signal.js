// The capability payload is data. Keep client cancellation out of its
// serializable fields, model inputs, cache keys, audit and replay records.
// The in-process bus forwards the same context object to Augmentio.
const signals = new WeakMap();

export function comparisonContext(context, signal) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return context;
  const local = { ...context };
  signals.set(local,signal);
  return local;
}

export function comparisonSignalFor(context) {
  return signals.get(context);
}
