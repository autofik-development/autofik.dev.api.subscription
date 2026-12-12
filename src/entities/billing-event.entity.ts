import { ObjectId } from 'mongodb';
import {
  Column,
  Entity,
  Index,
  ObjectIdColumn,
} from 'typeorm';

@Entity('processed_billing_events')
@Index(['eventId'], { unique: true })
export class ProcessedBillingEventEntity {
  @ObjectIdColumn()
  id!: ObjectId;

  @Column()
  eventId!: string;

  @Column()
  eventType!: string;

  @Column({ nullable: true })
  subscriptionId?: string;

  @Column()
  createdAt!: string | Date;

  @Column({ nullable: true })
  createdAtMs?: number;
}
