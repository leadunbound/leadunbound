import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { PreviewsService } from './preview-service.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class PreviewsController {
  constructor(@Inject(PreviewsService) private readonly previews: PreviewsService) {}

  @Post('agents/:agentId/previews')
  @UseGuards(TokenRateLimitGuard)
  create(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string) {
    return this.previews.create(actor, id, agentId);
  }

  @Get('agents/:agentId/previews/:previewId')
  get(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string, @Param('previewId') previewId: string) {
    return this.previews.get(actor, id, agentId, previewId);
  }

  @Post('agents/:agentId/previews/:previewId/accept')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  accept(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string, @Param('previewId') previewId: string, @Body() body: unknown) {
    return this.previews.accept(actor, id, agentId, previewId, body);
  }

  @Post('leads/:leadId/feedback')
  @HttpCode(200)
  feedback(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('leadId') leadId: string, @Body() body: unknown) {
    return this.previews.feedback(actor, id, leadId, body);
  }
}
