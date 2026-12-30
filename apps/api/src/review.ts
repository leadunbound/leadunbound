import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';
import { ReviewService } from './review-service.js';

@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class ReviewController {
  constructor(@Inject(ReviewService) private readonly reviews: ReviewService) {}

  @Get('review')
  queue(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.reviews.queue(actor, id, query);
  }

  @Post('leads/:leadId/review')
  @HttpCode(200)
  @UseGuards(TokenRateLimitGuard)
  decide(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('leadId') leadId: string, @Body() body: unknown) {
    return this.reviews.decide(actor, id, leadId, body);
  }
}
