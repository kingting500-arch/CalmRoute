import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { CpaAdapter } from '../src/planning/cpa.adapter';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => undefined) }));

const request = { tier: 'primary', instructions: '仅输出 JSON', input: '{"locale":"zh-CN"}', maxOutputTokens: 96 } as const;
const success = () => new Response([
  'event: response.output_text.delta', 'data: {"delta":"杭州"}', '',
  'event: response.completed', 'data: {"response":{"usage":{"input_tokens":12,"output_tokens":5}}}', '', '',
].join('\r\n'), { headers: { 'Content-Type': 'text/event-stream' } });
const http = (status: number) => new Response('private diagnostic', { status });

function setup(overrides: Record<string, string> = {}) {
  const settings: Record<string, string> = { CPA_API_KEY: 'mock-key', ...overrides };
  const adapter = new CpaAdapter({ get: (key: string) => settings[key] } as ConfigService);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  return { adapter, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('CharlieAPI gateway', () => {
  it('uses server-only credentials, Responses streaming, no storage, and tier defaults', async () => {
    const { adapter, fetch } = setup();
    fetch.mockImplementation(async () => success());
    await expect(adapter.complete(request)).resolves.toEqual({
      text: '杭州', model: 'gpt-6-luna', usage: { inputTokens: 12, outputTokens: 5 }, providerStatus: 'available',
    });
    await adapter.complete({ ...request, tier: 'light' });
    expect(fetch).toHaveBeenCalledWith('https://api.openai.com/v1/responses', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer mock-key' }),
    }));
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map(body => body.model)).toEqual(['gpt-6-luna', 'gpt-5.6-luna']);
    for (const body of bodies) {
      expect(body).toMatchObject({ input: request.input, instructions: request.instructions, stream: true, store: false, max_output_tokens: 96 });
      expect(body).not.toHaveProperty('messages');
    }
  });

  it('honors AI overrides over legacy aliases without duplicating /v1', async () => {
    const { adapter, fetch } = setup({
      AI_API_KEY: 'override', AI_BASE_URL: 'https://example.test/v1/', CPA_BASE_URL: 'https://old.test',
      AI_MODEL_PRIMARY: 'custom', CPA_MODEL: 'old', AI_MODEL_LIGHT: 'small',
    });
    fetch.mockImplementation(async () => success());
    await expect(adapter.complete(request)).resolves.toMatchObject({ model: 'custom' });
    await expect(adapter.complete({ ...request, tier: 'light' })).resolves.toMatchObject({ model: 'small' });
    expect(fetch).toHaveBeenCalledWith('https://example.test/v1/responses', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer override' }),
    }));
  });

  it('backs off exponentially on 429 and 5xx, then reports the real alternate model and usage', async () => {
    const { adapter, fetch } = setup({ CPA_BASE_URL: 'https://example.test/', AI_FALLBACK_MODEL: 'alternate' });
    fetch.mockResolvedValueOnce(http(429)).mockResolvedValueOnce(http(502)).mockResolvedValueOnce(http(503))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { content: '替代结果' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 8 },
      }));
    await expect(adapter.complete(request)).resolves.toEqual({
      text: '替代结果', model: 'alternate', providerStatus: 'fallback', aiDegradedReason: 'CPA_HTTP_503',
      usage: { inputTokens: 11, outputTokens: 8 },
    });
    expect(vi.mocked(delay).mock.calls.map(([ms]) => ms)).toEqual([200, 400]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      ...Array(3).fill('https://example.test/v1/responses'), 'https://example.test/v1/chat/completions',
    ]);
    expect(JSON.parse(String(fetch.mock.calls[3][1]?.body))).toMatchObject({
      model: 'alternate', messages: [{ role: 'system', content: request.instructions }, { role: 'user', content: request.input }],
    });
  });

  it.each([
    ['CPA_STREAM_TRUNCATED', 'event: response.output_text.delta\ndata: {"delta":"杭州"}\n\n'],
    ['CPA_RESPONSE_FAILED', 'data: {"type":"response.output_text.delta","delta":"杭"}\n\nevent: response.failed\ndata: {}\n\n'],
    ['CPA_STREAM_INVALID', 'event: response.created\ndata: {}\n\ndata: {broken}\n\n'],
    ['MODEL_SCHEMA_INVALID', 'event: response.completed\ndata: {"response":{"output":[]}}\n\n'],
  ])('preserves %s without retrying or switching to a configured chat model', async (reason, stream) => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'gpt-4o' });
    fetch.mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'unexpected fallback' } }] }));
    await expect(adapter.complete(request)).rejects.toMatchObject({ providerStatus: 'unavailable', aiDegradedReason: reason });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://api.openai.com/v1/responses']);
    expect(delay).not.toHaveBeenCalled();
  });

  it('excludes a Codex fallback even when the Responses endpoint is missing', async () => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'gpt-codex' });
    fetch.mockResolvedValueOnce(http(404));
    await expect(adapter.complete(request)).rejects.toThrow('CPA_HTTP_404');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([401, 403])('does not switch models on HTTP %i', async status => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'gpt-4o' });
    fetch.mockResolvedValueOnce(http(status));
    await expect(adapter.complete(request)).rejects.toThrow('CPA_HTTP_' + status);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['CPA_HTTP_404', 'CPA_UNAVAILABLE'])('allows chat fallback on pre-stream %s', async reason => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'gpt-4o' });
    if (reason === 'CPA_HTTP_404') fetch.mockResolvedValueOnce(http(404));
    else fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '备用结果' } }] }));
    await expect(adapter.complete(request)).resolves.toMatchObject({
      providerStatus: 'fallback', model: 'gpt-4o', aiDegradedReason: reason, text: '备用结果',
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.openai.com/v1/responses', 'https://api.openai.com/v1/chat/completions',
    ]);
  });

  it('opens after successive failures, admits only one half-open probe and closes on recovery', async () => {
    const { adapter, fetch } = setup();
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    fetch.mockImplementation(async () => new Response('event: response.failed\ndata: {}\n\n'));
    for (let i = 0; i < 3; i++) await expect(adapter.complete(request)).rejects.toThrow('CPA_RESPONSE_FAILED');
    await expect(adapter.complete(request)).rejects.toMatchObject({ providerStatus: 'circuit_open', aiDegradedReason: 'CPA_CIRCUIT_OPEN' });
    expect(fetch).toHaveBeenCalledTimes(3);
    now.mockReturnValue(30_100);
    fetch.mockResolvedValueOnce(http(503));
    await expect(adapter.complete(request)).rejects.toThrow('CPA_HTTP_503');
    await expect(adapter.complete(request)).rejects.toThrow('CPA_CIRCUIT_OPEN');
    expect(fetch).toHaveBeenCalledTimes(4);
    now.mockReturnValue(60_100);
    fetch.mockImplementation(async () => success());
    const probe = adapter.complete(request);
    await expect(adapter.complete(request)).rejects.toThrow('CPA_CIRCUIT_OPEN');
    await expect(probe).resolves.toMatchObject({ providerStatus: 'available' });
    await expect(adapter.complete(request)).resolves.toMatchObject({ providerStatus: 'available' });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('does not consume retry or fallback calls after cancellation', async () => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'alternate' });
    const controller = new AbortController();
    fetch.mockResolvedValueOnce(http(503));
    vi.mocked(delay).mockImplementationOnce(async () => { controller.abort(); });
    await expect(adapter.complete({ ...request, signal: controller.signal })).rejects.toMatchObject({ providerStatus: 'aborted' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('cancels a pending SSE read when its owning job is stopped', async () => {
    const { adapter, fetch } = setup({ AI_FALLBACK_MODEL: 'alternate' });
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull() { controller.abort(); },
      cancel,
    }, { highWaterMark: 0 });
    fetch.mockResolvedValueOnce(new Response(stream));
    await expect(adapter.complete({ ...request, signal: controller.signal })).rejects.toMatchObject({ providerStatus: 'aborted' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not send credentials to insecure origins or report unconfigured calls as success', async () => {
    const badConfigs: Record<string, string>[] = [{ CPA_API_KEY: '' }, { AI_BASE_URL: 'http://example.test' }];
    for (const config of badConfigs) {
      const { adapter, fetch } = setup(config);
      await expect(adapter.complete(request)).rejects.toMatchObject({ providerStatus: 'unconfigured' });
      expect(fetch).not.toHaveBeenCalled();
    }
  });
});
