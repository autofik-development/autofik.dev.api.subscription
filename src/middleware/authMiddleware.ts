import {
  HttpException,
  HttpStatus,
  Injectable,
  NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { CurrentUser } from '../entities/subscription';
import { MicroserviceTokenSdk } from '../graphql/context/microserviceTokenSdk';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- required to augment Express's global Request type
  namespace Express {
    interface Request {
      currentUser?: CurrentUser;
    }
  }
}

/**
 * Resolves req.currentUser from the gateway's user-context header via the
 * microservice token SDK before a route handler runs, so controllers never
 * see (and can never be tricked into trusting) a client-supplied
 * userId/role. Errors are written directly here rather than re-thrown,
 * since Nest's global exception filter only wraps the controller/pipe
 * pipeline and never sees exceptions from Express-level middleware.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(private readonly tokenSdk: MicroserviceTokenSdk) {}

  use(req: Request, res: Response, next: NextFunction): void {
    try {
      req.currentUser = this.tokenSdk.resolveCurrentUser(req);
      next();
    } catch (err) {
      const isHttpException = err instanceof HttpException;
      const httpStatus = isHttpException
        ? err.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

      res.status(httpStatus).json({
        status: 'error',
        message: isHttpException ? err.message : 'Internal server error',
        code: HttpStatus[httpStatus] ?? 'ERROR',
        data: null,
      });
    }
  }
}
