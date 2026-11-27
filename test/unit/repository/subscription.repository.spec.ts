import { ObjectId } from 'mongodb';
import type { MongoRepository } from 'typeorm';
import type { SubscriptionEntity } from '../../../src/entities/subscription.entity';
import { SubscriptionRepository } from '../../../src/repository/subscription.repository';

describe('SubscriptionRepository', () => {
  const subId = new ObjectId('507f1f77bcf86cd799439011');
  const txId = new ObjectId('507f1f77bcf86cd799439022');
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const updatedAt = new Date('2026-01-01T01:00:00.000Z');

  const makeEntity = (
    overrides: Partial<SubscriptionEntity> = {},
  ): SubscriptionEntity => ({
    id: subId,
    userId: 'user-1',
    planId: 'plan_mech_pro',
    userRole: 'MECHANIC',
    tier: 'Pro',
    status: 'DRAFT',
    state: 'CREATED',
    tokenBalance: 1200,
    transactionId: txId,
    createdAt,
    updatedAt,
    ...overrides,
  });

  const createRepo = () => {
    const create = jest.fn((doc: unknown) => doc);
    const save = jest.fn();
    const findOneBy = jest.fn();
    const find = jest.fn();
    const updateOne = jest.fn();
    const merge = jest.fn((target: object, patch: object) => ({
      ...target,
      ...patch,
    }));

    const repo = new SubscriptionRepository({
      create,
      save,
      findOneBy,
      find,
      updateOne,
      merge,
    } as unknown as MongoRepository<SubscriptionEntity>);

    return { repo, create, save, findOneBy, find, updateOne, merge };
  };

  it('creates a DRAFT subscription and formats DTO fields', async () => {
    const { repo, create, save } = createRepo();
    save.mockResolvedValue(makeEntity());

    const dto = await repo.createSubscription({
      userId: 'user-1',
      userRole: 'MECHANIC',
      planId: 'plan_mech_pro',
      tier: 'Pro',
      tokenBalance: 1200,
    });

    expect(create).toHaveBeenCalledWith({
      userId: 'user-1',
      userRole: 'MECHANIC',
      planId: 'plan_mech_pro',
      tier: 'Pro',
      tokenBalance: 1200,
      status: 'DRAFT',
      state: 'CREATED',
    });
    expect(dto.id).toBe(subId.toHexString());
    expect(dto.transactionId).toBe(txId.toHexString());
    expect(dto.status).toBe('DRAFT');
  });

  it('finds latest and open subscriptions for a user', async () => {
    const { repo, find } = createRepo();
    find
      .mockResolvedValueOnce([makeEntity()])
      .mockResolvedValueOnce([makeEntity({ status: 'PENDING' })]);

    const latest = await repo.findLatestSubscriptionForUser('user-1');
    expect(find).toHaveBeenNthCalledWith(1, {
      where: { userId: 'user-1' },
      order: { createdAt: 'DESC' },
      take: 1,
    });
    expect(latest?.id).toBe(subId.toHexString());

    const open = await repo.findOpenSubscriptionForUser('user-1');
    expect(find).toHaveBeenNthCalledWith(2, {
      where: {
        userId: 'user-1',
        status: { $in: ['DRAFT', 'PENDING', 'ACTIVE'] },
      },
      order: { createdAt: 'DESC' },
      take: 1,
    });
    expect(open?.status).toBe('PENDING');
  });

  it('transitionSubscriptionStatus performs atomic CAS updateOne and merges result', async () => {
    const { repo, updateOne } = createRepo();
    const before = {
      id: subId.toHexString(),
      userId: 'user-1',
      planId: 'plan_mech_pro',
      userRole: 'MECHANIC',
      tier: 'Pro' as const,
      status: 'PENDING' as const,
      state: 'PAYMENT_PENDING_APPROVAL' as const,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    };

    const startAt = new Date('2026-02-01T00:00:00.000Z');
    const expAt = new Date('2027-02-01T00:00:00.000Z');
    updateOne.mockResolvedValueOnce({ matchedCount: 1 });

    const transitioned = await repo.transitionSubscriptionStatus(before, {
      status: 'ACTIVE',
      state: 'APPROVED',
      approvedAt: startAt,
      startAt,
      expAt,
      tokenBalance: 1200,
    });

    expect(updateOne).toHaveBeenCalledWith(
      { _id: subId, status: 'PENDING' },
      {
        $set: expect.objectContaining({
          status: 'ACTIVE',
          state: 'APPROVED',
          startAt,
          expAt,
          tokenBalance: 1200,
        }) as Record<string, unknown>,
      },
    );
    expect(transitioned).toMatchObject({
      status: 'ACTIVE',
      state: 'APPROVED',
      startAt: startAt.toISOString(),
      expAt: expAt.toISOString(),
      tokenBalance: 1200,
    });

    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      repo.transitionSubscriptionStatus(before, {
        status: 'REJECTED',
        state: 'REJECTED',
      }),
    ).resolves.toBeUndefined();
  });

  it('updateFromBillingEvent updates fields and guards stale tokenBalanceAt', async () => {
    const { repo, updateOne, findOneBy } = createRepo();
    const at = new Date('2026-03-01T00:00:00.000Z');

    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      repo.updateFromBillingEvent(subId.toHexString(), {
        status: 'ACTIVE',
        state: 'APPROVED',
      }),
    ).resolves.toBeUndefined();

    updateOne
      .mockResolvedValueOnce({ matchedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 1 });
    findOneBy.mockResolvedValueOnce(
      makeEntity({ status: 'ACTIVE', state: 'APPROVED', tokenBalance: 500 }),
    );

    const updated = await repo.updateFromBillingEvent(subId.toHexString(), {
      status: 'ACTIVE',
      state: 'APPROVED',
      tokenBalance: 500,
      tokenBalanceAt: at,
    });

    expect(updateOne).toHaveBeenNthCalledWith(
      3,
      {
        _id: subId,
        $or: [{ tokenBalanceAt: null }, { tokenBalanceAt: { $lte: at } }],
      },
      {
        $set: {
          tokenBalance: 500,
          tokenBalanceAt: at,
          tokenBalanceBillingId: null,
        },
      },
    );
    expect(updated?.tokenBalance).toBe(500);
  });

  it('setTokenBalance applies monotonic filter and returns matchedCount > 0', async () => {
    const { repo, updateOne } = createRepo();
    const at = new Date('2026-04-01T00:00:00.000Z');
    updateOne
      .mockResolvedValueOnce({ matchedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 0 });

    await expect(
      repo.setTokenBalance(subId.toHexString(), {
        tokenBalance: 49,
        billingId: 'bill-1',
        at,
      }),
    ).resolves.toBe(true);

    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: subId,
        $or: [
          { tokenBalanceAt: null },
          { tokenBalanceBillingId: 'bill-1', tokenBalance: { $gt: 49 } },
          {
            tokenBalanceBillingId: { $ne: 'bill-1' },
            tokenBalanceAt: { $lt: at },
          },
        ],
      },
      {
        $set: expect.objectContaining({
          tokenBalance: 49,
          tokenBalanceAt: at,
          tokenBalanceBillingId: 'bill-1',
        }) as Record<string, unknown>,
      },
    );

    await expect(
      repo.setTokenBalance(subId.toHexString(), {
        tokenBalance: 50,
        billingId: 'bill-1',
        at,
      }),
    ).resolves.toBe(false);
  });

  it('updates plan, transactionId, transactionHash, status, and lists by status', async () => {
    const { repo, findOneBy, save, updateOne, find } = createRepo();
    findOneBy
      .mockResolvedValueOnce(makeEntity())
      .mockResolvedValueOnce(makeEntity())
      .mockResolvedValueOnce(makeEntity());
    save.mockImplementation((entity: unknown) => Promise.resolve(entity));
    updateOne.mockResolvedValue({ matchedCount: 1 });
    find.mockResolvedValue([makeEntity()]);

    const planUpdated = await repo.updateSubscriptionPlan(
      subId.toHexString(),
      'plan_std',
      'Standard',
      100,
    );
    expect(planUpdated).toMatchObject({
      planId: 'plan_std',
      tier: 'Standard',
      tokenBalance: 100,
    });

    const txLinked = await repo.updateSubscriptionTransactionId(
      subId.toHexString(),
      txId.toHexString(),
    );
    expect(txLinked?.transactionId).toBe(txId.toHexString());

    const statusUpdated = await repo.updateSubscriptionStatus(
      subId.toHexString(),
      { status: 'CANCELLED', state: 'CANCELLED' },
    );
    expect(statusUpdated?.status).toBe('CANCELLED');

    await repo.setSubscriptionTransactionHash(subId.toHexString(), 'tx-hash-1');
    expect(updateOne).toHaveBeenCalledWith(
      { _id: subId },
      { $set: { transactionHash: 'tx-hash-1' } },
    );

    const list = await repo.findSubscriptionsByStatus('DRAFT');
    expect(find).toHaveBeenCalledWith({
      where: { status: 'DRAFT' },
      order: { createdAt: 'DESC' },
    });
    expect(list).toHaveLength(1);
  });
});
