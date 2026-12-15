import { ObjectId } from 'mongodb';
import type { MongoRepository } from 'typeorm';
import type { TransactionEntity } from '../../../src/entities/transaction.entity';
import { TransactionRepository } from '../../../src/repository/transaction.repository';

describe('TransactionRepository', () => {
  const subId = new ObjectId('507f1f77bcf86cd799439011');
  const txId = new ObjectId('507f1f77bcf86cd799439022');
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  const createRepo = () => {
    const create = jest.fn((doc: unknown) => doc);
    const save = jest.fn();
    const findOneBy = jest.fn();
    const merge = jest.fn((target: object, patch: object) => ({
      ...target,
      ...patch,
    }));

    const repo = new TransactionRepository({
      create,
      save,
      findOneBy,
      merge,
    } as unknown as MongoRepository<TransactionEntity>);

    return { repo, create, save, findOneBy, merge };
  };

  it('creates a transaction and maps entity to DTO', async () => {
    const { repo, create, save } = createRepo();
    save.mockResolvedValue({
      id: txId,
      subscriptionId: subId,
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'DRAFT',
      createdAt,
    });

    const dto = await repo.createTransaction({
      subscriptionId: subId.toHexString(),
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'DRAFT',
    });

    expect(create).toHaveBeenCalledWith({
      subscriptionId: subId,
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'DRAFT',
    });
    expect(dto).toEqual({
      id: txId.toHexString(),
      subscriptionId: subId.toHexString(),
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'DRAFT',
      transactionHash: undefined,
      paidAt: undefined,
      createdAt: createdAt.toISOString(),
    });
  });

  it('findTransactionById queries by ObjectId and returns undefined when missing', async () => {
    const { repo, findOneBy } = createRepo();
    findOneBy.mockResolvedValueOnce(null);

    await expect(
      repo.findTransactionById(txId.toHexString()),
    ).resolves.toBeUndefined();
    expect(findOneBy).toHaveBeenCalledWith({ _id: txId });
  });

  it('updateTransactionStatus generates a UUID transactionHash on SUCCESS if absent', async () => {
    const { repo, findOneBy, save } = createRepo();
    const paidAt = new Date('2026-01-02T00:00:00.000Z');
    findOneBy.mockResolvedValue({
      id: txId,
      subscriptionId: subId,
      userId: 'user-1',
      planId: new ObjectId('507f1f77bcf86cd799439033'),
      amount: 99,
      currency: 'USD',
      status: 'PENDING',
      createdAt,
    });
    save.mockImplementation((entity: unknown) => Promise.resolve(entity));

    const updated = await repo.updateTransactionStatus(
      txId.toHexString(),
      'SUCCESS',
      paidAt,
    );

    expect(updated?.status).toBe('SUCCESS');
    expect(updated?.paidAt).toBe(paidAt.toISOString());
    expect(updated?.transactionHash).toMatch(/^[0-9a-f-]{36}$/);
    expect(updated?.planId).toBe('507f1f77bcf86cd799439033');
  });

  it('updateTransactionStatus returns undefined when not found and preserves explicit hash', async () => {
    const { repo, findOneBy, save } = createRepo();
    findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: txId,
      subscriptionId: subId,
      userId: 'user-1',
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
      status: 'PENDING',
      transactionHash: 'existing-hash',
      createdAt,
    });
    save.mockImplementation((entity: unknown) => Promise.resolve(entity));

    await expect(
      repo.updateTransactionStatus(txId.toHexString(), 'FAILED'),
    ).resolves.toBeUndefined();

    const updated = await repo.updateTransactionStatus(
      txId.toHexString(),
      'FAILED',
    );
    expect(updated?.transactionHash).toBe('existing-hash');
  });

  it('updateTransactionPlan updates planId, amount, and currency or returns undefined', async () => {
    const { repo, findOneBy, save } = createRepo();
    findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: txId,
      subscriptionId: subId,
      userId: 'user-1',
      planId: 'plan_free',
      amount: 0,
      currency: 'USD',
      status: 'DRAFT',
      createdAt,
    });
    save.mockImplementation((entity: unknown) => Promise.resolve(entity));

    await expect(
      repo.updateTransactionPlan(txId.toHexString(), {
        planId: 'plan_pro',
        amount: 99,
        currency: 'USD',
      }),
    ).resolves.toBeUndefined();

    const updated = await repo.updateTransactionPlan(txId.toHexString(), {
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
    });
    expect(updated).toMatchObject({
      planId: 'plan_pro',
      amount: 99,
      currency: 'USD',
    });
  });
});
