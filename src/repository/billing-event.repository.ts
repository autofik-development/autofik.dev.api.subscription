import { storeDates } from '../utils/response.util';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MongoRepository } from 'typeorm';
import { ProcessedBillingEventEntity } from '../entities/billing-event.entity';

/** MongoDB E11000: duplicate key. */
const DUPLICATE_KEY_ERROR_CODE = 11000;

@Injectable()
export class ProcessedBillingEventRepository {
  constructor(
    @InjectRepository(ProcessedBillingEventEntity)
    private readonly processedBillingEventRepository: MongoRepository<ProcessedBillingEventEntity>,
  ) {}

  /**
   * Atomically claims an event id. The unique index on eventId makes the
   * insert fail for a duplicate, so exactly one concurrent delivery wins.
   * Returns false when the event was already claimed.
   */
  async claim(input: {
    eventId: string;
    eventType: string;
    subscriptionId?: string;
  }): Promise<boolean> {
    try {
      const record = this.processedBillingEventRepository.create({ ...input, ...storeDates({ createdAt: new Date() }) });
      await this.processedBillingEventRepository.save(record);
      return true;
    } catch (error) {
      if ((error as { code?: unknown })?.code === DUPLICATE_KEY_ERROR_CODE) {
        return false;
      }

      throw error;
    }
  }

  /** Gives a claim back so a redelivered event can be applied again. */
  async release(eventId: string): Promise<void> {
    await this.processedBillingEventRepository.deleteMany({ eventId });
  }
}
