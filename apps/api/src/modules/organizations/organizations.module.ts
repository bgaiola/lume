import { Module } from '@nestjs/common';

import { EmailModule } from '../../common/email/email.module';
import { AuthModule } from '../auth/auth.module';
import { SessionsModule } from '../sessions/sessions.module';

import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';
import { InvitationsController, ReceivedInvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { TeamService } from './team.service';

@Module({
  imports: [AuthModule, EmailModule, SessionsModule],
  controllers: [
    OrganizationsController,
    MembersController,
    InvitationsController,
    ReceivedInvitationsController,
    ApiKeysController,
  ],
  providers: [
    ApiKeysService,
    InvitationsService,
    MembersService,
    OrganizationsService,
    TeamService,
  ],
  exports: [ApiKeysService],
})
export class OrganizationsModule {}
