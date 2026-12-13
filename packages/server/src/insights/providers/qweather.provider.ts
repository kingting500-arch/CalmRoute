import { createPrivateKey, sign } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderAttribution, WeatherDailyFact } from '@huaixu/shared';
import { ProviderCacheService } from '../provider-cache.service';
import { fetchJsonWithTimeout } from './fetch-timeout';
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
  days?: QWeatherDay[];
  daily?: QWeatherDay[];
}

interface QWeatherDay {
  forecastStartTime?: string;
  temperatureMin?: QWeatherMeasurement;
  temperatureMax?: QWeatherMeasurement;
  daytime?: QWeatherPeriod;
  nighttime?: QWeatherPeriod;
  // Older city forecasts use flat fields and string measurements.
  fxDate?: string;
  textDay?: string;
  textNight?: string;
  tempMin?: string | number;
  tempMax?: string | number;
  precip?: string | number;
  windScaleDay?: string | number;
  windScaleNight?: string | number;
  windSpeedDay?: string | number;
  windSpeedNight?: string | number;
}

interface QWeatherMeasurement {
  value?: number;
  unit?: string;
}

interface QWeatherPeriod {
  condition?: { text?: string };
  wind?: { scale?: number; speed?: QWeatherMeasurement };
  windGustMax?: QWeatherMeasurement;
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
  const match = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(value ?? '');
  return match?.[1] ?? null;
}

function numericValue(value?: string | number): number | undefined {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined;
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

// Beaufort 6 starts at 10.8 m/s. Older daily forecasts report speeds in km/h.
function strongWind(speed?: QWeatherMeasurement): boolean {
  const value = speed?.value;
  if (value == null || !Number.isFinite(value)) return false;
  const unit = speed?.unit?.trim().toLowerCase() || 'm/s';
  if (unit === 'km/h') return value >= 39;
  return unit === 'm/s' && value >= 10.8;
}

function dailyFact(day: QWeatherDay, date: string): WeatherDailyFact {
  const periods = [day.daytime, day.nighttime];
  const conditions = [day.daytime?.condition?.text ?? day.textDay, day.nighttime?.condition?.text ?? day.textNight]
    .map(text => text?.trim()).filter(Boolean).join('转');
  const minC = temperatureCelsius(day.temperatureMin) ?? numericValue(day.tempMin);
  const maxC = temperatureCelsius(day.temperatureMax) ?? numericValue(day.tempMax);
  const precipitation = precipitationMm(periods) ?? numericValue(day.precip);
  const wet = (precipitation ?? 0) > 0 || periods.some(period =>
    ['rain', 'snow', 'ice', 'mixed'].includes(period?.precipitation?.type?.toLowerCase() ?? ''),
  );
  const windy = periods.some(period => (period?.wind?.scale ?? 0) >= 6
    || strongWind(period?.wind?.speed) || strongWind(period?.windGustMax))
    || [day.windScaleDay, day.windScaleNight].some(scale => String(scale).split('-').some(n => Number(n) >= 6))
    || [day.windSpeedDay, day.windSpeedNight].some(speed => (numericValue(speed) ?? 0) >= 39);

  const precipitationText = /雨|雪|雷|冰雹|暴|storm|rain|snow|thunder|sleet|hail|drizzle|\bice\b/i.test(conditions);
  const windText = /大风|强风|台风|狂风|strong wind|gale|typhoon/i.test(conditions);
  const warnings: string[] = [];
  if (wet && !precipitationText) warnings.push('有降水');
  if (minC != null && minC <= 0) warnings.push(`最低气温 ${minC}℃`);
  if (maxC != null && maxC >= 35) warnings.push(`最高气温 ${maxC}℃`);
  if (windy && !windText) warnings.push('有强风');
  return {
    date, minC, maxC, precipitationMm: precipitation,
    summary: [conditions, ...warnings].filter(Boolean).join('，') || '天气待确认',
    adverse: precipitationText || windText || warnings.length > 0,
  };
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
      return {
        facts: [],
        coverage: { status: 'unavailable', errorCode: 'QWEATHER_NOT_CONFIGURED', attribution: QWEATHER_ATTRIBUTION },
        attribution: QWEATHER_ATTRIBUTION,
      };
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
      const payload = await fetchJsonWithTimeout<QWeatherResponse>(url, {
        method: 'GET', headers: { Authorization: `Bearer ${token}` },
      }, REQUEST_TIMEOUT_MS, signal);
      const days = payload.days ?? payload.daily;
      if (!Array.isArray(days)) throw new Error('qweather_invalid_response');
      const facts: WeatherDailyFact[] = [];
      for (const day of days) {
        const date = forecastDate(day.forecastStartTime ?? day.fxDate);
        if (date && date >= request.startDate && date <= request.endDate) facts.push(dailyFact(day, date));
      }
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
    } catch (error) {
      const timedOut = signal?.aborted || (error instanceof Error && error.message === 'provider_timeout');
      return {
        facts: [],
        coverage: {
          status: 'unavailable', checkedAt: new Date().toISOString(), attribution: QWEATHER_ATTRIBUTION,
          errorCode: timedOut ? 'FORECAST_TIMEOUT' : 'FORECAST_LOOKUP_FAILED',
        },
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
