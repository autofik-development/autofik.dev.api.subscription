import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  ADMIN_TOKEN_HEADER,
  AdminTokenMiddleware,
} from '../../../src/middleware/admin-token.middleware';

describe('AdminTokenMiddleware', () => {
  const originalToken = process.env.MICROSERVICE_ADMIN_TOKEN;
  const middleware = new AdminTokenMiddleware();

  const createRes = () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    return { res: { status } as unknown as Response, status, json };
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.MICROSERVICE_ADMIN_TOKEN = 'super-secret-admin-token';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalToken === undefined) {
      delete process.env.MICROSERVICE_ADMIN_TOKEN;
    } else {
      process.env.MICROSERVICE_ADMIN_TOKEN = originalToken;
    }
  });

  it('calls next() when microservice_admin_token matches (trimmed or array)', () => {
    const next: NextFunction = jest.fn();
    const { res } = createRes();

    middleware.use(
      {
        method: 'GET',
        originalUrl: '/admin/subscriptions',
        headers: { [ADMIN_TOKEN_HEADER]: '  super-secret-admin-token  ' },
      } as unknown as Request,
      res,
      next,
    );

    middleware.use(
      {
        method: 'GET',
        originalUrl: '/admin/subscriptions',
        headers: {
          [ADMIN_TOKEN_HEADER]: ['super-secret-admin-token', 'other'],
        },
      } as unknown as Request,
      res,
      next,
    );

    expect(next).toHaveBeenCalledTimes(2);
  });

  it('returns 401 when MICROSERVICE_ADMIN_TOKEN is unset or empty', () => {
    delete process.env.MICROSERVICE_ADMIN_TOKEN;
    const { res, status, json } = createRes();
    const next: NextFunction = jest.fn();

    middleware.use(
      {
        method: 'GET',
        originalUrl: '/admin/subscriptions',
        headers: { [ADMIN_TOKEN_HEADER]: 'anything' },
      } as unknown as Request,
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'Admin access is not configured',
      code: 'UNAUTHORIZED',
      data: null,
    });
  });

  it.each([
    undefined,
    '',
    'wrong-token',
    'super-secret-admin-token!',
    'super-secret-admin-tokeN',
  ])('returns 401 for missing or mismatched token %p', (token) => {
    const { res, status, json } = createRes();
    const next: NextFunction = jest.fn();

    middleware.use(
      {
        method: 'POST',
        originalUrl: '/admin/subscriptions/1/approve',
        headers: token === undefined ? {} : { [ADMIN_TOKEN_HEADER]: token },
      } as unknown as Request,
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'Invalid or missing microservice_admin_token',
      code: 'UNAUTHORIZED',
      data: null,
    });
  });
});
