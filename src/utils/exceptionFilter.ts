import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    const isHttpException = exception instanceof HttpException;
    // Errors raised by Express middleware (body-parser: 413 payload too large,
    // 400 malformed JSON, ...) are not HttpExceptions but carry a client-error
    // status; honour it instead of reporting a 500.
    const clientStatus = isHttpException ? undefined : clientErrorStatus(exception);
    const httpStatus = isHttpException
      ? exception.getStatus()
      : (clientStatus ?? HttpStatus.INTERNAL_SERVER_ERROR);

    if (!isHttpException && clientStatus === undefined) {
      this.logger.error(
        exception instanceof Error ? exception.stack : exception,
      );
    }

    response.status(httpStatus).json({
      status: 'error',
      message: isHttpException
        ? extractMessage(exception)
        : clientStatus !== undefined
          ? clientErrorMessage(exception, clientStatus)
          : 'Internal server error',
      code: HttpStatus[httpStatus] ?? 'ERROR',
      data: null,
    });
  }
}

function clientErrorStatus(exception: unknown): number | undefined {
  const candidate = exception as { status?: unknown; statusCode?: unknown };
  const status = candidate?.status ?? candidate?.statusCode;

  return typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status < 500
    ? status
    : undefined;
}

function clientErrorMessage(exception: unknown, status: number): string {
  // http-errors marks messages that are safe to show with `expose`.
  const { expose, message } = exception as { expose?: unknown; message?: unknown };

  return expose === true && typeof message === 'string'
    ? message
    : (HttpStatus[status] ?? 'Bad request');
}

function extractMessage(exception: HttpException): string {
  const response = exception.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  const message = (response as { message?: string | string[] }).message;

  return Array.isArray(message)
    ? message.join(', ')
    : (message ?? exception.message);
}
