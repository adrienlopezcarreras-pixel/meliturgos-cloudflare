// A Council invocation owns its result, not a provider that ignores cancellation.
// A local deadline aborts the adapter and releases the caller even when the
// transport cannot interrupt already-running remote computation.
export async function boundedCouncilCall(invoke, { signal, timeoutMs, timeoutCode = 'REVIEW_TIMEOUT' } = {}) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  let timer;
  let onAbort;
  try {
    controller.signal.throwIfAborted();
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    timer = setTimeout(() => controller.abort(Object.assign(new Error(timeoutCode), { code: timeoutCode })), Math.max(0, timeoutMs));
    const result = await Promise.race([cancelled, Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return invoke(controller.signal);
    })]);
    controller.signal.throwIfAborted();
    signal?.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}
