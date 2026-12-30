import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ContactsService } from './contact-service.js';
import { CsvService } from './csv-service.js';
import { CurrentActor, SessionGuard, TokenRateLimitGuard, type Actor } from './http.js';

// Writes and exports of personal data are rate limited.
@Controller('api/v1/workspaces/:id')
@UseGuards(SessionGuard)
export class ContactsController {
  constructor(
    @Inject(ContactsService) private readonly contacts: ContactsService,
    @Inject(CsvService) private readonly csv: CsvService,
  ) {}

  @Get('contacts')
  list(@CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.contacts.list(actor, id, query);
  }

  @Post('contacts')
  @UseGuards(TokenRateLimitGuard)
  async create(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { created, contact } = await this.contacts.create(actor, id, body);
    response.status(created ? 201 : 200);
    return contact;
  }

  @Post('contacts/import')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @UseGuards(TokenRateLimitGuard)
  import(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.csv.import(actor, id, body);
  }

  // Declared before contacts/:contactId, which would otherwise take the path.
  @Get('contacts/export')
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="contacts.csv"')
  @Header('cache-control', 'no-store')
  @UseGuards(TokenRateLimitGuard)
  exportAll(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.csv.export(actor, id);
  }

  @Get('contacts/:contactId')
  get(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.contacts.get(actor, id, contactId);
  }

  @Patch('contacts/:contactId')
  @UseGuards(TokenRateLimitGuard)
  correct(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string, @Body() body: unknown) {
    return this.contacts.correct(actor, id, contactId, body);
  }

  @Delete('contacts/:contactId')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  remove(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.contacts.remove(actor, id, contactId);
  }

  @Get('contacts/:contactId/export')
  @Header('content-disposition', 'attachment; filename="contact.json"')
  @Header('cache-control', 'no-store')
  @UseGuards(TokenRateLimitGuard)
  export(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.contacts.export(actor, id, contactId);
  }

  @Post('contacts/:contactId/erasure')
  @HttpCode(204)
  @UseGuards(TokenRateLimitGuard)
  erase(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('contactId') contactId: string) {
    return this.contacts.erase(actor, id, contactId);
  }

  @Get('lists')
  lists(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.contacts.lists(actor, id);
  }

  @Post('lists')
  @UseGuards(TokenRateLimitGuard)
  createList(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown) {
    return this.contacts.createList(actor, id, body);
  }

  @Put('lists/:listId/members/:contactId')
  @HttpCode(204)
  addMember(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('listId') listId: string, @Param('contactId') contactId: string) {
    return this.contacts.setMember(actor, id, listId, contactId, true);
  }

  @Delete('lists/:listId/members/:contactId')
  @HttpCode(204)
  removeMember(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('listId') listId: string, @Param('contactId') contactId: string) {
    return this.contacts.setMember(actor, id, listId, contactId, false);
  }
}
