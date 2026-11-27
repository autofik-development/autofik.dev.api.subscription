import { ForbiddenException, Logger } from '@nestjs/common';
import { TransactionController } from '../../../src/controller/transaction.controller';
import type { CurrentUserDto } from '../../../src/dto';
import type { TransactionService } from '../../../src/service/transaction.service';

describe('TransactionController', () => {
  const user: CurrentUserDto = { id: 'u-1', role: 'MECHANIC' };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns wrapped owned transaction from TransactionService', async () => {
    const tx = {
      id: 'tx-1',
      subscriptionId: 'sub-1',
      userId: 'u-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'SUCCESS' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const getOwnedTransaction = jest.fn().mockResolvedValue(tx);
    const controller = new TransactionController({
      getOwnedTransaction,
    } as unknown as TransactionService);

    const res = await controller.findOne(user, 'tx-1');

    expect(getOwnedTransaction).toHaveBeenCalledWith(user, 'tx-1');
    expect(res).toEqual({
      status: 'success',
      message: 'Transaction retrieved successfully',
      code: 'TRANSACTION_GET_SUCCESS',
      data: tx,
    });
  });

  it('propagates service errors', async () => {
    const getOwnedTransaction = jest
      .fn()
      .mockRejectedValue(new ForbiddenException('Forbidden'));
    const controller = new TransactionController({
      getOwnedTransaction,
    } as unknown as TransactionService);

    await expect(controller.findOne(user, 'tx-1')).rejects.toThrow(
      ForbiddenException,
    );
  });
});
