import { Logger } from '@nestjs/common';
import { HealthController } from '../../../src/controller/health.controller';

describe('HealthController', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns health check success envelope', () => {
    const controller = new HealthController();

    expect(controller.check()).toEqual({
      status: 'success',
      message: 'Health check successful',
      code: 'HEALTH_CHECK_SUCCESS',
      data: { status: 'ok' },
    });
  });
});
