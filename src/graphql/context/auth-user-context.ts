import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { type CurrentUserDto } from '../../dto';
import { buildAppHeaderContext } from './app-header-context';

/**
 * Reads the identity AuthMiddleware already resolved onto the request.
 * Only valid on routes behind AuthMiddleware (see AppModule.configure) -
 * elsewhere this returns undefined.
 */
export const AuthUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): CurrentUserDto | undefined => {
    const request = ctx.switchToHttp().getRequest<Request>();
    return request.currentUser;
  },
);

/**
 * The verified admin id AdminAuthMiddleware puts on the request. That
 * middleware is not applied anywhere today: /admin/* sits behind
 * AdminTokenMiddleware, which carries no caller identity, so this is
 * undefined on every route (see AppModule.configure).
 */
export const AdminId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | undefined =>
    ctx.switchToHttp().getRequest<Request>().currentAdminId,
);

/**
 * Reads the service-code header from request context: the gateway's
 * SUBSCRIPTION_SERVICE_CODE, when it has one set. Read only - this service
 * no longer refuses a request over it.
 */
export const ServiceCode = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | undefined =>
    buildAppHeaderContext(ctx.switchToHttp().getRequest<Request>()).serviceCode,
);
