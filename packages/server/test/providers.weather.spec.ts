import { generateKeyPairSync } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QWeatherProvider } from '../src/insights/providers/qweather.provider';

const date = '2026-08-13';
const request = { latitude: 31.23, longitude: 121.47, startDate: date, endDate: date };
const privateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });

function fixture() {
  const cache = { key: () => 'weather', get: vi.fn().mockResolvedValue(null), put: vi.fn() };
  const provider = new QWeatherProvider(new ConfigService({
    QWEATHER_API_HOST: 'api.example.test',
    QWEATHER_PROJECT_ID: 'test-project',
    QWEATHER_KEY_ID: 'test-key',
    QWEATHER_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString('base64'),
  }), cache as never);
  const fetch = vi.spyOn(globalThis, 'fetch');
  return { provider, cache, fetch };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('QWeather outdoor exposure', () => {
  it.each([
    [{ temperatureMin: { value: 32, unit: '°F' } }, '最低气温 0℃'],
    [{ temperatureMax: { value: 35, unit: '°C' } }, '最高气温 35℃'],
    [{ daytime: { precipitation: { amount: { value: 0.1, unit: 'mm' } } } }, '降水'],
    [{ daytime: { wind: { scale: 6 } } }, '强风'],
    [{ daytime: { wind: { speed: { value: 39, unit: 'km/h' } } } }, '强风'],
    [{ nighttime: { windGustMax: { value: 10.8, unit: 'm/s' } } }, '强风'],
  ] as const)('flags adverse v1 measurements %j even without a condition label', async (day, reason) => {
    const { provider, fetch } = fixture();
    fetch.mockResolvedValue(Response.json({ days: [{ forecastStartTime: date + 'T00:00+08:00', ...day }] }));
    const result = await provider.getForecast(request);
    expect(result.coverage.status).toBe('complete');
    expect(result.facts).toEqual([expect.objectContaining({ date, adverse: true, summary: expect.stringContaining(reason) })]);
  });

  it.each([
    [{ textDay: '雷阵雨' }, '雷阵雨'],
    [{ textNight: '小雪' }, '小雪'],
    [{ precip: '0.2' }, '降水'],
    [{ tempMax: '37' }, '最高气温 37℃'],
    [{ tempMin: '-3' }, '最低气温 -3℃'],
    [{ windScaleDay: '5-6' }, '强风'],
    [{ windSpeedNight: '40' }, '强风'],
  ] as const)('recognizes flat daily fields %j', async (day, reason) => {
    const { provider, fetch } = fixture();
    fetch.mockResolvedValue(Response.json({ daily: [{ fxDate: date, textDay: '晴', ...day }] }));
    const result = await provider.getForecast(request);
    expect(result.facts[0]).toMatchObject({ date, adverse: true, summary: expect.stringContaining(reason) });
  });

  it('keeps mild days clear when a numeric measurement is blank', async () => {
    const { provider, fetch } = fixture();
    fetch.mockResolvedValue(Response.json({ daily: [{
      fxDate: date, textDay: '晴', tempMin: ' ', tempMax: '34', precip: '0', windScaleDay: '4-5', windSpeedDay: '38',
    }] }));
    const result = await provider.getForecast(request);
    expect(result.facts[0]).toMatchObject({ adverse: false, minC: undefined, maxC: 34, precipitationMm: 0 });
  });

  it.each(['headers', 'body'])('returns unavailable without caching when forecast %s stall', async phase => {
    vi.useFakeTimers();
    const { provider, cache, fetch } = fixture();
    if (phase === 'headers') {
      fetch.mockImplementation(() => new Promise(() => undefined));
    } else {
      const response = new Response();
      vi.spyOn(response, 'json').mockImplementation(() => new Promise(() => undefined));
      fetch.mockResolvedValue(response);
    }
    const pending = provider.getForecast(request);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({
      facts: [], coverage: { status: 'unavailable', errorCode: 'FORECAST_TIMEOUT' },
    });
    expect(cache.put).not.toHaveBeenCalled();
  });
});
