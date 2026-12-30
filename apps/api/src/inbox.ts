import { Body, Controller, Get, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { InboxService } from './inbox-service.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class InboxController {
  constructor(@Inject(InboxService) private readonly service: InboxService) {}

  @Get('inbox')
  list(@CurrentActor() actor: Actor, @Param('id') w: string) { return this.service.list(actor, w); }
  @Get('conversations/:conversation')
  detail(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string) { return this.service.detail(actor, w, id); }
  @Patch('conversations/:conversation') @UseGuards(TokenRateLimitGuard)
  label(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string, @Body() body: unknown) { return this.service.label(actor, w, id, body); }
  @Post('conversations/:conversation/resolve') @UseGuards(TokenRateLimitGuard)
  resolve(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string, @Body() body: unknown) { return this.service.resolve(actor, w, id, body); }
  @Post('conversations/:conversation/send') @UseGuards(TokenRateLimitGuard)
  send(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string, @Body() body: unknown) { return this.service.send(actor, w, id, body); }
  @Post('conversations/:conversation/classify') @UseGuards(TokenRateLimitGuard)
  classify(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string, @Body() body: unknown) { return this.service.classify(actor, w, id, body); }
  @Post('conversations/:conversation/draft-reply') @UseGuards(TokenRateLimitGuard)
  draft(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('conversation') id: string, @Body() body: unknown) { return this.service.draft(actor, w, id, body); }
}
