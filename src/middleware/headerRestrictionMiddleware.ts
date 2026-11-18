import { HttpStatus, Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';


const HEADER_RULES: { name: string; value: (() => string) | null }[] = [
  { name: 'X-Service-Key', value: () => process.env.SERVICE_KEY ?? '' },
  {
    name: 'microservice_admin_token',
    value: () => process.env.MICROSERVICE_ADMIN_TOKEN ?? '',
  },
  {
    name: 'Service-Code',
    value: () => process.env.EXPECTED_SERVICE_CODE ?? 'subscription-service',
  },
  { name: 'User-Context', value: null }, 
];

const ruleByLowercase = new Map(
  HEADER_RULES.map((rule) => [rule.name.toLowerCase(), rule]),
);

@Injectable()
export class ExactHeaderCaseMiddleware implements NestMiddleware {
  private readonly logger = new Logger(ExactHeaderCaseMiddleware.name);

  use(req: Request, res: Response, next: NextFunction): void {
    if (process.env.ENFORCE_EXACT_HEADER_CASE === 'false') {
      next();
      return;
    }

    const raw = req.rawHeaders;
    for (let i = 0; i < raw.length; i += 2) {
      const sentName = raw[i];
      const rule = ruleByLowercase.get(sentName.toLowerCase());
      if (!rule) {
        continue;
      }

      if (sentName !== rule.name) {
        this.reject(
          req,
          res,
          HttpStatus.BAD_REQUEST,
          `Header "${sentName}" must be written exactly as "${rule.name}"`,
        );
        return;
      }
      if (rule.value) {
        const expected = rule.value().trim();
        const presented = (raw[i + 1] ?? '').trim();

        if (expected === '') {
          this.reject(
            req,
            res,
            HttpStatus.UNAUTHORIZED,
            `Expected value for "${rule.name}" is not configured`,
          );
          return;
        }

        if (!sameSecret(presented, expected)) {
          this.reject(
            req,
            res,
            HttpStatus.UNAUTHORIZED,
            `Invalid value for header "${rule.name}"`,
          );
          return;
        }
      }
    }

    next();
  }

  private reject(
    req: Request,
    res: Response,
    status: HttpStatus,
    message: string,
  ): void {
    this.logger.warn(`Rejected ${req.method} ${req.originalUrl}: ${message}`);
    res.status(status).json({
      status: 'error',
      message,
      code: HttpStatus[status],
      data: null,
    });
  }
}


function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}