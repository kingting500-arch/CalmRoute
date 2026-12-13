export async function fetchJsonWithTimeout<T>(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  parentSignal?.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('provider_timeout')), timeoutMs);
  try {
    // fetch resolves on headers. Keep the same deadline through the response body.
    const payload = fetch(input, { ...init, signal }).then(response => {
      if (!response.ok) throw new Error('provider_http_error');
      return response.json() as Promise<T>;
    });
    return await Promise.race([payload, aborted]);
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}
