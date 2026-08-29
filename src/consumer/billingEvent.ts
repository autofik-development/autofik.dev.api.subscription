import { SpanKind } from '@opentelemetry/api';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  SubscriptionApprovedEventDto,
  SubscriptionEventType,
  SubscriptionExpiredEventDto,
} from '../dto';
import { PlanTier } from '../enum';
import { ProcessedBillingEventRepository } from '../repository/billingEvent';
import { SubscriptionRepository } from '../repository/subscription';
import { RabbitMQService } from '../utils/rabbitmqUtils';
import { RedisService } from '../utils/redisUtils';
import { withSpan } from '../graphql/plugin/spanTracing';

const QUEUE = 'subscription.billing-events';
const ROUTING_PATTERN = 'billing.*';

type SubscriptionRenewedEvent = Omit<
  SubscriptionApprovedEventDto,
  'eventType'
> & {
  eventType: Extract<SubscriptionEventType, 'subscription.renewed'>;
};
type SubscriptionPlanChangedEvent = Omit<
  SubscriptionApprovedEventDto,
  'eventType'
> & {
  eventType: Extract<SubscriptionEventType, 'subscription.plan_changed'>;
};

type InboundBillingEvent =
  | SubscriptionRenewedEvent
  | SubscriptionPlanChangedEvent
  | SubscriptionExpiredEventDto;

@Injectable()
export class BillingEventConsumer implements OnModuleInit {
  private readonly logger = new Logger(BillingEventConsumer.name);

  constructor(
    private readonly rabbitMQService: RabbitMQService,
    private readonly subscriptionRepository: SubscriptionRepository,
    private readonly processedBillingEventRepository: ProcessedBillingEventRepository,
    private readonly redisService: RedisService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.rabbitMQService.subscribe(QUEUE, ROUTING_PATTERN, (payload) =>
      this.handle(payload as InboundBillingEvent),
    );
    this.logger.log(`Listening on queue "${QUEUE}" (${ROUTING_PATTERN})`);
  }

  private async handle(event: InboundBillingEvent): Promise<void> {
    await withSpan(
      `billing-event.consume ${event.eventType}`,
      () => this.dispatch(event),
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          'billing.event_id': event.eventId,
          'billing.event_type': event.eventType,
          'billing.subscription_id': event.subscriptionId,
        },
      },
    );
  }

  private async dispatch(event: InboundBillingEvent): Promise<void> {
    switch (event.eventType) {
      case 'subscription.renewed':
        await this.handleRenewed(event);
        return;
      case 'subscription.plan_changed':
        await this.handlePlanChanged(event);
        return;
      case 'subscription.expired':
        await this.handleExpired(event);
        return;
      default:
        this.logger.debug(
          `Ignoring unhandled eventType: ${(event as { eventType: string }).eventType}`,
        );
    }
  }

  private async handleRenewed(event: SubscriptionRenewedEvent): Promise<void> {
    if (
      await this.processedBillingEventRepository.hasProcessed(event.eventId)
    ) {
      this.logger.warn(
        `Duplicate ${event.eventType} event ${event.eventId} for subscription ${event.subscriptionId} — skipped`,
      );
      return;
    }

    const updated = await this.subscriptionRepository.updateFromBillingEvent(
      event.subscriptionId,
      {
        status: 'ACTIVE',
        state: 'APPROVED',
        expAt: new Date(event.expAt),
        tokenBalance: event.tokenBalance,
      },
    );

    if (!updated) {
      this.logger.warn(
        `Subscription ${event.subscriptionId} not found for ${event.eventType} event ${event.eventId}`,
      );
      return;
    }

    await Promise.all([
      this.redisService.del(this.subscriptionCacheKey(event.subscriptionId)),
      this.processedBillingEventRepository.markProcessed({
        eventId: event.eventId,
        eventType: event.eventType,
        subscriptionId: event.subscriptionId,
      }),
    ]);
  }

  private async handlePlanChanged(
    event: SubscriptionPlanChangedEvent,
  ): Promise<void> {
    if (
      await this.processedBillingEventRepository.hasProcessed(event.eventId)
    ) {
      this.logger.warn(
        `Duplicate ${event.eventType} event ${event.eventId} for subscription ${event.subscriptionId} — skipped`,
      );
      return;
    }

    const updated = await this.subscriptionRepository.updateFromBillingEvent(
      event.subscriptionId,
      {
        planId: event.planId,
        tier: event.tier as PlanTier,
        status: 'ACTIVE',
        state: 'APPROVED',
        expAt: new Date(event.expAt),
        tokenBalance: event.tokenBalance,
      },
    );

    if (!updated) {
      this.logger.warn(
        `Subscription ${event.subscriptionId} not found for ${event.eventType} event ${event.eventId}`,
      );
      return;
    }

    await Promise.all([
      this.redisService.del(this.subscriptionCacheKey(event.subscriptionId)),
      this.processedBillingEventRepository.markProcessed({
        eventId: event.eventId,
        eventType: event.eventType,
        subscriptionId: event.subscriptionId,
      }),
    ]);
  }

  private async handleExpired(
    event: SubscriptionExpiredEventDto,
  ): Promise<void> {
    if (
      await this.processedBillingEventRepository.hasProcessed(event.eventId)
    ) {
      this.logger.warn(
        `Duplicate ${event.eventType} event ${event.eventId} for subscription ${event.subscriptionId} — skipped`,
      );
      return;
    }

    const updated = await this.subscriptionRepository.updateFromBillingEvent(
      event.subscriptionId,
      { status: 'EXPIRED', state: 'EXPIRED' },
    );

    if (!updated) {
      this.logger.warn(
        `Subscription ${event.subscriptionId} not found for ${event.eventType} event ${event.eventId}`,
      );
      return;
    }

    await Promise.all([
      this.redisService.del(this.subscriptionCacheKey(event.subscriptionId)),
      this.processedBillingEventRepository.markProcessed({
        eventId: event.eventId,
        eventType: event.eventType,
        subscriptionId: event.subscriptionId,
      }),
    ]);
  }

  private subscriptionCacheKey(id: string): string {
    return `subscription:${id}`;
  }
}
