import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { RunnerService } from './runner-service.js';

@Controller('api/v1/workspaces/:id/runners')
@UseGuards(SessionGuard)
export class RunnersController {
  constructor(@Inject(RunnerService) private readonly runners: RunnerService) {}

  @Post('pairing-codes')
  @UseGuards(TokenRateLimitGuard)
  code(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.runners.createPairingCode(actor, id);
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.runners.list(actor, id);
  }

  @Delete(':runnerId')
  @HttpCode(204)
  revoke(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('runnerId') runnerId: string) {
    return this.runners.revoke(actor, id, runnerId);
  }

  @Put(':runnerId/adapters/:adapterId')
  adapter(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('runnerId') runnerId: string, @Param('adapterId') adapterId: string, @Body() body: unknown) {
    return this.runners.setAdapter(actor, id, runnerId, adapterId, body);
  }
}
