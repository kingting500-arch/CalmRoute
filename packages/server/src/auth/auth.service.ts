import { HttpException, Inject, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import type { SupportedLocale } from '@huaixu/shared';
import { quotaDay } from '../planning/quota-policy';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtPayload } from './jwt.strategy';

const publicUser = { id: true, nickname: true, avatarUrl: true, kind: true, locale: true } as const;

interface WxSessionResult {
  openid: string;
  session_key: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(JwtService) private jwt: JwtService,
    @Inject(ConfigService) private config: ConfigService,
  ) {}

  async guest(cookie: string | null, ip: string, locale?: SupportedLocale) {
    const payload = cookie
      ? await this.jwt.verifyAsync<JwtPayload>(cookie, { algorithms: ['HS256'] }).catch(() => null)
      : null;
    const existing = payload?.kind === 'guest' && typeof payload.sub === 'string'
      ? await this.prisma.user.findUnique({ where: { id: payload.sub, kind: 'guest' }, select: { id: true } })
      : null;
    const user = existing
      ? await this.prisma.user.update({
        where: { id: existing.id, kind: 'guest' }, data: { lastSeenAt: new Date(), locale }, select: publicUser,
      })
      : await this.createGuest(ip, locale);
    const token = this.jwt.sign({ sub: user.id, kind: 'guest' });
    const { id, nickname, avatarUrl } = user;
    return { token, user: { id, nickname, avatarUrl, kind: 'guest' as const, locale: user.locale as SupportedLocale } };
  }

  private createGuest(ip: string, locale: SupportedLocale = 'zh-CN') {
    const createdIpHash = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update('guest-ip:').update(ip).digest('hex');
    return this.prisma.$transaction(async tx => {
      // Serialize only creations from the same IP, including across API replicas.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${createdIpHash}, 0))`;
      const now = new Date();
      const count = await tx.user.count({ where: { createdIpHash, createdAt: { gte: quotaDay(now).start } } });
      if (count >= 20) throw new HttpException('Daily guest creation limit reached', 429);
      return tx.user.create({
        data: { kind: 'guest', locale, createdIpHash, lastSeenAt: now }, select: publicUser,
      });
    });
  }

  async wxLogin(code: string) {
    const appId = this.config.get<string>('WX_APPID');
    const appSecret = this.config.get<string>('WX_SECRET');

    if (!appId || !appSecret) throw new ServiceUnavailableException('WeChat login is not configured');
    const params = new URLSearchParams({
      appid: appId,
      secret: appSecret,
      js_code: code,
      grant_type: 'authorization_code',
    });
    const url = `https://api.weixin.qq.com/sns/jscode2session?${params.toString()}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    let res: Response;
    try {
      res = await fetch(url, { signal: controller.signal });
    } catch {
      throw new ServiceUnavailableException('WeChat login is temporarily unavailable');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new ServiceUnavailableException('WeChat login is temporarily unavailable');
    const data = (await res.json()) as WxSessionResult;

    if (data.errcode || !data.openid) {
      throw new UnauthorizedException('WeChat rejected the login code');
    }

    const user = await this.prisma.user.upsert({
      where: { openId: data.openid },
      update: { unionId: data.unionid || undefined, kind: 'wechat', lastSeenAt: new Date() },
      create: {
        kind: 'wechat',
        lastSeenAt: new Date(),
        openId: data.openid,
        unionId: data.unionid || undefined,
      },
    });

    const token = this.jwt.sign({ sub: user.id, openId: user.openId });

    return {
      token,
      user: {
        id: user.id,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
      },
    };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: publicUser,
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }
}
