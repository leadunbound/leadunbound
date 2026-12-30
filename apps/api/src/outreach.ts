import { Body, Controller, Get, Inject, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { OutreachService } from './outreach-service.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class OutreachController {
  constructor(@Inject(OutreachService) private readonly service: OutreachService) { }

  @Get('campaigns')
  list(@CurrentActor() actor: Actor, @Param('id') w: string) { return this.service.list(actor, w); }
  @Get('campaigns/:campaign')
  detail(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('campaign') id: string) { return this.service.list(actor, w, id); }
  @Post('campaigns') @UseGuards(TokenRateLimitGuard)
  create(@CurrentActor() actor: Actor, @Param('id') w: string, @Body() body: unknown) { return this.service.save(actor, w, body); }
  @Patch('campaigns/:campaign') @UseGuards(TokenRateLimitGuard)
  edit(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('campaign') id: string, @Body() body: unknown) { return this.service.save(actor, w, body, id); }
  @Get('sending-window')
  window(@CurrentActor() actor: Actor, @Param('id') w: string) { return this.service.window(actor, w); }
  @Put('sending-window') @UseGuards(TokenRateLimitGuard)
  setWindow(@CurrentActor() actor: Actor, @Param('id') w: string, @Body() body: unknown) { return this.service.setWindow(actor, w, body); }
  @Post('mailbox') @UseGuards(TokenRateLimitGuard)
  mailbox(@CurrentActor() actor: Actor, @Param('id') w: string, @Body() body: unknown) { return this.service.mailbox(actor, w, body); }
  @Post('campaigns/:campaign/drafts') @UseGuards(TokenRateLimitGuard)
  draft(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('campaign') id: string, @Body() body: unknown) { return this.service.draft(actor, w, id, body); }
  @Post('campaigns/:campaign/:action') @UseGuards(TokenRateLimitGuard)
  change(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('campaign') id: string, @Param('action') action: string, @Body() body: unknown) { return this.service.change(actor, w, id, action, body); }
  @Post('drafts/:draft/:action') @UseGuards(TokenRateLimitGuard)
  review(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('draft') id: string, @Param('action') action: string, @Body() body: unknown) { return this.service.review(actor, w, id, action, body); }
  @Post('enrollments/:enrollment/reconcile') @UseGuards(TokenRateLimitGuard)
  reconcile(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('enrollment') id: string, @Body() body: unknown) { return this.service.reconcile(actor, w, id, body); }
}
