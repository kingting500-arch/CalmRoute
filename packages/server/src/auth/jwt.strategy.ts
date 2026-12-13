import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { bearerToken, sessionCookie } from './browser-session';

export interface JwtPayload {
  sub: string;
  openId?: string;
  kind?: 'guest' | 'wechat';
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(@Inject(ConfigService) config: ConfigService) {
    const secret = config.get<string>('JWT_SECRET');
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([bearerToken, sessionCookie]),
      algorithms: ['HS256'],
      ignoreExpiration: false,
      secretOrKey: secret ?? '',
    });
    if (!secret) throw new Error('JWT_SECRET is required');
  }

  validate(payload: JwtPayload) {
    if (typeof payload.sub !== 'string' || !payload.sub) throw new UnauthorizedException();
    return { userId: payload.sub, openId: payload.openId };
  }
}
