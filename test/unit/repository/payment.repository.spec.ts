import { ObjectId } from 'mongodb';
import type { MongoRepository } from 'typeorm';
import type { PaymentTransactionEntity } from '../../../src/entities/payment.entity';
import { PaymentRepository } from '../../../src/repository/payment.repository';

describe('PaymentRepository', () => {
  const subId = new ObjectId('507f1f77bcf86cd799439011');
  const subId2 = new ObjectId('507f1f77bcf86cd799439012');
  const payId = new ObjectId('507f1f77bcf86cd799439021');
  const payId2 = new ObjectId('507f1f77bcf86cd799439022');
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  const createRepo = () => {
    const create = jest.fn((doc: unknown) => doc);
    const save = jest.fn();
    const findOneBy = jest.fn();
    const find = jest.fn();
    const merge = jest.fn((target: object, patch: object) => ({
      ...target,
      ...patch,
    }));

    const repo = new PaymentRepository({
      create,
      save,
      findOneBy,
      find,
      merge,
    } as unknown as MongoRepository<PaymentTransactionEntity>);

    return { repo, create, save, findOneBy, find, merge };
  };

  it('createPayment generates default transactionHash and maps DTO', async () => {
    const { repo, create, save } = createRepo();
    const deadline = new Date('2026-01-02T00:00:00.000Z');
    const paidAt = new Date('2026-01-01T01:00:00.000Z');
    save.mockImplementation((entity: Record<string, unknown>) =>
      Promise.resolve({ ...entity, id: payId, createdAt }),
    );

    const dto = await repo.createPayment({
      subscriptionId: subId.toHexString(),
      userId: 'user-1',
      amount: 99,
      currency: 'USD',
      receiptUrl: 'https://cdn.test/r.jpg',
      receiptKey: 'payment-receipts/r.jpg',
      approvalDeadline: deadline,
      status: 'PENDING',
      billingState: 'PAYMENT_SUBMITTED',
      paidAt,
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionId: subId,
        transactionHash: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      }),
    );
    expect(dto).toEqual({
      id: payId.toHexString(),
      subscriptionId: subId.toHexString(),
      userId: 'user-1',
      amount: 99,
      currency: 'USD',
      transactionHash: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      receiptUrl: 'https://cdn.test/r.jpg',
      receiptKey: 'payment-receipts/r.jpg',
      approvalDeadline: deadline.toISOString(),
      status: 'PENDING',
      billingState: 'PAYMENT_SUBMITTED',
      paidAt: paidAt.toISOString(),
      createdAt: createdAt.toISOString(),
    });
  });

  it('findLatestPaymentForSubscription orders DESC and takes 1', async () => {
    const { repo, find } = createRepo();
    find.mockResolvedValue([
      {
        id: payId,
        subscriptionId: subId,
        userId: 'user-1',
        amount: 29,
        currency: 'USD',
        status: 'PENDING',
        billingState: 'PENDING_APPROVAL',
        createdAt,
      },
    ]);

    const res = await repo.findLatestPaymentForSubscription(
      subId.toHexString(),
    );
    expect(find).toHaveBeenCalledWith({
      where: { subscriptionId: subId },
      order: { createdAt: 'DESC' },
      take: 1,
    });
    expect(res?.id).toBe(payId.toHexString());
  });

  it('findLatestPaymentsForSubscriptions batches $in query and picks newest per subscription', async () => {
    const { repo, find } = createRepo();

    expect(
      await repo.findLatestPaymentsForSubscriptions(['invalid-id']),
    ).toEqual(new Map());
    expect(find).not.toHaveBeenCalled();

    find.mockResolvedValue([
      {
        id: payId2,
        subscriptionId: subId,
        userId: 'u-1',
        amount: 99,
        currency: 'USD',
        status: 'PENDING',
        billingState: 'PENDING_APPROVAL',
        createdAt: new Date('2026-01-03T00:00:00.000Z'),
      },
      {
        id: payId,
        subscriptionId: subId,
        userId: 'u-1',
        amount: 50,
        currency: 'USD',
        status: 'FAILED',
        billingState: 'FAILED',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: new ObjectId('507f1f77bcf86cd799439023'),
        subscriptionId: subId2,
        userId: 'u-2',
        amount: 199,
        currency: 'USD',
        status: 'SUCCESS',
        billingState: 'APPROVED',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ]);

    const map = await repo.findLatestPaymentsForSubscriptions([
      subId.toHexString(),
      'not-an-objectid',
      subId2.toHexString(),
    ]);

    expect(find).toHaveBeenCalledWith({
      where: { subscriptionId: { $in: [subId, subId2] } },
      order: { createdAt: 'DESC' },
    });
    expect(map.size).toBe(2);
    expect(map.get(subId.toHexString())?.id).toBe(payId2.toHexString());
    expect(map.get(subId2.toHexString())?.amount).toBe(199);
  });

  it('updates status, approval deadline, and billingState, returning undefined if absent', async () => {
    const { repo, findOneBy, save } = createRepo();
    const baseEntity = {
      id: payId,
      subscriptionId: subId,
      userId: 'u-1',
      amount: 99,
      currency: 'USD',
      status: 'PENDING',
      billingState: 'PAYMENT_SUBMITTED',
      createdAt,
    };
    findOneBy
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(baseEntity)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(baseEntity)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(baseEntity);
    save.mockImplementation((entity: unknown) => Promise.resolve(entity));

    await expect(
      repo.updatePaymentStatus(payId.toHexString(), 'SUCCESS'),
    ).resolves.toBeUndefined();
    const paidAt = new Date('2026-01-02T00:00:00.000Z');
    expect(
      await repo.updatePaymentStatus(payId.toHexString(), 'SUCCESS', paidAt),
    ).toMatchObject({ status: 'SUCCESS', paidAt: paidAt.toISOString() });

    await expect(
      repo.updatePaymentApproval(payId.toHexString(), {
        approvalDeadline: paidAt,
      }),
    ).resolves.toBeUndefined();
    expect(
      await repo.updatePaymentApproval(payId.toHexString(), {
        approvalDeadline: paidAt,
      }),
    ).toMatchObject({ approvalDeadline: paidAt.toISOString() });

    await expect(
      repo.updateBillingState(payId.toHexString(), 'TIMEOUT'),
    ).resolves.toBeUndefined();
    expect(
      await repo.updateBillingState(payId.toHexString(), 'TIMEOUT'),
    ).toMatchObject({ billingState: 'TIMEOUT' });
  });

  it('findPendingPaymentsPastDeadline queries PENDING payments with $lt deadline', async () => {
    const { repo, find } = createRepo();
    const now = new Date('2026-01-05T00:00:00.000Z');
    find.mockResolvedValue([]);

    await expect(repo.findPendingPaymentsPastDeadline(now)).resolves.toEqual(
      [],
    );
    expect(find).toHaveBeenCalledWith({
      where: { status: 'PENDING', approvalDeadline: { $lt: now } },
    });
  });
});
