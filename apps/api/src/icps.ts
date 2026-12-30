import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { IcpService } from './icp-service.js';

@Controller('api/v1/workspaces/:id/icps')
@UseGuards(SessionGuard)
export class IcpsController {
  constructor(@Inject(IcpService) private readonly icps: IcpService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.icps.list(actor, id);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.icps.create(actor, id, body);
  }

  @Get(':icpId/versions')
  versions(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('icpId') icpId: string) {
    return this.icps.versions(actor, id, icpId);
  }

  @Post(':icpId/versions')
  edit(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('icpId') icpId: string, @Body() body: unknown) {
    return this.icps.edit(actor, id, icpId, body);
  }

  @Post(':icpId/proposals')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  propose(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('icpId') icpId: string, @Headers('idempotency-key') key: string | undefined) {
    return this.icps.propose(actor, id, icpId, key);
  }

  @Post(':icpId/proposals/:proposalId/accept')
  @HttpCode(200)
  accept(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('icpId') icpId: string, @Param('proposalId') proposalId: string, @Body() body: unknown) {
    return this.icps.accept(actor, id, icpId, proposalId, body);
  }
}
