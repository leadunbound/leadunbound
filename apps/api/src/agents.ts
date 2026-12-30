import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AgentsService } from './agent-service.js';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

// Starting and resuming make requests to a source, so they are rate limited; pausing never is.
@Controller('api/v1/workspaces/:id/agents')
@UseGuards(SessionGuard)
export class AgentsController {
  constructor(@Inject(AgentsService) private readonly agents: AgentsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.agents.list(actor, id);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.agents.create(actor, id, body);
  }

  @Get(':agentId')
  get(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string) {
    return this.agents.get(actor, id, agentId);
  }

  @Patch(':agentId')
  change(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string, @Body() body: unknown) {
    return this.agents.change(actor, id, agentId, body);
  }

  @Post(':agentId/run')
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  run(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string) {
    return this.agents.run(actor, id, agentId);
  }

  @Post(':agentId/pause')
  @HttpCode(200)
  pause(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string) {
    return this.agents.pause(actor, id, agentId);
  }

  @Post(':agentId/resume')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  resume(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('agentId') agentId: string, @Body() body: unknown) {
    return this.agents.resume(actor, id, agentId, body);
  }
}
