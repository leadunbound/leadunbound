import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { WebhookEndpointsService } from './webhook-endpoints-service.js';

@Controller('api/v1/workspaces/:id/webhook-endpoints')
@UseGuards(SessionGuard)
export class WebhookEndpointsController {
  constructor(@Inject(WebhookEndpointsService) private readonly service: WebhookEndpointsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') w: string) { return this.service.list(actor, w); }
  @Post() @UseGuards(TokenRateLimitGuard) @Header('cache-control', 'no-store')
  add(@CurrentActor() actor: Actor, @Param('id') w: string, @Body() body: unknown) { return this.service.add(actor, w, body); }
  @Delete(':endpoint') @UseGuards(TokenRateLimitGuard) @HttpCode(204)
  remove(@CurrentActor() actor: Actor, @Param('id') w: string, @Param('endpoint') id: string) { return this.service.remove(actor, w, id); }
}
