import { createPrivateKey, sign } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderAttribution, WeatherDailyFact } from '@huaixu/shared';
import { ProviderCacheService } from '../provider-cache.service';
import { fetchWithTimeout } from './fetch-timeout';
import { ProviderResult, WeatherRequest } from './types';

const REQUEST_TIMEOUT_MS = 2_000;
const CACHE_TTL_MS = 60 * 60 * 1_000;
const MAX_FORECAST_DAYS = 10;
export const QWEATHER_ATTRIBUTION: ProviderAttribution = {
  provider: 'qweather',
  displayName: '和风天气 / QWeather',
  url: 'https://www.qweather.com/',
};

interface QWeatherResponse {
  days?: Array<{
    forecastStartTime?: string;
    temperatureMin?: QWeatherMeasurement;
    temperatureMax?: QWeatherMeasurement;
    daytime?: QWeatherPeriod;
    nighttime?: QWeatherPeriod;
  }>;
}

interface QWeatherMeasurement {
  value?: number;
  unit?: string;
}

interface QWeatherPeriod {
  condition?: { text?: string };
  precipitation?: {
    amount?: QWeatherMeasurement;
    type?: string;
  };
}

interface QWeatherConfig {
  host: string;
  projectId: string;
  keyId: string;
  privateKey: string;
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function forecastDate(value?: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T/.exec(value ?? '');
  return match?.[1] ?? null;
}

function temperatureCelsius(measurement?: QWeatherMeasurement): number | undefined {
  const value = measurement?.value;
  if (!Number.isFinite(value)) return undefined;
  const unit = measurement?.unit?.trim().toLowerCase();
  if (!unit || unit === 'c' || unit === '°c') return value;
  if (unit === 'f' || unit === '°f') return (value! - 32) * 5 / 9;
  if (unit === 'k') return value! - 273.15;
  return undefined;
}

function precipitationMm(periods: Array<QWeatherPeriod | undefined>): number | undefined {
  let found = false;
  let total = 0;
  for (const period of periods) {
    const value = period?.precipitation?.amount?.value;
    if (!Number.isFinite(value)) continue;
    const unit = period?.precipitation?.amount?.unit?.trim().toLowerCase();
    if (!unit || unit === 'mm') total += value!;
    else if (unit === 'cm') total += value! * 10;
    else if (unit === 'in' || unit === 'inch' || unit === 'inches') total += value! * 25.4;
    else continue;
    found = true;
  }
  return found ? total : undefined;
}

function requestedDateCount(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / 86_400_000) + 1;
}

@Injectable()
export class QWeatherProvider {
  constructor(
    private readonly config: ConfigService,
    private readonly cache: ProviderCacheService,
  ) {}

