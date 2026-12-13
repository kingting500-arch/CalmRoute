export function normalizeUsage(usage: unknown) {
  const fields = usage as Record<string, unknown> | null;
  const tokens = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    inputTokens: tokens(fields?.input_tokens) ?? tokens(fields?.prompt_tokens),
    outputTokens: tokens(fields?.output_tokens) ?? tokens(fields?.completion_tokens),
  };
}

/** Frame bytes independently of Responses semantics. A CR and LF can arrive in separate reads. */
export async function* sseEvents(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', event = '';
  let data: string[] = [];
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      pending += decoder.decode(value, { stream: !done });
      // Flush an unterminated last line, but never manufacture a completion event.
      const lines = (done ? pending + '\n\n' : pending).split('\n');
      pending = lines.pop()!;
      for (const raw of lines) {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (!line) {
          if (data.length) yield { event, data: data.join('\n') };
          data = [];
          event = '';
        } else if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        else if (line === 'data') data.push('');
      }
      if (done) return;
    }
  } catch {
    signal?.throwIfAborted();
    throw new Error('CPA_STREAM_TRUNCATED');
  } finally {
    // A terminal event may be followed by keepalives indefinitely.
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

interface ResponseEvent {
  type?: string;
  delta?: string;
  usage?: unknown;
  response?: {
    status?: string;
    usage?: unknown;
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };
}

export async function parseResponsesSse(stream: ReadableStream<Uint8Array> | null, options: { signal?: AbortSignal; maxTextLength?: number } = {}) {
  if (!stream) throw new Error('CPA_STREAM_TRUNCATED');
  let text = '';
  const usage = normalizeUsage(null);
  const append = (part: unknown) => {
    if (typeof part !== 'string') throw new Error('CPA_STREAM_INVALID');
    text += part;
    if (options.maxTextLength !== undefined && text.length > options.maxTextLength) throw new Error('MODEL_SCHEMA_INVALID');
  };
  for await (const { event, data } of sseEvents(stream, options.signal)) {
    if (event === 'response.failed' || event === 'response.incomplete' || event === 'error') throw new Error('CPA_RESPONSE_FAILED');
    if (data.trim() === '[DONE]') return { text, usage };
    if (!data.trim()) continue;
    let payload: ResponseEvent;
    try { payload = JSON.parse(data); } catch { throw new Error('CPA_STREAM_INVALID'); }
    if (!payload || typeof payload !== 'object') throw new Error('CPA_STREAM_INVALID');
    const type = payload.type || event;
    const response = payload.response;
    if (type === 'response.failed' || type === 'response.incomplete' || type === 'error'
      || response?.status === 'failed' || response?.status === 'incomplete') throw new Error('CPA_RESPONSE_FAILED');
    const counts = response?.usage ?? payload.usage;
    if (counts) {
      const normalized = normalizeUsage(counts);
      usage.inputTokens = normalized.inputTokens ?? usage.inputTokens;
      usage.outputTokens = normalized.outputTokens ?? usage.outputTokens;
    }
    if (type === 'response.output_text.delta') {
      append(payload.delta);
    } else if (type === 'response.completed') {
      if (response?.status && response.status !== 'completed') throw new Error('CPA_RESPONSE_FAILED');
      // Some relays deliver only the final snapshot. Never append it to accumulated deltas.
      if (!text) {
        if (response?.output_text !== undefined) append(response.output_text);
        else for (const item of response?.output ?? []) {
          for (const part of item.content ?? []) if (part.type === 'output_text') append(part.text);
        }
      }
      return { text, usage };
    }
  }
  throw new Error('CPA_STREAM_TRUNCATED');
}
