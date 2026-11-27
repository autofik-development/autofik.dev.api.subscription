import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { MicroserviceTokenSdk } from '../../../src/graphql/context/microservice-token-sdk';

const makeReq = (userContext: unknown): Request =>
  ({
    headers: {
      'user-context':
        typeof userContext === 'string'
          ? userContext
          : userContext === undefined
            ? undefined
            : JSON.stringify(userContext),
    },
    socket: {},
  }) as unknown as Request;

const validUser = (overrides: Record<string, unknown> = {}) => ({
  user: {
    uuid: '11111111-1111-4111-8111-111111111111',
    userId: '37091571',
    role: 'user',
    otpVerify: true,
    profileVerify: true,
    TokenStatus: 'success',
    isLogout: false,
    ...overrides,
  },
});

describe('MicroserviceTokenSdk', () => {
  const sdk = new MicroserviceTokenSdk();

  describe('resolveCurrentUser', () => {
    it('resolves a verified user and preserves the SSO role (only trimmed)', () => {
      expect(sdk.resolveCurrentUser(makeReq(validUser()))).toEqual({
        id: '11111111-1111-4111-8111-111111111111',
        userId: '37091571',
        role: 'user',
      });

      expect(
        sdk.resolveCurrentUser(
          makeReq(validUser({ role: '  single-garage  ' })),
        ).role,
      ).toBe('single-garage');
    });

    it('accepts profileVerify=false only when requireProfileVerify is false', () => {
      const req = makeReq(validUser({ profileVerify: false }));
      expect(() => sdk.resolveCurrentUser(req)).toThrow(ForbiddenException);
      expect(
        sdk.resolveCurrentUser(req, { requireProfileVerify: false }),
      ).toEqual({
        id: '11111111-1111-4111-8111-111111111111',
        userId: '37091571',
        role: 'user',
      });
    });

    it.each([
      undefined,
      '',
      'not-json',
      {},
      { user: null },
      validUser({ uuid: '' }),
      validUser({ uuid: '   ' }),
      validUser({ uuid: 123 }),
      validUser({ uuid: { $ne: null } }),
      validUser({ TokenStatus: 123 }),
      validUser({ TokenStatus: {} }),
    ])('rejects missing or malformed claims %p with 401', (ctx) => {
      expect(() => sdk.resolveCurrentUser(makeReq(ctx))).toThrow(
        UnauthorizedException,
      );
    });

    it.each([
      { isLogout: true },
      { TokenStatus: 'unauth' },
      { TokenStatus: 'EXPIRED' },
      { TokenStatus: 'failed' },
    ])('rejects inactive session %p with 401', (overrides) => {
      expect(() =>
        sdk.resolveCurrentUser(makeReq(validUser(overrides))),
      ).toThrow(UnauthorizedException);
    });

    it('rejects unverified OTP or unverified profile with 403', () => {
      expect(() =>
        sdk.resolveCurrentUser(makeReq(validUser({ otpVerify: false }))),
      ).toThrow(ForbiddenException);
      expect(() =>
        sdk.resolveCurrentUser(makeReq(validUser({ profileVerify: false }))),
      ).toThrow(ForbiddenException);
    });

    it.each(['admin', 'ADMIN', 'shop-owner', '', 42, { $ne: null }])(
      'rejects non-subscriber role %p with 403',
      (role) => {
        expect(() =>
          sdk.resolveCurrentUser(makeReq(validUser({ role }))),
        ).toThrow(ForbiddenException);
      },
    );
  });

  describe('resolveAdminId', () => {
    it('returns uuid when user has verified ADMIN role', () => {
      expect(
        sdk.resolveAdminId(makeReq(validUser({ role: '  admin  ' }))),
      ).toBe('11111111-1111-4111-8111-111111111111');
    });

    it('rejects non-admin roles with ForbiddenException', () => {
      expect(() =>
        sdk.resolveAdminId(makeReq(validUser({ role: 'MECHANIC' }))),
      ).toThrow(ForbiddenException);
      expect(() =>
        sdk.resolveAdminId(makeReq(validUser({ role: 123 }))),
      ).toThrow(ForbiddenException);
    });
  });
});
