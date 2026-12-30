import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { SignalsService } from './signal-service.js';
import { SourceRegistryService } from './source-registry.js';
import { WebhookSecretsService } from './webhook-service.js';

// Source, exclusion, correction, deletion and retention writes are rate limited; triage is not.
@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class SignalsController {
  constructor(
    @Inject(SignalsService) private readonly signals: SignalsService,
    @Inject(SourceRegistryService) private readonly registry: SourceRegistryService,
    @Inject(WebhookSecretsService) private readonly webhooks: WebhookSecretsService,
  ) {}

  @Get('sources')
  sources(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.signals.listSources(actor, id);
  }

  @Post('sources')
  @UseGuards(TokenRateLimitGuard)
  createSource(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.signals.createSource(actor, id, body);
  }

  @Get('sources/:sourceId')
  source(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string) {
    return this.registry.get(actor, id, sourceId);
  }

  @Put('sources/:sourceId/review')
  @UseGuards(TokenRateLimitGuard)
  review(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    return this.registry.review(actor, id, sourceId, body);
  }

  @Patch('sources/:sourceId')
  @UseGuards(TokenRateLimitGuard)
  setEnabled(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    return this.registry.setEnabled(actor, id, sourceId, body);
  }

  @Post('sources/:sourceId/exclusions')
  @UseGuards(TokenRateLimitGuard)
  addExclusion(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    return this.registry.addExclusion(actor, id, sourceId, body);
  }

  @Delete('sources/:sourceId/exclusions/:ruleId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  removeExclusion(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Param('ruleId') ruleId: string) {
    return this.registry.removeExclusion(actor, id, sourceId, ruleId);
  }

  @Post('sources/:sourceId/webhook-secret')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @UseGuards(TokenRateLimitGuard)
  issueWebhookSecret(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string) {
    return this.webhooks.issue(actor, id, sourceId);
  }

  @Delete('sources/:sourceId/webhook-secret')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  revokeWebhookSecret(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string) {
    return this.webhooks.revoke(actor, id, sourceId);
  }

  @Post('sources/:sourceId/fetch')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  fetchSource(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Body() body: unknown) {
    return this.signals.fetchSource(actor, id, sourceId, body);
  }

  @Delete('sources/:sourceId')
  @UseGuards(TokenRateLimitGuard)
  removeSource(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('sourceId') sourceId: string, @Query() query: unknown) {
    return this.signals.removeSource(actor, id, sourceId, query);
  }

  @Get('signals')
  list(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.signals.list(actor, id, query);
  }

  @Post('signals')
  async create(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { created, signal } = await this.signals.create(actor, id, body);
    response.status(created ? 201 : 200);
    return signal;
  }

  @Get('signals/:signalId')
  get(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('signalId') signalId: string) {
    return this.signals.get(actor, id, signalId);
  }

  @Put('signals/:signalId/state')
  state(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('signalId') signalId: string, @Body() body: unknown) {
    return this.signals.setState(actor, id, signalId, body);
  }

  @Post('signals/:signalId/convert')
  async convert(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Param('signalId') signalId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { created, company } = await this.signals.convert(actor, id, signalId, body);
    response.status(created ? 201 : 200);
    return company;
  }

  @Patch('signals/:signalId')
  @UseGuards(TokenRateLimitGuard)
  correct(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('signalId') signalId: string, @Body() body: unknown) {
    return this.signals.correct(actor, id, signalId, body);
  }

  @Delete('signals/:signalId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  remove(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('signalId') signalId: string) {
    return this.signals.remove(actor, id, signalId);
  }

  @Get('companies')
  companies(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.signals.listCompanies(actor, id, query);
  }

  @Get('companies/:companyId')
  company(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string) {
    return this.signals.getCompany(actor, id, companyId);
  }

  @Patch('companies/:companyId')
  @UseGuards(TokenRateLimitGuard)
  correctCompany(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string, @Body() body: unknown) {
    return this.signals.correctCompany(actor, id, companyId, body);
  }

  @Delete('companies/:companyId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  removeCompany(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('companyId') companyId: string) {
    return this.signals.removeCompany(actor, id, companyId);
  }

  @Get('retention')
  retention(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.signals.retention(actor, id);
  }

  @Put('retention')
  @UseGuards(TokenRateLimitGuard)
  setRetention(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.signals.setRetention(actor, id, body);
  }
}
