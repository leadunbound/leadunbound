import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { SuppressionsService } from './suppression-service.js';

@Controller('api/v1/workspaces/:id/suppressions')
@UseGuards(SessionGuard)
export class SuppressionsController {
  constructor(@Inject(SuppressionsService) private readonly suppressions: SuppressionsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.suppressions.list(actor, id, query);
  }

  @Post()
  @UseGuards(TokenRateLimitGuard)
  add(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.suppressions.add(actor, id, body);
  }

  @Delete(':entryId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  remove(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('entryId') entryId: string) {
    return this.suppressions.remove(actor, id, entryId);
  }
}
