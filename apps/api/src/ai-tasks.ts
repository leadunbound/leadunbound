import { Controller, Delete, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { AiTaskService } from './ai-task-service.js';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

// Reads are not rate limited: the browser polls them.
@Controller('api/v1/workspaces/:id/ai/tasks/:taskId')
@UseGuards(SessionGuard)
export class AiTasksController {
  constructor(@Inject(AiTaskService) private readonly tasks: AiTaskService) {}

  @Get()
  read(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string) {
    return this.tasks.read(actor, id, taskId);
  }

  @Post('cancel')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  cancel(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string) {
    return this.tasks.cancel(actor, id, taskId);
  }

  @Post('output')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  takeOutput(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string) {
    return this.tasks.takeOutput(actor, id, taskId);
  }

  @Delete('content')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  deleteContent(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('taskId') taskId: string) {
    return this.tasks.deleteContent(actor, id, taskId);
  }
}
