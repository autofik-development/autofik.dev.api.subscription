import type { Request } from 'express';
import { buildAppHeaderContext } from '../../../src/graphql/context/app-header-context';

const makeReq = (
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string,
): Request =>
  ({
    headers,
    socket: { remoteAddress },
  }) as unknown as Request;

describe('buildAppHeaderContext', () => {
  it('extracts gateway headers and parses user-context JSON', () => {
    const ctx = buildAppHeaderContext(
      makeReq({
        'service-code': 'autofik-billing',
        'user-context': JSON.stringify({
          user: { uuid: 'u-1', role: 'MECHANIC', otpVerify: true },
        }),
        'user-agent': 'AutofikApp/1.0',
        'x-forwarded-for': '203.0.113.10',
        authorization: 'Bearer jwt-token',
      }),
    );

    expect(ctx).toEqual({
      serviceCode: 'autofik-billing',
      userContext: {
        user: { uuid: 'u-1', role: 'MECHANIC', otpVerify: true },
      },
      userAgent: 'AutofikApp/1.0',
      ipAddress: '203.0.113.10',
      authorization: 'Bearer jwt-token',
    });
  });

  it('uses first value for array headers and falls back to socket.remoteAddress', () => {
    const ctx = buildAppHeaderContext(
      makeReq(
        {
          'service-code': ['svc-a', 'svc-b'],
          'user-context': [
            '{"user":{"uuid":"first"}}',
            '{"user":{"uuid":"second"}}',
          ],
        },
        '127.0.0.1',
      ),
    );

    expect(ctx.serviceCode).toBe('svc-a');
    expect(ctx.userContext).toEqual({ user: { uuid: 'first' } });
    expect(ctx.ipAddress).toBe('127.0.0.1');
  });

  it('returns undefined userContext when header is missing or malformed JSON', () => {
    expect(buildAppHeaderContext(makeReq({})).userContext).toBeUndefined();
    expect(
      buildAppHeaderContext(makeReq({ 'user-context': '{broken json' }))
        .userContext,
    ).toBeUndefined();
  });
});
