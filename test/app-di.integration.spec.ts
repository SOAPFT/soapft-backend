import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request = require('supertest');
import { DataSource } from 'typeorm';
import { ulid } from 'ulid';
import { AppModule } from '../src/app.module';
import { AuthModule } from '../src/auth/auth.module';
import { ChatRoom } from '../src/entities/chat-room.entity';
import { Notification } from '../src/entities/notification.entity';
import { Post } from '../src/entities/post.entity';
import { User } from '../src/entities/user.entity';
import { UsersModule } from '../src/modules/users/users.module';
import { UsersService } from '../src/modules/users/users.service';
import { NotificationType } from '../src/types/notification.enum';
import { SocialProvider } from '../src/types/social-provider.enum';
import { UserStatusType } from '../src/types/user-status.enum';

jest.mock('../config/orm.config', () => ({
  __esModule: true,
  default: () => ({
    type: 'postgres',
    url: process.env.APP_DI_TEST_DATABASE_URL,
    schema: process.env.APP_DI_TEST_SCHEMA,
    entities: [resolve(__dirname, '../src/**/*.entity.ts')],
    synchronize: true,
    retryAttempts: 1,
  }),
}));

const databaseUrl = process.env.APP_DI_TEST_DATABASE_URL;
const describeWithPostgres = databaseUrl ? describe : describe.skip;
const accessSecret = 'app-di-suite-access-secret';

