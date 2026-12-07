import { BadRequestException, Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, UseGuards, UsePipes } from '@nestjs/common';
import { CreateApplicationDto, UpdateApplicationDto } from '../interfaces/applications/application.interface';
import { renderApplicationBoardHtml } from '../services/applications/application-board.view';
import { ApplicationTrackingService } from '../services/applications/application-tracking.service';
import { EmailSyncService } from '../services/applications/email-sync.service';
import { ApiKeyAuthGuard, HttpValidationPipe } from '../utils/http-security';

const parseId = (raw: string): number => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('Parâmetro :id deve ser um inteiro positivo.');
  return id;
};

@Controller()
@UsePipes(new HttpValidationPipe())
export class ApplicationsController {
  constructor(
    private readonly tracking: ApplicationTrackingService,
    private readonly emailSync: EmailSyncService,
  ) {}

  @Get('board')
  @Header('Content-Type', 'text/html; charset=utf-8')
  getBoardHtml(): string {
    return renderApplicationBoardHtml();
  }

  @Get('applications')
  @UseGuards(ApiKeyAuthGuard)
  listApplications(@Query('status') status?: string, @Query('includeEvents') includeEvents?: string) {
    return this.tracking.listApplications({
      status: status?.trim() || undefined,
      includeEvents: includeEvents === 'true' || includeEvents === '1',
    });
  }

  @Get('applications/:id')
  @UseGuards(ApiKeyAuthGuard)
  getApplication(@Param('id') id: string) {
    return this.tracking.getApplication(parseId(id));
  }

  @Post('applications')
  @UseGuards(ApiKeyAuthGuard)
  createApplication(@Body() body: CreateApplicationDto) {
    return this.tracking.trackApplication({ ...body, source: 'manual' });
  }

  @Patch('applications/:id')
  @UseGuards(ApiKeyAuthGuard)
  updateApplication(@Param('id') id: string, @Body() body: UpdateApplicationDto) {
    return this.tracking.updateApplication(parseId(id), { ...body, source: 'manual' });
  }

  @Delete('applications/:id')
  @UseGuards(ApiKeyAuthGuard)
  deleteApplication(@Param('id') id: string) {
    return this.tracking.deleteApplication(parseId(id));
  }

  @Post('applications/sync-email')
  @UseGuards(ApiKeyAuthGuard)
  syncEmail() {
    return this.emailSync.syncInbox();
  }
}
