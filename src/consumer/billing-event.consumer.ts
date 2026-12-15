import { invalidateCurrent } from '../utils/current-subscription-cache';
import { SpanKind } from '@opentelemetry/api';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  SubscriptionApprovedEventDto,
  SubscriptionDto,
  SubscriptionEventType,
  SubscriptionExpiredEventDto,
  TokensConsumedEventDto,
} from '../dto';
import { PlanTier } from '../enum';
import { ProcessedBillingEventRepository } from '../repository/billing-event.repository';
import { SubscriptionRepository } from '../repository/subscription.repository';
import { errorMessage, errorStack } from '../utils/error.util';
import { RabbitMQService } from '../utils/rabbitmq.service';
import { RedisService } from '../utils/redis.service';
import { withSpan } from '../graphql/plugin/span-tracing';

const QUEUE = 'subscription.billing-events';
const ROUTING_PATTERN = 'billing.*';

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const TIER_BY_NORMALIZED: Record<string, PlanTier> = {
  FREE: 'Free',
  STARTER: 'Starter',
  STANDARD: 'Standard',
  PRO: 'Pro',
  ACTIVE: 'Active',
  UNLIMITED: 'Unlimited',
  BASIC: 'Basic',
  PREMIUM: 'Premium',
};
const PLAN_TIERS: PlanTier[] = Object.values(TIER_BY_NORMALIZED);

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
  | SubscriptionExpiredEventDto
  | TokensConsumedEventDto;

