import { Module, forwardRef } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { User } from '@/entities/user.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Auth } from '@/entities/auth.entity';
import { Post } from '@/entities/post.entity';
import { AuthModule } from '@/auth/auth.module';
import { Friendship } from '@/entities/friendship.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Auth, Post, Friendship]),
    forwardRef(() => AuthModule),
  ],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
