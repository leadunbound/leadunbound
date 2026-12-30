import { Controller, Get, Header, Inject, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ActivityService } from './activity-service.js';
import { CurrentActor, SessionGuard, type Actor } from './http.js';
import { download } from './download.js';

/** Read only: the feed is derived from records that other routes write. */
@Controller('api/v1/workspaces/:id/activity')
@UseGuards(SessionGuard)
export class ActivityController {
  constructor(@Inject(ActivityService) private readonly activity: ActivityService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.activity.list(actor, id, query);
  }

  @Get('report')
  report(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.activity.report(actor, id, query);
  }

  @Get('export')
  @Header('content-type', 'text/csv; charset=utf-8')
  async export(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return download(response, 'activity', await this.activity.export(actor, id, query));
  }
}
