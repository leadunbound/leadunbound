import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { KnowledgeService } from './knowledge-service.js';

@Controller('api/v1/workspaces/:id/business-profile')
@UseGuards(SessionGuard)
export class KnowledgeController {
  constructor(@Inject(KnowledgeService) private readonly knowledge: KnowledgeService) {}

  @Get()
  read(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.knowledge.read(actor, id);
  }

  @Patch()
  change(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.knowledge.change(actor, id, body);
  }

  @Post('analyze')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  analyze(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.knowledge.analyze(actor, id, body);
  }
}