describeWithPostgres('AppModule with PostgreSQL', () => {
  let admin: DataSource;
  let app: INestApplication;
  let testingModule: TestingModule;
  let dataSource: DataSource;
  let schema: string;

  beforeAll(async () => {
    const url = new URL(databaseUrl);
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    ) {
      throw new Error(
        'APP_DI_TEST_DATABASE_URL must target a local *_test database',
      );
    }

    admin = await new DataSource({
      type: 'postgres',
      url: databaseUrl,
    }).initialize();
    schema = `di_${randomUUID().replace(/-/g, '')}`;
    await admin.query(`CREATE SCHEMA "${schema}"`);
    Object.assign(process.env, {
      APP_DI_TEST_SCHEMA: schema,
      JWT_ACCESS_TOKEN_SECRET: accessSecret,
      JWT_ACCESS_TOKEN_EXPIRES_IN: '5m',
      JWT_REFRESH_TOKEN_SECRET: 'app-di-suite-refresh-secret',
      JWT_REFRESH_TOKEN_EXPIRES_IN: '7d',
      APNS_KEY_PATH: '',
      APNS_KEY_ID: '',
      APNS_TEAM_ID: '',
    });

    testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      if (admin?.isInitialized) {
        try {
          if (schema) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        } finally {
          await admin.destroy();
        }
      }
    }
  });

  const bearerFor = (userUuid: string, expiresIn = 300) =>
    `Bearer ${new JwtService().sign(
      { userUuid },
      { secret: accessSecret, expiresIn },
    )}`;

  async function createUser() {
    const userUuid = ulid();
    return dataSource.getRepository(User).save({
      userUuid,
      nickname: userUuid,
      socialNickname: userUuid,
      socialProvider: SocialProvider.KAKAO,
      birthDate: new Date('1995-01-01'),
      coins: 100,
      status: UserStatusType.ACTIVE,
      isPushEnabled: false,
    });
  }

  it('initializes AppModule, serves health, and exposes distinct scoped UsersService instances', async () => {
    const health = await request(app.getHttpServer())
      .get('/api/health')
      .expect(200);
    expect(health.body.status).toBe('ok');
    const authUsers = testingModule
      .select(AuthModule)
      .get(UsersService, { strict: true });
    const users = testingModule
      .select(UsersModule)
      .get(UsersService, { strict: true });
    expect(authUsers).toBeInstanceOf(UsersService);
    expect(users).toBeInstanceOf(UsersService);
    expect(authUsers).not.toBe(users);
  });

  it('creates a challenge chat room and syncs membership on join and leave', async () => {
    const owner = await createUser();
    const member = await createUser();
    const rooms = dataSource.getRepository(ChatRoom);
    const created = await request(app.getHttpServer())
      .post('/api/challenge')
      .set('Authorization', bearerFor(owner.userUuid))
      .send({
        title: 'App DI challenge',
        type: 'NORMAL',
        introduce: 'Test challenge',
        start_date: new Date(Date.now() + 7 * 86400000).toISOString(),
        end_date: new Date(Date.now() + 21 * 86400000).toISOString(),
        goal: 3,
        start_age: 18,
        end_age: 80,
        gender: 'NONE',
        max_member: 5,
        coin_amount: 5,
      })
      .expect(201);
    const { challengeUuid } = created.body;
    expect(challengeUuid).toEqual(expect.any(String));
    const room = () => rooms.findOneByOrFail({ challengeUuid });
    expect((await room()).participantUuids).toEqual([owner.userUuid]);

    const authorization = bearerFor(member.userUuid);
    await request(app.getHttpServer())
      .post(`/api/challenge/${challengeUuid}/join`)
      .set('Authorization', authorization)
      .expect(201);
    expect((await room()).participantUuids).toEqual([
      owner.userUuid,
      member.userUuid,
    ]);

    const left = await request(app.getHttpServer())
      .delete(`/api/challenge/${challengeUuid}/leave`)
      .set('Authorization', authorization)
      .expect(200);
    expect(left.body).toMatchObject({ refundedCoins: 5, currentCoin: 100 });
    expect((await room()).participantUuids).toEqual([owner.userUuid]);
  });

  it('notifies the other post owner only and returns like and comment counts', async () => {
    const owner = await createUser();
    const actor = await createUser();
    const challengeUuid = ulid();
    const posts = dataSource.getRepository(Post);
    const [otherPost, ownPost] = await posts.save(
      [owner, actor].map(({ userUuid }) => ({
        userUuid,
        postUuid: ulid(),
        challengeUuid,
        imageUrl: [],
      })),
    );
    const authorization = bearerFor(actor.userUuid);
    const server = app.getHttpServer();

    for (const post of [otherPost, ownPost]) {
      await request(server)
        .post(`/api/like/${post.postUuid}`)
        .set('Authorization', authorization)
        .expect(201);
    }

    const notifications = await dataSource.getRepository(Notification).findBy({
      senderUuid: actor.userUuid,
      type: NotificationType.POST_LIKE,
    });
    expect(
      notifications.map(({ recipientUuid, data }) => ({
        recipientUuid,
        postUuid: data.postUuid,
      })),
    ).toEqual([
      { recipientUuid: owner.userUuid, postUuid: otherPost.postUuid },
    ]);

    await request(server)
      .post('/api/comment')
      .set('Authorization', authorization)
      .send({ postUuid: otherPost.postUuid, content: 'DI smoke test' })
      .expect(201);
    const results = await request(server)
      .get(`/api/post/challenge/${challengeUuid}`)
      .set('Authorization', authorization)
      .expect(200);
    expect(results.body.posts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          postUuid: otherPost.postUuid,
          likeCount: 1,
          commentCount: 1,
        }),
        expect.objectContaining({
          postUuid: ownPost.postUuid,
          likeCount: 1,
          commentCount: 0,
        }),
      ]),
    );
  });

  it('logs in via Kakao and checks valid, missing, and expired JWTs on a protected route', async () => {
    const kakao = jest.spyOn(axios, 'get').mockResolvedValueOnce({
      data: {
        id: 'app-di-kakao',
        kakao_account: { profile: { nickname: 'Kakao fixture' } },
      },
    });
    const server = app.getHttpServer();
    try {
      const login = await request(server)
        .post('/api/auth/kakao')
        .send({ accessToken: 'kakao-fixture-token' })
        .expect(201);
      expect(kakao).toHaveBeenCalledWith('https://kapi.kakao.com/v2/user/me', {
        headers: { Authorization: 'Bearer kakao-fixture-token' },
      });
      const user = await dataSource.getRepository(User).findOneByOrFail({
        socialId: 'app-di-kakao',
      });
      const userInfo = '/api/user/userInfo';
      await request(server)
        .get(userInfo)
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);
      await request(server).get(userInfo).expect(401);
      await request(server)
        .get(userInfo)
        .set('Authorization', bearerFor(user.userUuid, -60))
        .expect(401);
    } finally {
      kakao.mockRestore();
    }
  });
});
