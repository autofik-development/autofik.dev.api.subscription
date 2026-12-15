import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { CurrentUserDto, PlanDto, TransactionDto } from '../../../src/dto';
import type { TransactionRepository } from '../../../src/repository/transaction.repository';
import type { PlanService } from '../../../src/service/plan.service';
import { TransactionService } from '../../../src/service/transaction.service';

describe('TransactionService', () => {
  const validTxId = '507f1f77bcf86cd799439022';
  const user: CurrentUserDto = { id: 'user-1', role: 'MECHANIC' };
  const baseTx: TransactionDto = {
    id: validTxId,
    subscriptionId: '507f1f77bcf86cd799439011',
    userId: 'user-1',
    planId: 'plan_pro',
    amount: 99,
    currency: 'USD',
    status: 'DRAFT',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const makeRepo = () => ({
    createTransaction: jest.fn(),
    findTransactionById: jest.fn(),
    updateTransactionPlan: jest.fn(),
    updateTransactionStatus: jest.fn(),
  });

  it('creates transactions with explicit status or DRAFT for subscription transactions', async () => {
    const repo = makeRepo();
    repo.createTransaction.mockResolvedValue(baseTx);
    const service = new TransactionService(
      repo as unknown as TransactionRepository,
    );

    await service.createSubscriptionTransaction({
      subscriptionId: baseTx.subscriptionId,
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
    });

    expect(repo.createTransaction).toHaveBeenCalledWith({
      subscriptionId: baseTx.subscriptionId,
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'DRAFT',
    });
  });

  it('getTransaction validates ObjectId and throws NotFoundException when missing', async () => {
    const repo = makeRepo();
    repo.findTransactionById.mockResolvedValueOnce(undefined);
    const service = new TransactionService(
      repo as unknown as TransactionRepository,
    );

    await expect(service.getTransaction('bad-id')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.getTransaction(validTxId)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('getOwnedTransaction enforces ownership and enriches with PlanService when available', async () => {
    const repo = makeRepo();
    repo.findTransactionById.mockResolvedValue(baseTx);
    const getPlan = jest.fn().mockResolvedValue({
      id: 'plan_pro',
      name: 'Mechanic Pro',
      tier: 'Pro',
      price: 99,
      tokenCredit: 1200,
      billingCycle: 'YEARLY',
      qrImage: 'https://qr.test/pro.png',
      deepLink: 'autofik://pay/pro',
      features: [],
    } satisfies PlanDto);

    const service = new TransactionService(
      repo as unknown as TransactionRepository,
      { getPlan } as unknown as PlanService,
    );

    await expect(
      service.getOwnedTransaction(
        { id: 'other-user', role: 'MECHANIC' },
        validTxId,
      ),
    ).rejects.toThrow(ForbiddenException);

    const owned = await service.getOwnedTransaction(user, validTxId);
    expect(getPlan).toHaveBeenCalledWith('plan_pro', user);
    expect(owned).toMatchObject({
      ...baseTx,
      planName: 'Mechanic Pro',
      tier: 'Pro',
      tokenCredit: 1200,
      qrImage: 'https://qr.test/pro.png',
      deepLink: 'autofik://pay/pro',
    });
  });

  it('getOwnedTransaction falls back to bare transaction if PlanService fails or is absent', async () => {
    const repo = makeRepo();
    repo.findTransactionById.mockResolvedValue(baseTx);
    const getPlan = jest.fn().mockRejectedValue(new Error('plan unavailable'));

    const withFailingPlan = new TransactionService(
      repo as unknown as TransactionRepository,
      { getPlan } as unknown as PlanService,
    );
    await expect(
      withFailingPlan.getOwnedTransaction(user, validTxId),
    ).resolves.toEqual(baseTx);

    const withoutPlanService = new TransactionService(
      repo as unknown as TransactionRepository,
    );
    await expect(
      withoutPlanService.getOwnedTransaction(user, validTxId),
    ).resolves.toEqual(baseTx);
  });

  it('delegates updateTransactionPlan, findTransactionById, and updateTransactionStatus', async () => {
    const repo = makeRepo();
    repo.updateTransactionPlan.mockResolvedValue(baseTx);
    repo.findTransactionById.mockResolvedValue(baseTx);
    repo.updateTransactionStatus.mockResolvedValue({
      ...baseTx,
      status: 'SUCCESS',
    });
    const service = new TransactionService(
      repo as unknown as TransactionRepository,
    );
    const now = new Date('2026-01-02T00:00:00.000Z');

    await service.updateTransactionPlan(validTxId, {
      planId: 'plan_std',
      amount: 29,
      currency: 'USD',
    });
    expect(repo.updateTransactionPlan).toHaveBeenCalledWith(validTxId, {
      planId: 'plan_std',
      amount: 29,
      currency: 'USD',
    });

    await expect(service.findTransactionById(validTxId)).resolves.toEqual(
      baseTx,
    );
    await expect(
      service.updateTransactionStatus(validTxId, 'SUCCESS', now),
    ).resolves.toMatchObject({ status: 'SUCCESS' });
  });
});
