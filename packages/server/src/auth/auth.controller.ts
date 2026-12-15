import { Body, Controller, Get, Header, Inject, Post, Req, Res, UseGuards, ValidationPipe } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { GuestAuthRequest, GuestAuthResponse, SUPPORTED_LOCALES, SupportedLocale } from '@huaixu/shared';
import { AuthService } from './auth.service';
import { IsIn, IsString, Length, ValidateIf } from 'class-validator';
import { assertBrowserMutation, BrowserRequest, isHttps, SESSION_SECONDS, sessionCookie } from './browser-session';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CurrentUser } from './user.decorator';

class WxLoginDto {
  @IsString()
  @Length(1, 256)
  code!: string;
}

class GuestDto implements GuestAuthRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(SUPPORTED_LOCALES)
  locale?: SupportedLocale;
}

const guestPipe = new ValidationPipe({ expectedType: GuestDto, whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private authService: AuthService) {}

  @Post('guest')
  @Header('Cache-Control', 'no-store')
  async guest(
    @Req() request: BrowserRequest,
    @Res({ passthrough: true }) response: ServerResponse,
    @Body(guestPipe) dto: GuestDto,
  ): Promise<GuestAuthResponse> {
    assertBrowserMutation(request);
    const { token, user } = await this.authService.guest(sessionCookie(request), request.ip, dto.locale);
    const secure = process.env.NODE_ENV === 'production' || isHttps(request);
    const policy = secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
    response.setHeader('Set-Cookie', `cr_sid=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; ${policy}`);
    return { user, csrfHint: 'X-CalmRoute: 1' };
  }

  @Post('wx-login')
  async wxLogin(@Body() dto: WxLoginDto) {
    return this.authService.wxLogin(dto.code);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  getMe(@CurrentUser('userId') userId: string) {
    return this.authService.getMe(userId);
  }
}
