import { ForbiddenException } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { ExtractJwt } from 'passport-jwt';

export const SESSION_SECONDS = 7 * 24 * 60 * 60;
export interface BrowserRequest {
  headers: IncomingHttpHeaders;
  cookies?: Record<string, unknown>;
  secure: boolean;
  method: string;
  ip: string;
}

// The guard and the strategy must give exactly the same credential precedence.
export const bearerToken = ExtractJwt.fromAuthHeaderAsBearerToken();

export function sessionCookie(request: BrowserRequest): string | null {
  const parsed = request.cookies?.cr_sid;
  if (typeof parsed === 'string') return parsed;
  // A JWT uses an unescaped base64url alphabet. Ignore malformed or unrelated cookies.
  return request.headers.cookie?.match(/(?:^|;)\s*cr_sid=([\w.-]+)\s*(?:;|$)/)?.[1] ?? null;
}

export function isHttps(request: BrowserRequest): boolean {
  return request.secure || request.headers['x-forwarded-proto'] === 'https';
}

export function assertBrowserMutation(request: BrowserRequest): void {
  const { host, origin, referer } = request.headers;
  if (request.headers['x-calmroute'] !== '1') throw new ForbiddenException('X-CalmRoute: 1 required');
  if (origin === undefined && referer === undefined) return;
  try {
    if (!host) throw new Error();
    const expected = new URL(`${isHttps(request) ? 'https' : 'http'}://${host}`).origin;
    for (const source of [origin, referer]) {
      if (source === undefined) continue;
      const url = new URL(source);
      if (url.origin !== expected || url.username || url.password) throw new Error();
    }
  } catch {
    throw new ForbiddenException('Same-origin request required');
  }
}
