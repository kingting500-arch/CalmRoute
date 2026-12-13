import { Controller, Get, Header, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/user.decorator';
import { ShareService } from './share.service';

@Controller()
export class ShareController {
  constructor(@Inject(ShareService) private shareService: ShareService) {}

  @Get(['share/:token', 'shares/:token'])
  @Header('Cache-Control', 'no-store')
  findByToken(@Param('token') token: string) {
    return this.shareService.findByToken(token);
  }

  @Post('shares/:token/fork')
  @UseGuards(JwtAuthGuard)
  fork(@Param('token') token: string, @CurrentUser('userId') userId: string) {
    return this.shareService.fork(token, userId);
  }
}
