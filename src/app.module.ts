import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { JobConfigService } from './config/job-config.service';
import { LioApplyHomeService } from './config/lioapply-home.service';
import { ApplicationsController } from './controllers/applications.controller';
import { HandoffController } from './controllers/handoff.controller';
import { ApplicationRepository } from './repositories/application.repository';
import { JobHistoryRepository } from './repositories/job-history.repository';
import { AgentLlmService } from './services/agent/agent-llm.service';
import { LioAgentService } from './services/agent/lio-agent.service';
import { ApplicationTrackingService } from './services/applications/application-tracking.service';
import { EmailSyncService } from './services/applications/email-sync.service';
import { BrowserHandoffService } from './services/browser/browser-handoff.service';
import { HandoffTunnelService } from './services/browser/handoff-tunnel.service';
import { StagehandBrowserService } from './services/browser/stagehand-browser.service';
import { ClassifierService } from './services/classifier/classifier.service';
import {
  CLASSIFIER_PROVIDERS,
  createProviders,
} from './services/classifier/providers';
import { CvConfigService } from './services/cv/cv-config.service';
import { CvLlmService } from './services/cv/cv-llm.service';
import { CvOptimizationService } from './services/cv/cv-optimization.service';
import { JobPageMetadataService } from './services/cv/job-page-metadata.service';
import { TypstCompilerService } from './services/cv/typst-compiler.service';
import { TypstTemplateService } from './services/cv/typst-template.service';
import { LioMcpService } from './services/mcp/lio-mcp.service';
import { AgentSchedulerService } from './services/scheduler/agent-scheduler.service';
import { JobDigestFormatter } from './services/task-service/job-digest.formatter';
import { TaskService } from './services/task-service/task-service.service';
import { WhatsappCommandService } from './services/whatsapp-service/whatsapp-command.service';
import { WhatsappService } from './services/whatsapp-service/whatsapp-service.service';
import { JobDeduplicationService } from './utils/deduplication';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ScheduleModule.forRoot()],
  controllers: [AppController, ApplicationsController, HandoffController],
  providers: [
    AppService,
    JobConfigService,
    JobDeduplicationService,
    {
      provide: CLASSIFIER_PROVIDERS,
      useFactory: (jobConfigService: JobConfigService) => {
        try {
          if (!jobConfigService.getConfig()) {
            jobConfigService.loadConfig();
          }
          return createProviders(jobConfigService.getConfig()?.providers);
        } catch {
          return createProviders();
        }
      },
      inject: [JobConfigService],
    },
    {
      provide: ClassifierService,
      useFactory: (
        jobConfigService: JobConfigService,
        providers: ReturnType<typeof createProviders>,
        homeService: LioApplyHomeService,
      ) => {
        const service = new ClassifierService(
          jobConfigService,
          providers,
          homeService,
        );
        service.initializeProvider();
        return service;
      },
      inject: [JobConfigService, CLASSIFIER_PROVIDERS, LioApplyHomeService],
    },
    JobDigestFormatter,
    CvConfigService,
    CvLlmService,
    TypstTemplateService,
    TypstCompilerService,
    CvOptimizationService,
    JobPageMetadataService,
    WhatsappService,
    WhatsappCommandService,
    TaskService,
    JobHistoryRepository,
    ApplicationRepository,
    ApplicationTrackingService,
    EmailSyncService,
    LioApplyHomeService,
    HandoffTunnelService,
    BrowserHandoffService,
    StagehandBrowserService,
    AgentLlmService,
    LioAgentService,
    LioMcpService,
    AgentSchedulerService,
  ],
})
export class AppModule {}
