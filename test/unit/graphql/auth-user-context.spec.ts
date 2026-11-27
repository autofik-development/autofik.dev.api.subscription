import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Request } from 'express';
import type { CurrentUserDto } from '../../../src/dto';
import {
  AdminId,
  AuthUser,
  ServiceCode,
} from '../../../src/graphql/context/auth-user-context';

@Controller('ctx-test')
class ContextTestController {
  @Get('user')
  getUser(@AuthUser() user?: CurrentUserDto) {
    return { user: user ?? null };
  }

  @Get('admin')
  getAdmin(@AdminId() adminId?: string) {
    return { adminId: adminId ?? null };
  }

  @Get('service-code')
  getServiceCode(@ServiceCode() code?: string) {
    return { serviceCode: code ?? null };
  }
}

describe('auth-user-context param decorators', () => {
  it('extracts currentUser, currentAdminId, and service-code from HTTP requests', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ContextTestController],
    }).compile();
    const app = moduleRef.createNestApplication();
    app.use((req: Request, _res: unknown, next: () => void) => {
      if (req.headers['x-inject-user'] === '1') {
        req.currentUser = { id: 'u-1', role: 'MECHANIC', userId: '42' };
      }
      if (req.headers['x-inject-admin'] === '1') {
        req.currentAdminId = 'admin-1';
      }
      next();
    });
    await app.init();

    const server = app.getHttpServer() as Parameters<typeof request>[0];

    await request(server)
      .get('/ctx-test/user')
      .set('x-inject-user', '1')
      .expect(200, {
        user: { id: 'u-1', role: 'MECHANIC', userId: '42' },
      });

    await request(server).get('/ctx-test/user').expect(200, { user: null });

    await request(server)
      .get('/ctx-test/admin')
      .set('x-inject-admin', '1')
      .expect(200, { adminId: 'admin-1' });

    await request(server)
      .get('/ctx-test/service-code')
      .set('service-code', 'autofik-sub')
      .expect(200, { serviceCode: 'autofik-sub' });

    await app.close();
  });
});
