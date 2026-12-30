import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { EligibilityService } from './eligibility-service.js';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class EligibilityController {
  constructor(@Inject(EligibilityService) private readonly eligibility: EligibilityService) {}

  @Get('eligibility-policies')
  policies(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.eligibility.policies(actor, id);
  }

  @Post('eligibility-policies')
  @UseGuards(TokenRateLimitGuard)
  createPolicy(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.eligibility.createPolicy(actor, id, body);
  }

  @Get('contacts/:contactId/permissions')
  permissions(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.eligibility.permissions(actor, id, contactId);
  }

  @Post('contacts/:contactId/permissions')
  @UseGuards(TokenRateLimitGuard)
  permit(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string, @Body() body: unknown) {
    return this.eligibility.permit(actor, id, contactId, body);
  }

  @Post('contacts/:contactId/permissions/:permissionId/withdraw')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  withdraw(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string, @Param('permissionId') permissionId: string) {
    return this.eligibility.withdraw(actor, id, contactId, permissionId);
  }

  @Get('contacts/:contactId/eligibility')
  decision(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.eligibility.decision(actor, id, contactId);
  }
}
