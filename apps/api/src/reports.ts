import { Controller, Get, Header, Inject, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentActor, SessionGuard, type Actor } from './http.js';
import { download } from './download.js';
import { ReportsService } from './reports-service.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly service: ReportsService) {}

  @Get('analytics')
  analytics(@CurrentActor() actor: Actor, @Param('id') w: string, @Query() query: unknown) { return this.service.analytics(actor, w, query); }
  @Get('audit')
  audit(@CurrentActor() actor: Actor, @Param('id') w: string, @Query() query: unknown) { return this.service.audit(actor, w, query); }
  @Get('audit/export')
  @Header('content-type', 'text/csv; charset=utf-8')
  async export(@CurrentActor() actor: Actor, @Param('id') w: string, @Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return download(response, 'audit', await this.service.exportAudit(actor, w, query));
  }
}