/** Thrown for a malformed event: the message is nacked, no state changes. */
class InvalidBillingEventError extends Error {
  constructor(reason: string) {
    super(`Invalid billing event: ${reason}`);
  }
}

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
    try {
      await this.rabbitMQService.subscribe(
        QUEUE,
        ROUTING_PATTERN,
        (payload) => this.handle(payload as InboundBillingEvent),
        // A malformed event never gets better: straight to the dead queue.
        // Anything else (Mongo / Redis down) is retried.
        {
          isPermanentError: (error) =>
            error instanceof InvalidBillingEventError,
        },
      );
      this.logger.log(`Listening on queue "${QUEUE}" (${ROUTING_PATTERN})`);
    } catch (error) {
      this.logger.error(
        `Failed to subscribe to queue "${QUEUE}" (${ROUTING_PATTERN}): ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  private async handle(event: InboundBillingEvent): Promise<void> {
    if (typeof event !== 'object' || event === null || Array.isArray(event)) {
      throw new InvalidBillingEventError('payload must be an object');
    }

    this.logger.log(`handle start eventType=${String(event.eventType)}`);

    try {
      await withSpan(
        `billing-event.consume ${String(event.eventType)}`,
        () => this.dispatch(event),
        {
          kind: SpanKind.CONSUMER,
          attributes: {
            'billing.event_id': String(event.eventId),
            'billing.event_type': String(event.eventType),
            'billing.subscription_id': String(event.subscriptionId),
          },
        },
      );

      this.logger.log(`handle success eventType=${String(event.eventType)}`);
    } catch (error) {
      this.logger.error(
        `handle failed eventType=${String(event.eventType)}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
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
      case 'billing.tokens_consumed':
        await this.handleTokensConsumed(event);
        return;
      default:
        this.logger.debug(
          `Ignoring unhandled eventType: ${String((event as { eventType: unknown }).eventType)}`,
        );
    }
  }

  private billingApproval(event: SubscriptionRenewedEvent | SubscriptionPlanChangedEvent) {
    const approvedAt = this.optionalDate(event.approvedAt);
    const approvedBy = typeof event.approvedBy === 'string' ? event.approvedBy.trim() : '';
    // Keep the previous approval intact if Billing sends an incomplete pair.
    return {
      tokenBalanceAt: approvedAt,
      ...(approvedAt && approvedBy ? { approvedAt, approvedBy } : {}),
    };
  }

  private async handleRenewed(event: SubscriptionRenewedEvent): Promise<void> {
    this.requireIdentifiers(event);
    const expAt = this.requireDate(event.expAt, 'expAt');
    const tokenBalance = this.optionalTokenBalance(event.tokenBalance);

    await this.applyOnce(event, async () => {
      const current = await this.activatableSubscription(event);
      if (!current || !this.canBeActivated(current, event)) {
        return current;
      }

      return this.subscriptionRepository.updateFromBillingEvent(
        event.subscriptionId,
        {
          status: 'ACTIVE',
          state: 'APPROVED',
          expAt,
          tokenBalance,
          ...this.billingApproval(event),
        },
      );
    });
  }

  private async handlePlanChanged(
    event: SubscriptionPlanChangedEvent,
  ): Promise<void> {
    this.requireIdentifiers(event);
    const expAt = this.requireDate(event.expAt, 'expAt');
    const tokenBalance = this.optionalTokenBalance(event.tokenBalance);

    if (typeof event.planId !== 'string' || event.planId.trim().length === 0) {
      throw new InvalidBillingEventError('planId must be a non-empty string');
    }
    const normalizedTier =
      typeof event.tier === 'string'
        ? TIER_BY_NORMALIZED[event.tier.trim().toUpperCase()]
        : undefined;
    if (!normalizedTier) {
      throw new InvalidBillingEventError(
        `tier must be one of ${PLAN_TIERS.join(', ')}`,
      );
    }

    await this.applyOnce(event, async () => {
      const current = await this.activatableSubscription(event);
      if (!current || !this.canBeActivated(current, event)) {
        return current;
      }

      return this.subscriptionRepository.updateFromBillingEvent(
        event.subscriptionId,
        {
          planId: event.planId,
          tier: normalizedTier,
          status: 'ACTIVE',
          state: 'APPROVED',
          expAt,
          tokenBalance,
          ...this.billingApproval(event),
        },
      );
    });
  }

  private async handleExpired(
    event: SubscriptionExpiredEventDto,
  ): Promise<void> {
    this.requireIdentifiers(event);

    if (event.freePlan) {
      const { billingId, planId } = event.freePlan;
      if (
        typeof planId !== 'string' || !planId.trim() ||
        typeof event.userId !== 'string' || !event.userId.trim()
      ) {
        throw new InvalidBillingEventError('Free fallback requires a planId and userId');
      }
      this.requireObjectId(billingId, 'freePlan.billingId');
      const previousExpAt = this.requireDate(event.previousExpAt, 'previousExpAt');
      const startAt = this.requireDate(event.freePlan.startAt, 'freePlan.startAt');
      const expAt = this.requireDate(event.freePlan.expAt, 'freePlan.expAt');
      const tokenBalance = this.requireTokenBalance(event.freePlan.tokenBalance);
      if (expAt <= startAt) {
        throw new InvalidBillingEventError('Free plan must expire after it starts');
      }
      await this.applyOnce(event, () =>
        this.subscriptionRepository.activateFreeFallback(event.subscriptionId, {
          userId: event.userId,
          previousExpAt,
          billingId,
          planId,
          startAt,
          expAt,
          tokenBalance,
        }),
      );
      return;
    }

    await this.applyOnce(event, () =>
      this.subscriptionRepository.updateFromBillingEvent(event.subscriptionId, {
        status: 'EXPIRED',
        state: 'EXPIRED',
      }),
    );
  }

  /**
   * Billing cut one token: copy its new balance. Only the balance changes,
   * never status or state, so this skips canBeActivated and cannot undo an
   * approve or expire running at the same time.
   */
  private async handleTokensConsumed(
    event: TokensConsumedEventDto,
  ): Promise<void> {
    this.requireIdentifiers(event);
    this.requireObjectId(event.billingId, 'billingId');
    const tokenBalance = this.requireTokenBalance(event.tokenBalance);
    const at = this.requireDate(event.consumedAt, 'consumedAt');

    await this.applyOnce(event, async () => {
      const current = await this.subscriptionRepository.findSubscriptionById(
        event.subscriptionId,
      );
      if (!current) {
        return undefined;
      }

      const applied = await this.subscriptionRepository.setTokenBalance(
        event.subscriptionId,
        { tokenBalance, billingId: event.billingId, at },
      );
      if (!applied) {
        this.logger.warn(
          `Ignoring stale ${event.eventType} event ${event.eventId}: subscription ${current.id} already has a newer token balance`,
        );
      }

      return current;
    });
  }

  /**
   * Exactly-once application. The eventId is claimed FIRST through a unique
   * index (an atomic insert), so concurrent duplicates lose the claim and are
   * skipped instead of all being applied. If applying fails - or the
   * subscription does not exist - the claim is released so a redelivery can
   * retry.
   */
  private async applyOnce(
    event: InboundBillingEvent,
    apply: () => Promise<SubscriptionDto | undefined>,
  ): Promise<void> {
    const claimed = await this.processedBillingEventRepository.claim({
      eventId: event.eventId,
      eventType: event.eventType,
      subscriptionId: event.subscriptionId,
    });

    if (!claimed) {
      this.logger.warn(
        `Duplicate ${event.eventType} event ${event.eventId} for subscription ${event.subscriptionId} — skipped`,
      );
      return;
    }

    try {
      const updated = await apply();

      if (!updated) {
        this.logger.warn(
          `Subscription ${event.subscriptionId} not found for ${event.eventType} event ${event.eventId}`,
        );
        await this.processedBillingEventRepository.release(event.eventId);
        return;
      }

      await invalidateCurrent(this.redisService, updated.userId);
      await this.redisService.del(
        this.subscriptionCacheKey(event.subscriptionId),
      );
    } catch (error) {
      await this.processedBillingEventRepository
        .release(event.eventId)
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * Renewals and plan changes only make sense for a subscription that has
   * been paid for (ACTIVE) or has lapsed (EXPIRED). A DRAFT / PENDING /
   * REJECTED subscription must not become ACTIVE through a billing event.
   */
  private activatableSubscription(
    event: InboundBillingEvent,
  ): Promise<SubscriptionDto | undefined> {
    return this.subscriptionRepository.findSubscriptionById(
      event.subscriptionId,
    );
  }

  private canBeActivated(
    current: SubscriptionDto,
    event: InboundBillingEvent,
  ): boolean {
    if (current.status === 'ACTIVE' || current.status === 'EXPIRED') {
      return true;
    }

    this.logger.warn(
      `Ignoring ${event.eventType} event ${event.eventId}: subscription ${current.id} is ${current.status}`,
    );
    return false;
  }

  private requireIdentifiers(event: InboundBillingEvent): void {
    if (
      typeof event.eventId !== 'string' ||
      event.eventId.trim().length === 0
    ) {
      throw new InvalidBillingEventError('eventId must be a non-empty string');
    }
    this.requireObjectId(event.subscriptionId, 'subscriptionId');
  }

  private requireObjectId(value: unknown, field: string): void {
    if (typeof value !== 'string' || !OBJECT_ID_PATTERN.test(value)) {
      throw new InvalidBillingEventError(
        `${field} must be a 24-character hex string`,
      );
    }
  }

  private requireDate(value: unknown, field: string): Date {
    const date =
      typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : undefined;

    if (!date || Number.isNaN(date.getTime())) {
      throw new InvalidBillingEventError(`${field} must be a valid date`);
    }

    return date;
  }

  /** Undefined for a missing or unparsable date (the caller falls back). */
  private optionalDate(value: unknown): Date | undefined {
    const date =
      typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : undefined;

    return date && !Number.isNaN(date.getTime()) ? date : undefined;
  }

  private requireTokenBalance(value: unknown): number {
    const tokenBalance = this.optionalTokenBalance(value);
    if (tokenBalance === undefined) {
      throw new InvalidBillingEventError('tokenBalance is required');
    }

    return tokenBalance;
  }

  private optionalTokenBalance(value: unknown): number | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new InvalidBillingEventError(
        'tokenBalance must be a finite number >= 0',
      );
    }

    return value;
  }

  private subscriptionCacheKey(id: string): string {
    return `subscription:${id}`;
  }
}
