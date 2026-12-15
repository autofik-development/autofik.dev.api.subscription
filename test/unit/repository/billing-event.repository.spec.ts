import type { MongoRepository } from 'typeorm';
import type { ProcessedBillingEventEntity } from '../../../src/entities/billing-event.entity';
import { ProcessedBillingEventRepository } from '../../../src/repository/billing-event.repository';

describe('ProcessedBillingEventRepository', () => {
  const createRepo = () => {
    const create = jest.fn((input: unknown) => input);
    const save = jest.fn();
    const deleteMany = jest.fn();
    const repo = new ProcessedBillingEventRepository({
      create,
      save,
      deleteMany,
    } as unknown as MongoRepository<ProcessedBillingEventEntity>);
    return { repo, create, save, deleteMany };
  };

  it('claim returns true when insert succeeds', async () => {
    const { repo, create, save } = createRepo();
    save.mockResolvedValue({ eventId: 'evt-1' });

    const claimed = await repo.claim({
      eventId: 'evt-1',
      eventType: 'subscription.renewed',
      subscriptionId: '507f1f77bcf86cd799439011',
    });

    expect(claimed).toBe(true);
    expect(create).toHaveBeenCalledWith({
      eventId: 'evt-1',
      eventType: 'subscription.renewed',
      subscriptionId: '507f1f77bcf86cd799439011',
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('claim returns false on Mongo duplicate key error (code 11000)', async () => {
    const { repo, save } = createRepo();
    save.mockRejectedValue(Object.assign(new Error('E11000'), { code: 11000 }));

    await expect(
      repo.claim({ eventId: 'evt-dup', eventType: 'subscription.expired' }),
    ).resolves.toBe(false);
  });

  it('claim rethrows non-duplicate errors', async () => {
    const { repo, save } = createRepo();
    save.mockRejectedValue(new Error('connection lost'));

    await expect(
      repo.claim({ eventId: 'evt-err', eventType: 'subscription.expired' }),
    ).rejects.toThrow('connection lost');
  });

  it('release deletes claim record by eventId', async () => {
    const { repo, deleteMany } = createRepo();
    deleteMany.mockResolvedValue({ deletedCount: 1 });

    await repo.release('evt-1');

    expect(deleteMany).toHaveBeenCalledWith({ eventId: 'evt-1' });
  });
});
