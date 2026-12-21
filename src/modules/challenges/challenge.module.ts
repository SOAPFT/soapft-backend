import { Module } from '@nestjs/common';
import { ChallengeController } from './challenge.controller';
import { Challenge } from '@/entities/challenge.entity';
import { User } from '@/entities/user.entity';
import { Post } from '@/entities/post.entity';
import { MissionParticipation } from '@/entities/mission-participation.entity';
import { Mission } from '@/entities/mission.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChatModule } from '../chat/chat.module';
import { forwardRef } from '@nestjs/common';
import { ChallengeService } from './challenge.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Challenge,
      User,
      Post,
      MissionParticipation,
      Mission,
    ]),
    forwardRef(() => ChatModule),
    NotificationsModule,
  ],
  controllers: [ChallengeController],
  providers: [ChallengeService],
  exports: [ChallengeService],
})
export class ChallengeModule {}
