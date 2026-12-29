import { Module } from '@nestjs/common';

import { OrganizationsModule } from '../organizations/organizations.module';
import { SessionsModule } from '../sessions/sessions.module';

import { ConnectController } from './connect.controller';
import { ConnectService } from './connect.service';

@Module({
  imports: [OrganizationsModule, SessionsModule],
  controllers: [ConnectController],
  providers: [ConnectService],
})
export class ConnectModule {}
