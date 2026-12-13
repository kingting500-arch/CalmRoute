import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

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
    private prisma: PrismaService,
    private jwt: JwtService,
    private config: ConfigService,
  ) {}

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
      update: { unionId: data.unionid || undefined },
      create: {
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
      select: { id: true, nickname: true, avatarUrl: true },
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }
}
