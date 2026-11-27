import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { MicroserviceTokenSdk } from '../../../src/graphql/context/microservice-token-sdk';
import {
  AdminAuthMiddleware,
  AuthMiddleware,
} from '../../../src/middleware/auth.middleware';

const createRes = () => {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return {
    res: { status } as unknown as Response,
    status,
    json,
  };
};

describe('AuthMiddleware & AdminAuthMiddleware', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('AuthMiddleware', () => {
    it('attaches currentUser and calls next() on success', () => {
      const resolveCurrentUser = jest.fn().mockReturnValue({
        id: 'u-1',
        role: 'MECHANIC',
      });
      const middleware = new AuthMiddleware({
        resolveCurrentUser,
      } as unknown as MicroserviceTokenSdk);

      const req = {
        method: 'GET',
        baseUrl: '/subscriptions',
        path: '/me',
        originalUrl: '/subscriptions/me',
        headers: {},
      } as unknown as Request;
      const { res } = createRes();
      const next: NextFunction = jest.fn();

      middleware.use(req, res, next);

      expect(resolveCurrentUser).toHaveBeenCalledWith(req, {
        requireProfileVerify: true,
      });
      expect(req.currentUser).toEqual({ id: 'u-1', role: 'MECHANIC' });
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('relaxes requireProfileVerify only for POST /subscriptions', () => {
      const resolveCurrentUser = jest.fn().mockReturnValue({
        id: 'u-1',
        role: 'user',
      });
      const middleware = new AuthMiddleware({
        resolveCurrentUser,
      } as unknown as MicroserviceTokenSdk);
      const { res } = createRes();
      const next: NextFunction = jest.fn();

      const postCreateReq = {
        method: 'POST',
        baseUrl: '/subscriptions',
        path: '/',
        originalUrl: '/subscriptions',
        headers: {},
      } as unknown as Request;
      middleware.use(postCreateReq, res, next);
      expect(resolveCurrentUser).toHaveBeenLastCalledWith(postCreateReq, {
        requireProfileVerify: false,
      });

      const postPaymentReq = {
        method: 'POST',
        baseUrl: '/subscriptions',
        path: '/123/payment',
        originalUrl: '/subscriptions/123/payment',
        headers: {},
      } as unknown as Request;
      middleware.use(postPaymentReq, res, next);
      expect(resolveCurrentUser).toHaveBeenLastCalledWith(postPaymentReq, {
        requireProfileVerify: true,
      });
    });

    it('formats HttpException and unexpected errors into standard JSON error response', () => {
      const resolveCurrentUser = jest
        .fn()
        .mockImplementationOnce(() => {
          throw new UnauthorizedException('Invalid context');
        })
        .mockImplementationOnce(() => {
          throw new Error('unexpected crash');
        });
      const middleware = new AuthMiddleware({
        resolveCurrentUser,
      } as unknown as MicroserviceTokenSdk);
      const req = {
        method: 'GET',
        originalUrl: '/subscriptions/me',
      } as unknown as Request;
      const next: NextFunction = jest.fn();

      const first = createRes();
      middleware.use(req, first.res, next);
      expect(first.status).toHaveBeenCalledWith(401);
      expect(first.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Invalid context',
        code: 'UNAUTHORIZED',
        data: null,
      });

      const second = createRes();
      middleware.use(req, second.res, next);
      expect(second.status).toHaveBeenCalledWith(500);
      expect(second.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Internal server error',
        code: 'INTERNAL_SERVER_ERROR',
        data: null,
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('AdminAuthMiddleware', () => {
    it('sets currentAdminId and calls next() when resolved', () => {
      const resolveAdminId = jest.fn().mockReturnValue('admin-uuid');
      const middleware = new AdminAuthMiddleware({
        resolveAdminId,
      } as unknown as MicroserviceTokenSdk);
      const req = { method: 'POST', originalUrl: '/admin/test' } as Request;
      const { res } = createRes();
      const next: NextFunction = jest.fn();

      middleware.use(req, res, next);

      expect(req.currentAdminId).toBe('admin-uuid');
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('rejects ForbiddenException or unexpected errors cleanly', () => {
      const resolveAdminId = jest
        .fn()
        .mockImplementationOnce(() => {
          throw new ForbiddenException('Admin role is required');
        })
        .mockImplementationOnce(() => {
          throw new Error('boom');
        });
      const middleware = new AdminAuthMiddleware({
        resolveAdminId,
      } as unknown as MicroserviceTokenSdk);
      const req = {
        method: 'GET',
        originalUrl: '/admin/subscriptions',
      } as Request;
      const next: NextFunction = jest.fn();

      const first = createRes();
      middleware.use(req, first.res, next);
      expect(first.status).toHaveBeenCalledWith(403);
      expect(first.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Admin role is required',
        code: 'FORBIDDEN',
        data: null,
      });

      const second = createRes();
      middleware.use(req, second.res, next);
      expect(second.status).toHaveBeenCalledWith(500);
      expect(second.json).toHaveBeenCalledWith({
        status: 'error',
        message: 'Internal server error',
        code: 'INTERNAL_SERVER_ERROR',
        data: null,
      });
    });
  });
});
