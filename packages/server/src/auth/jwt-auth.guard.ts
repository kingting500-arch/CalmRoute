import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { assertBrowserMutation, bearerToken, BrowserRequest, sessionCookie } from './browser-session';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<BrowserRequest>();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !bearerToken(request) && sessionCookie(request)) {
      assertBrowserMutation(request);
    }
    return super.canActivate(context);
  }
}
