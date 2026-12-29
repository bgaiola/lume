import { Module } from '@nestjs/common';

import { SignalingModule } from '../../common/signaling/signaling.module';
import { AuthModule } from '../auth/auth.module';

import { IceServersService } from './ice-servers.service';
import { SessionAccessService } from './session-access.service';
import { SessionEndingService } from './session-ending.service';
import { SessionEventsService } from './session-events.service';
import { SessionHandoverService } from './session-handover.service';
import { SessionHistoryService } from './session-history.service';
import { SessionSweeper } from './session-sweeper.service';
import { SessionTokensService } from './session-tokens.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  imports: [AuthModule, SignalingModule],
  controllers: [SessionsController],
  providers: [
    IceServersService,
    SessionAccessService,
    SessionEndingService,
    SessionEventsService,
    SessionHandoverService,
    SessionHistoryService,
    SessionSweeper,
    SessionTokensService,
    SessionsService,
  ],
  exports: [SessionEndingService, SessionHistoryService, SessionTokensService, SessionsService],
})
export class SessionsModule {}
