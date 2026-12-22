import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type * as http from 'http';
import { BrowserHandoffService } from '../services/browser/browser-handoff.service';

/**
 * Exposes Browser Handoff viewers on the main HTTP server port so users can
 * complete manual logins/CAPTCHAs from LAN or via a public tunnel (e.g. Cloudflare Tunnel).
 * Auth is the unguessable 128-bit `:token` with a 10-minute TTL and single-use release.
 */
@Controller('handoff')
export class HandoffController {
  constructor(private readonly handoff: BrowserHandoffService) {}

  @Get(':token')
  async view(
    @Param('token') token: string,
    @Req() req: http.IncomingMessage,
    @Res() res: http.ServerResponse,
  ): Promise<void> {
    await this.handoff.handleHttpRequestByToken(token, '/', req, res);
  }

  @Get(':token/frame')
  async frame(
    @Param('token') token: string,
    @Req() req: http.IncomingMessage,
    @Res() res: http.ServerResponse,
  ): Promise<void> {
    await this.handoff.handleHttpRequestByToken(token, '/frame', req, res);
  }

  @Post(':token/action')
  async action(
    @Param('token') token: string,
    @Body() body: Record<string, any>,
    @Req() req: http.IncomingMessage,
    @Res() res: http.ServerResponse,
  ): Promise<void> {
    await this.handoff.handleHttpRequestByToken(
      token,
      '/action',
      req,
      res,
      body || {},
    );
  }

  @Post(':token/release')
  async release(
    @Param('token') token: string,
    @Req() req: http.IncomingMessage,
    @Res() res: http.ServerResponse,
  ): Promise<void> {
    await this.handoff.handleHttpRequestByToken(token, '/release', req, res);
  }
}
