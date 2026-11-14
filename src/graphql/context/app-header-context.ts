import type { Request } from 'express';

export interface UserContext {
  user?: {
    uuid?: string;
    userId?: string;
    role?: string;
    deviceId?: string;
    otpVerify?: boolean;
    profileVerify?: boolean;
    TokenStatus?: string;
    isLogout?: boolean;
  };
}

export interface AppHeaderContext {
  serviceCode?: string;
  userContext?: UserContext;
  userAgent?: string;
  ipAddress?: string;
  authorization?: string;
}

/**
 * Reads the request context the billing gateway attaches to every request it
 * proxies here for a verified caller - most importantly userContext, which
 * carries the identity the gateway already verified against SSO:
 *
 *   {"user":{"uuid":"<account uuid>","userId":"<8-digit id, when SSO has one>",
 *    "role":"user","deviceId":"<when known>","otpVerify":true,
 *    "profileVerify":true,"TokenStatus":"success","isLogout":false}}
 *
 * (userContextUser in the gateway's internal/routes/proxy.go - TokenStatus
 * has a capital T). The public plan routes and /health carry no userContext.
 * This is the only place userId/role are ever read from; nothing here ever
 * looks at the request body.
 */
export const buildAppHeaderContext = (req: Request): AppHeaderContext => {
  return {
    serviceCode: headerValue(req.headers['service-code']),
    userContext: parseJsonHeader<UserContext>(req.headers['user-context']),
    userAgent: headerValue(req.headers['user-agent']),
    ipAddress:
      headerValue(req.headers['x-forwarded-for']) ?? req.socket?.remoteAddress,
    authorization: headerValue(req.headers['authorization']),
  };
};

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseJsonHeader<T>(
  value: string | string[] | undefined,
): T | undefined {
  const raw = headerValue(value);
  if (!raw) {
    return undefined;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
