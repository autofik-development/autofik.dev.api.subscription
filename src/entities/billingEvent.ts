import { ObjectId } from 'mongodb';
import { Column, CreateDateColumn, Entity, ObjectIdColumn } from 'typeorm';


@Entity('processed_billing_events')
export class ProcessedBillingEventEntity {
  @ObjectIdColumn()
  id!: ObjectId;

  @Column()
  eventId!: string;

  @Column()
  eventType!: string;

  @Column({ nullable: true })
  subscriptionId?: string;

  @CreateDateColumn()
  createdAt!: Date;
}
