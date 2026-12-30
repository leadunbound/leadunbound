import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { QualificationService } from './qualification-service.js';

@Controller('api/v1/workspaces/:id/leads/:leadId/qualifications')
@UseGuards(SessionGuard)
export class QualificationController {
  constructor(@Inject(QualificationService) private readonly qualifications: QualificationService) {}

  @Post()
  @HttpCode(202)
  @UseGuards(TokenRateLimitGuard)
  request(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('leadId') leadId: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    return this.qualifications.request(actor, id, leadId, key, body);
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('leadId') leadId: string) {
    return this.qualifications.list(actor, id, leadId);
  }
}
