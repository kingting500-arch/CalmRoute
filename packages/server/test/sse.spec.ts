import { describe, expect, it, vi } from 'vitest';
import { normalizeUsage, parseResponsesSse } from '../src/planning/sse';

const bytes = (content: string) => new TextEncoder().encode(content);

describe('Responses stream framing', () => {
  it.each(['\r\n', '\n'])('preserves UTF-8 and multi-line data across every byte boundary with %j', async newline => {
    const body = [
      ': keepalive', '', 'event: response.output_text.delta', 'id: 1', 'data: {', 'data: "delta":"杭州"', 'data: }', '',
      'data: {"type":"response.output_text.delta","delta":"西湖🌧️"}', '',
      'event: response.completed', 'data: {"response":{"status":"completed","usage":{"input_tokens":15,"output_tokens":0}}}', '', '',
    ].join(newline);
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes(body)) controller.enqueue(Uint8Array.of(byte));
      },
      cancel,
    });
    await expect(parseResponsesSse(stream)).resolves.toEqual({
      text: '杭州西湖🌧️', usage: { inputTokens: 15, outputTokens: 0 },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('accepts a terminal [DONE] and usage in the alternate token vocabulary', async () => {
    const stream = new Response('data: {"type":"response.output_text.delta","delta":"好","usage":{"prompt_tokens":5,"completion_tokens":3}}\n\ndata: [DONE]').body;
    await expect(parseResponsesSse(stream)).resolves.toEqual({ text: '好', usage: { inputTokens: 5, outputTokens: 3 } });
    expect(normalizeUsage({ input_tokens: -1, completion_tokens: '3' })).toEqual({ inputTokens: null, outputTokens: null });
  });

  it('reads a completion-only snapshot without duplicating a prior delta', async () => {
    const snapshot = 'data: {"type":"response.completed","response":{"output":[{"content":[{"type":"output_text","text":"杭州"}]}]}}\n\n';
    for (const prefix of ['', 'event: response.output_text.delta\ndata: {"delta":"杭州"}\n\n']) {
      await expect(parseResponsesSse(new Response(prefix + snapshot).body)).resolves.toMatchObject({ text: '杭州' });
    }
  });

  it.each([
    'event: response.failed\ndata: {"error":{"message":"private"}}',
    'data: {"type":"response.failed"}',
    'data: {"type":"response.incomplete"}',
    'event: response.completed\ndata: {"response":{"status":"failed"}}',
  ])('rejects failure before a trailing [DONE] (%s)', async frame => {
    await expect(parseResponsesSse(new Response(frame + '\n\ndata: [DONE]\n\n').body)).rejects.toThrow('CPA_RESPONSE_FAILED');
  });

  it('rejects a missing completion even after a valid JSON delta or an interrupted UTF-8 sequence', async () => {
    const delta = 'data: {"type":"response.output_text.delta","delta":"{}"}\n\n';
    for (const body of [null, new Response(delta).body, new Response(bytes(delta + 'data: 杭').slice(0, -1)).body]) {
      await expect(parseResponsesSse(body)).rejects.toThrow('CPA_STREAM_TRUNCATED');
    }
  });

  it('never accepts corrupt JSON as a model answer', async () => {
    await expect(parseResponsesSse(new Response('data: {broken}\n\ndata: [DONE]\n\n').body)).rejects.toThrow('CPA_STREAM_INVALID');
  });
});
