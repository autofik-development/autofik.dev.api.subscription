import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MongoRepository } from 'typeorm';
import { ProcessedBillingEventEntity } from '../entities/billingEvent';

@Injectable()
export class ProcessedBillingEventRepository {
  constructor(
    @InjectRepository(ProcessedBillingEventEntity)
    private readonly processedBillingEventRepository: MongoRepository<ProcessedBillingEventEntity>,
  ) {}

  async hasProcessed(eventId: string): Promise<boolean> {
    const existing = await this.processedBillingEventRepository.findOneBy({
      eventId,
    });

    return !!existing;
  }

  async markProcessed(input: {
    eventId: string;
    eventType: string;
    subscriptionId?: string;
  }): Promise<void> {
    const record = this.processedBillingEventRepository.create(input);
    await this.processedBillingEventRepository.save(record);
  }
}
