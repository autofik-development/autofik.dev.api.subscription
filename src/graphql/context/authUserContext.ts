import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { type CurrentUserDto } from '../../dto';
import { buildAppHeaderContext } from './appHeaderContext';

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
 * The verified admin id AdminAuthMiddleware put on the request. Only valid on
 * routes behind that middleware (see AppModule.configure).
 */
export const AdminId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | undefined =>
    ctx.switchToHttp().getRequest<Request>().currentAdminId,
);

/**
 * Reads the service-code header from request context.
 */
export const ServiceCode = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | undefined =>
    buildAppHeaderContext(ctx.switchToHttp().getRequest<Request>()).serviceCode,
);