  async getForecast(request: WeatherRequest | null, signal?: AbortSignal): Promise<ProviderResult<WeatherDailyFact>> {
    if (!request) return { facts: [], coverage: { status: 'not_requested', errorCode: 'NO_COORDINATE' }, attribution: QWEATHER_ATTRIBUTION };
    const settings = this.getSettings();
    if (!settings) {
      return { facts: [], coverage: { status: 'not_configured', attribution: QWEATHER_ATTRIBUTION }, attribution: QWEATHER_ATTRIBUTION };
    }
    const cacheKey = this.cache.key('qweather', 'weather_daily_v1', {
      latitude: request.latitude.toFixed(4), longitude: request.longitude.toFixed(4),
      startDate: request.startDate, endDate: request.endDate,
    });
    try {
      const cached = await this.cache.get<WeatherDailyFact[]>(cacheKey);
      if (cached) {
        return { facts: cached, coverage: { status: 'cached', checkedAt: new Date().toISOString(), attribution: QWEATHER_ATTRIBUTION }, attribution: QWEATHER_ATTRIBUTION };
      }
    } catch {
      // Continue with a fresh request.
    }

    try {
      const token = this.createJwt(settings);
      const latitude = request.latitude.toFixed(2);
      const longitude = request.longitude.toFixed(2);
      const url = `https://${settings.host}/weather/v1/daily/${latitude}/${longitude}`
        + `?days=${MAX_FORECAST_DAYS}&localTime=true&lang=zh`;
      const response = await fetchWithTimeout(url, {
        method: 'GET', headers: { Authorization: `Bearer ${token}` },
      }, REQUEST_TIMEOUT_MS, signal);
      if (!response.ok) throw new Error('qweather_http_error');
      const payload = await response.json() as QWeatherResponse;
      if (!Array.isArray(payload.days)) throw new Error('qweather_invalid_response');
      const datedDays = payload.days
        .map(day => ({ day, date: forecastDate(day.forecastStartTime) }))
        .filter((item): item is { day: NonNullable<QWeatherResponse['days']>[number]; date: string } => Boolean(item.date));
      const facts = datedDays
        .filter(({ date }) => date >= request.startDate && date <= request.endDate)
        .map(({ day, date }) => {
          const periods = [day.daytime, day.nighttime];
          const summary = periods
            .map(period => period?.condition?.text?.trim())
            .filter((value): value is string => Boolean(value))
            .join('转') || '天气待确认';
          const precipitation = precipitationMm(periods);
          const precipitationTypes = periods
            .map(period => period?.precipitation?.type?.toLowerCase())
            .filter((value): value is string => Boolean(value));
          return {
            date, summary,
            minC: temperatureCelsius(day.temperatureMin),
            maxC: temperatureCelsius(day.temperatureMax),
            precipitationMm: precipitation,
            adverse: /(雨|雪|雷|暴|storm|rain|snow|ice)/i.test(summary)
              || precipitationTypes.some(type => !['none', 'unknown'].includes(type))
              || (precipitation ?? 0) >= 1,
          } satisfies WeatherDailyFact;
        });
      const expectedDates = requestedDateCount(request.startDate, request.endDate);
      const availableDates = new Set(facts.map(fact => fact.date)).size;
      const outsideWindow = expectedDates === 0 || availableDates < expectedDates;
      if (!outsideWindow) {
        try {
          await this.cache.put({ provider: 'qweather', requestType: 'weather_daily_v1', cacheKey, payload: facts, ttlMs: CACHE_TTL_MS, attribution: QWEATHER_ATTRIBUTION });
        } catch {
          // Fresh facts remain usable without cache persistence.
        }
      }
      return {
        facts,
        coverage: {
          status: outsideWindow ? 'partial' : 'complete',
          checkedAt: new Date().toISOString(),
          attribution: QWEATHER_ATTRIBUTION,
          errorCode: outsideWindow ? 'OUTSIDE_FORECAST_WINDOW' : undefined,
        },
        attribution: QWEATHER_ATTRIBUTION,
      };
    } catch {
      return {
        facts: [],
        coverage: { status: signal?.aborted ? 'timeout' : 'unavailable', checkedAt: new Date().toISOString(), attribution: QWEATHER_ATTRIBUTION, errorCode: 'FORECAST_LOOKUP_FAILED' },
        attribution: QWEATHER_ATTRIBUTION,
      };
    }
  }

  private getSettings(): QWeatherConfig | null {
    const host = this.config.get<string>('QWEATHER_API_HOST')?.replace(/^https?:\/\//, '').replace(/\/$/, '').trim();
    const projectId = this.config.get<string>('QWEATHER_PROJECT_ID')?.trim();
    const keyId = this.config.get<string>('QWEATHER_KEY_ID')?.trim();
    const encoded = this.config.get<string>('QWEATHER_PRIVATE_KEY_BASE64')?.trim();
    const plain = this.config.get<string>('QWEATHER_PRIVATE_KEY')?.replace(/\\n/g, '\n').trim();
    const privateKey = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : plain;
    const validHost = host && /^[a-z0-9.-]+$/i.test(host) ? host : '';
    return validHost && projectId && keyId && privateKey
      ? { host: validHost, projectId, keyId, privateKey }
      : null;
  }

  private createJwt(settings: QWeatherConfig): string {
    const now = Math.floor(Date.now() / 1_000);
    const header = base64url(JSON.stringify({ alg: 'EdDSA', kid: settings.keyId }));
    const payload = base64url(JSON.stringify({ sub: settings.projectId, iat: now - 30, exp: now + 900 }));
    const signingInput = `${header}.${payload}`;
    const signature = sign(null, Buffer.from(signingInput), createPrivateKey(settings.privateKey)).toString('base64url');
    return `${signingInput}.${signature}`;
  }
}
