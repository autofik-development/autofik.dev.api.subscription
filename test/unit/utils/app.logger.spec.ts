import { ConsoleLogger } from '@nestjs/common';
import { AppLogger } from '../../../src/utils/app.logger';

describe('AppLogger', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('suppresses noisy framework startup contexts', () => {
    const spy = jest
      .spyOn(ConsoleLogger.prototype, 'log')
      .mockImplementation(() => undefined);
    const logger = new AppLogger();

    logger.log('msg1', 'InstanceLoader');
    logger.log('msg2', 'RoutesResolver');
    logger.log('msg3', 'RouterExplorer');

    expect(spy).not.toHaveBeenCalled();
  });

  it('forwards logs for application contexts and contextless logs', () => {
    const spy = jest
      .spyOn(ConsoleLogger.prototype, 'log')
      .mockImplementation(() => undefined);
    const logger = new AppLogger();

    logger.log('started', 'SubscriptionService');
    logger.log('plain');

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, 'started', 'SubscriptionService');
    expect(spy).toHaveBeenNthCalledWith(2, 'plain', undefined);
  });
});
