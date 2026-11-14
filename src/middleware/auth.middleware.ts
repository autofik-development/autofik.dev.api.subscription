import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { CurrentUserDto } from '../dto';
import { MicroserviceTokenSdk } from '../graphql/context/microservice-token-sdk';
import { errorMessage, errorStack } from '../utils/error.util';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- required to augment Express's global Request type
  namespace Express {
    interface Request {
      currentUser?: CurrentUserDto;
      currentAdminId?: string;
    }
  }
}

function rejectUnauthenticated(
  logger: Logger,
  err: unknown,
  req: Request,
  res: Response,
): void {
  const isHttpException = err instanceof HttpException;
  const httpStatus = isHttpException
    ? err.getStatus()
    : HttpStatus.INTERNAL_SERVER_ERROR;

  if (isHttpException) {
    logger.warn(
      `Auth failed ${req.method} ${req.originalUrl} status=${httpStatus}: ${err.message}`,
    );
  } else {
    logger.error(
      `Auth failed ${req.method} ${req.originalUrl}: ${errorMessage(err)}`,
      errorStack(err),
    );
  }

  res.status(httpStatus).json({
    status: 'error',
    message: isHttpException ? err.message : 'Internal server error',
    code: HttpStatus[httpStatus] ?? 'ERROR',
    data: null,
  });
}

/** Gateway-verified ADMIN identity for /admin/* routes. */
@Injectable()
export class AdminAuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AdminAuthMiddleware.name);

  constructor(private readonly tokenSdk: MicroserviceTokenSdk) {}

  use(req: Request, res: Response, next: NextFunction): void {
    try {
      req.currentAdminId = this.tokenSdk.resolveAdminId(req);
      next();
    } catch (err) {
      rejectUnauthenticated(this.logger, err, req, res);
    }
  }
}

function isCreateDraftSubscription(req: Request): boolean {
  if (req.method?.toUpperCase() !== 'POST') {
    return false;
  }
  const routePath = `${req.baseUrl ?? ''}${req.path ?? ''}`.replace(/\/+$/, '');
  return routePath === '/subscriptions';
}

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuthMiddleware.name);

  constructor(private readonly tokenSdk: MicroserviceTokenSdk) {}

  use(req: Request, res: Response, next: NextFunction): void {
    try {
      req.currentUser = this.tokenSdk.resolveCurrentUser(req, {
        requireProfileVerify: !isCreateDraftSubscription(req),
      });
      next();
    } catch (err) {
      const isHttpException = err instanceof HttpException;
      const httpStatus = isHttpException
        ? err.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

      if (isHttpException) {
        this.logger.warn(
          `Auth failed ${req.method} ${req.originalUrl} status=${httpStatus}: ${err.message}`,
        );
      } else {
        this.logger.error(
          `Auth failed ${req.method} ${req.originalUrl}: ${errorMessage(err)}`,
          errorStack(err),
        );
      }

      res.status(httpStatus).json({
        status: 'error',
        message: isHttpException ? err.message : 'Internal server error',
        code: HttpStatus[httpStatus] ?? 'ERROR',
        data: null,
      });
    }
  }
}
