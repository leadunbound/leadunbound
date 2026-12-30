import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { ProvidersService } from './provider-service.js';

// Writes are rate limited; reads are not.
@Controller('api/v1/workspaces/:id/providers')
@UseGuards(SessionGuard)
export class ProvidersController {
  constructor(@Inject(ProvidersService) private readonly providers: ProvidersService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.providers.list(actor, id);
  }

  @Post()
  @UseGuards(TokenRateLimitGuard)
  create(@CurrentActor() actor: Actor, @Param('id') id: string, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.providers.create(actor, id, key, body);
  }

  @Patch(':providerId')
  @UseGuards(TokenRateLimitGuard)
  change(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('providerId') providerId: string, @Body() body: unknown) {
    return this.providers.change(actor, id, providerId, body);
  }

  @Delete(':providerId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  retire(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('providerId') providerId: string) {
    return this.providers.retire(actor, id, providerId);
  }

  @Post(':providerId/test')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  test(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('providerId') providerId: string, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    return this.providers.test(actor, id, providerId, key, body);
  }

  @Put(':providerId/credential')
  @UseGuards(TokenRateLimitGuard)
  setCredential(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('providerId') providerId: string, @Body() body: unknown) {
    return this.providers.setCredential(actor, id, providerId, body);
  }

  @Delete(':providerId/credential')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  revokeCredential(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('providerId') providerId: string, @Query() query: unknown) {
    return this.providers.revokeCredential(actor, id, providerId, { ...(query as object) });
  }
}

@Controller('api/v1/workspaces/:id/ai')
@UseGuards(SessionGuard)
export class AiSettingsController {
  constructor(@Inject(ProvidersService) private readonly providers: ProvidersService) {}

  @Get('routes')
  routes(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.providers.routes(actor, id);
  }

  @Put('routes/:task')
  @UseGuards(TokenRateLimitGuard)
  setRoute(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('task') task: string, @Body() body: unknown) {
    return this.providers.setRoute(actor, id, task, body);
  }

  @Delete('routes/:task')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  removeRoute(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('task') task: string) {
    return this.providers.removeRoute(actor, id, task);
  }

  @Get('settings')
  settings(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.providers.settings(actor, id);
  }

  @Put('settings')
  @UseGuards(TokenRateLimitGuard)
  changeSettings(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.providers.changeSettings(actor, id, body);
  }

  @Get('usage')
  usage(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.providers.usage(actor, id);
  }
}
