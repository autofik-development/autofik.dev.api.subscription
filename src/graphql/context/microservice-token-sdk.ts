import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUserDto } from '../../dto';
import { UserRole } from '../../enum';
import { buildAppHeaderContext, type UserContext } from './app-header-context';

type VerifiedClaims = NonNullable<UserContext['user']> & { uuid: string };

const INVALID_TOKEN_STATUSES = ['unauth', 'expired', 'failed'];

/**
 * Resolves the caller's identity from the user-context header the gateway
 * sets on every request it proxies here, instead of accepting userId/role
 * from the client. The gateway only sets this header after its own
 * UserVerificationUnaryInterceptor has already verified the caller's bearer
 * token against SSO (session active, not logged out, otp verified), so a
 * present, well-formed header is trusted; a missing or malformed one means
 * either the gateway is misconfigured or a caller is bypassing it entirely.
 *
 * Which SSO endpoint the gateway asks decides what profileVerify means:
 * - POST /subscriptions: verify-token, which carries no profileVerify. The
 *   gateway then sends profileVerify: true, so a customer can subscribe
 *   before the profile is verified (requireProfileVerify: false here).
 * - every other route: verify-profile, where profileVerify must be true.
 *
 * role is SSO's, else "user" (mapped to CUSTOM below); TokenStatus is SSO's,
 * else "success". The customer gateway serves no admin routes and never
 * vouches for an admin: /admin/* is guarded by AdminTokenMiddleware instead.
 */
@Injectable()
export class MicroserviceTokenSdk {
  resolveCurrentUser(
    req: Request,
    options: { requireProfileVerify?: boolean } = {},
  ): CurrentUserDto {
    const user = this.verifiedClaims(req, options.requireProfileVerify ?? true);

    return {
      id: user.uuid,
      userId: user.userId,
      role: this.toUserRole(user.role),
    };
  }

  /**
   * Admin identity from user-context: the same checks as users, plus the
   * ADMIN role. Not wired to any route today - the customer billing gateway
   * dropped its admin routes and never sends role ADMIN, and /admin/* uses
   * AdminTokenMiddleware (shared secret, no caller identity).
   */
  resolveAdminId(req: Request): string {
    const user = this.verifiedClaims(req);

    if (
      typeof user.role !== 'string' ||
      user.role.trim().toUpperCase() !== 'ADMIN'
    ) {
      throw new ForbiddenException('Admin role is required');
    }

    return user.uuid;
  }

  private verifiedClaims(
    req: Request,
    requireProfileVerify = true,
  ): VerifiedClaims {
    const { userContext } = buildAppHeaderContext(req);
    const user = userContext?.user;

    // Claims arrive as arbitrary JSON. Anything that is not the expected
    // primitive type is rejected up front: a non-string uuid would otherwise
    // flow into Mongo filters (operator injection) and a non-string
    // TokenStatus/role would crash on .toLowerCase()/.trim().
    if (typeof user?.uuid !== 'string' || user.uuid.trim().length === 0) {
      throw new UnauthorizedException('Missing or invalid user context');
    }

    if (
      user.TokenStatus !== undefined &&
      user.TokenStatus !== null &&
      typeof user.TokenStatus !== 'string'
    ) {
      throw new UnauthorizedException('Missing or invalid user context');
    }

    if (
      user.isLogout ||
      INVALID_TOKEN_STATUSES.includes((user.TokenStatus || '').toLowerCase())
    ) {
      throw new UnauthorizedException('Access token is no longer valid');
    }

    if (!user.otpVerify || (requireProfileVerify && !user.profileVerify)) {
      throw new ForbiddenException('User profile is not fully verified');
    }

    return user as VerifiedClaims;
  }

  private toUserRole(role?: unknown): UserRole {
    if (role !== undefined && role !== null && typeof role !== 'string') {
      throw new ForbiddenException(
        'User role is not permitted to hold a subscription',
      );
    }

    const normalized =
      typeof role === 'string' ? role.trim().toUpperCase() : undefined;

    if (normalized === 'GARAGE' || normalized === 'MECHANIC') {
      return normalized;
    }

    if (
      normalized === 'USER' ||
      normalized === 'CUSTOM' ||
      normalized === 'CUSTOMER'
    ) {
      return 'CUSTOM';
    }

    throw new ForbiddenException(
      `User role '${String(role ?? '')}' is not permitted to hold a subscription`,
    );
  }
}
