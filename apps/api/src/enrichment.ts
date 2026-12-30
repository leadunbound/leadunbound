import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common';
import { EnrichmentService } from './enrichment-service.js';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

@Controller('api/v1/workspaces/:id/companies/:companyId')
@UseGuards(SessionGuard)
export class EnrichmentController {
  constructor(@Inject(EnrichmentService) private readonly enrichment: EnrichmentService) {}

  @Get('enrichment')
  read(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string) {
    return this.enrichment.read(actor, id, companyId);
  }

  @Post('enrichment')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  request(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string) {
    return this.enrichment.request(actor, id, companyId);
  }

  @Put('facts/:field')
  @UseGuards(TokenRateLimitGuard)
  setFact(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string, @Param('field') field: string, @Body() body: unknown) {
    return this.enrichment.setFact(actor, id, companyId, field, body);
  }

  @Delete('facts/:field')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  removeFact(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string, @Param('field') field: string) {
    return this.enrichment.removeFact(actor, id, companyId, field);
  }
}
