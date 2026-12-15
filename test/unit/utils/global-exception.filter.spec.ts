import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { GlobalExceptionFilter } from '../../../src/utils/global-exception.filter';

describe('GlobalExceptionFilter', () => {
  const filter = new GlobalExceptionFilter();

  const createHost = () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
      }),
    } as unknown as ArgumentsHost;

    return { host, status, json };
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('formats HttpException with string or array message', () => {
    const { host, status, json } = createHost();

    filter.catch(new NotFoundException('Subscription not found'), host);
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'Subscription not found',
      code: 'NOT_FOUND',
      data: null,
    });

    filter.catch(
      new BadRequestException({ message: ['planId is required', 'invalid'] }),
      host,
    );
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenLastCalledWith({
      status: 'error',
      message: 'planId is required, invalid',
      code: 'BAD_REQUEST',
      data: null,
    });
  });

  it('handles HttpException with plain string response body', () => {
    const { host, status, json } = createHost();

    filter.catch(
      new HttpException('Custom forbidden', HttpStatus.FORBIDDEN),
      host,
    );
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'Custom forbidden',
      code: 'FORBIDDEN',
      data: null,
    });
  });

  it('honors 4xx client errors from Express middleware (e.g. 413 Payload Too Large)', () => {
    const { host, status, json } = createHost();

    filter.catch(
      { status: 413, expose: true, message: 'request entity too large' },
      host,
    );
    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'request entity too large',
      code: 'PAYLOAD_TOO_LARGE',
      data: null,
    });

    filter.catch(
      { statusCode: 400, expose: false, message: 'internal detail' },
      host,
    );
    expect(status).toHaveBeenLastCalledWith(400);
    expect(json).toHaveBeenLastCalledWith({
      status: 'error',
      message: 'BAD_REQUEST',
      code: 'BAD_REQUEST',
      data: null,
    });
  });

  it('hides internal details on unexpected 500 errors and logs them', () => {
    const { host, status, json } = createHost();

    filter.catch(new Error('ECONNREFUSED mongodb:27017'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      status: 'error',
      message: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR',
      data: null,
    });
  });
});
