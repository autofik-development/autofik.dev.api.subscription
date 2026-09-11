import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CurrentUserDto, PlanDto, PlanFeatureDto } from '../dto';
import { BillingCycle, PlanTier, UserRole } from '../enum';
import { withSpan } from '../graphql/plugin/spanTracing';
import { errorMessage } from '../utils/errorUtils';
import { RedisService } from '../utils/redisUtils';

const PLAN_CACHE_TTL_SECONDS = Number(
  process.env.MEDUSA_PLAN_CACHE_TTL_SECONDS ?? 120,
);

type MedusaPlan = {
  id: string;
  key?: string;
  slug?: string;
  name?: string;
  title?: string;
  description?: string;
  price?: number;
  currency_code?: string;
  billing_cycle?: 'monthly' | 'yearly';
  role?: string;
  tier?: string;
  yearly_tokens?: number;
  features?: { items?: string[] } | Record<string, unknown> | null;
  qr_image?: string | null;
  deep_link?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
};

@Injectable()
export class MedusaPlanService {
  private readonly logger = new Logger(MedusaPlanService.name);
  private readonly medusaBaseUrl = (
    process.env.MEDUSA_BASE_URL || 'http://localhost:9000'
  ).replace(/\/+$/, '');

  constructor(private readonly redisService: RedisService) {}

  async getPlans(
    user: CurrentUserDto | undefined,
    publishableKey: string,
  ): Promise<PlanDto[]> {
    const plans = (await this.getMedusaPlans(publishableKey)).map((plan) =>
      this.toPlan(plan),
    );

    // When no user role is provided (e.g. an admin or internal caller), return
    // all plans unfiltered so the full catalogue is visible.
    if (!user) {
      return plans;
    }

    return plans.filter((plan) => plan.userRole === user.role);
  }

  async getPlan(
    planId: string,
    publishableKey: string,
    user?: CurrentUserDto,
  ): Promise<PlanDto> {
    const normalizedPlanId = planId?.trim();

    if (!normalizedPlanId) {
      throw new BadRequestException('planId is required');
    }

    if (normalizedPlanId.includes('{{') || normalizedPlanId.includes('}}')) {
      throw new BadRequestException(
        'planId is not resolved. Run the Medusa Plans request first or set medusaPlanId in Postman.',
      );
    }

    const plan = (await this.getMedusaPlans(publishableKey))
      .map((medusaPlan) => this.toPlan(medusaPlan))
      .find(
        (medusaPlan) =>
          medusaPlan.id === normalizedPlanId ||
          medusaPlan.key === normalizedPlanId ||
          medusaPlan.slug === normalizedPlanId,
      );

    if (!plan) {
      throw new NotFoundException(`Plan with id ${normalizedPlanId} not found`);
    }

    if (user && !plan.userRole) {
      throw new ForbiddenException('Plan is missing role metadata');
    }

    if (user && plan.userRole !== user.role) {
      throw new ForbiddenException('Plan is not available for this user role');
    }

    return plan;
  }

  private async getMedusaPlans(publishableKey: string): Promise<MedusaPlan[]> {
    const cacheKey = this.plansCacheKey(publishableKey);
    const cached = await this.redisService.get<MedusaPlan[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const response = await this.fetchJson<{
      plans?: MedusaPlan[];
      data?: { plans?: MedusaPlan[] };
    }>('/store/plans', publishableKey);
    const plans = response.data?.plans ?? response.plans ?? [];

    await this.redisService.set(cacheKey, plans, PLAN_CACHE_TTL_SECONDS);
    return plans;
  }

  private plansCacheKey(publishableKey: string): string {
    return `medusa:plans:${publishableKey}`;
  }

  private async fetchJson<T>(path: string, publishableKey: string): Promise<T> {
    let response: Response;

    try {
      response = await withSpan(
        'medusa.request',
        () =>
          fetch(`${this.medusaBaseUrl}${path}`, {
            headers: {
              'x-publishable-api-key': publishableKey,
            },
          }),
        { attributes: { 'medusa.path': path, 'http.method': 'GET' } },
      );
    } catch (error) {
      this.logger.error(
        `Medusa request failed path=${path}: ${errorMessage(error)}`,
      );

      throw new ServiceUnavailableException(
        'Medusa plan service is unavailable',
      );
    }

    const bodyText = await response.text();
    const body = this.parseJsonBody(bodyText);
    const message = this.getResponseMessage(body);

    if (response.status === 400) {
      this.logger.warn(
        `Medusa request rejected path=${path}: ${message ?? 'no message'}`,
      );

      throw new BadRequestException(
        message ?? `Medusa plan service rejected request ${path}`,
      );
    }

    if (response.status === 404) {
      this.logger.warn(`Medusa resource not found path=${path}`);

      throw new NotFoundException(message ?? 'Plan not found');
    }

    if (!response.ok) {
      this.logger.error(
        `Medusa request failed path=${path} status=${response.status}: ${message ?? 'no message'}`,
      );

      throw new ServiceUnavailableException(
        message ?? `Medusa plan service returned ${response.status}`,
      );
    }

    return body as T;
  }

  private parseJsonBody(bodyText: string): unknown {
    if (!bodyText) {
      return {};
    }

    try {
      return JSON.parse(bodyText);
    } catch {
      return { message: bodyText };
    }
  }

  private getResponseMessage(body: unknown): string | undefined {
    if (!body || typeof body !== 'object') {
      return undefined;
    }

    const message = (body as { message?: unknown; error?: unknown }).message;
    const error = (body as { message?: unknown; error?: unknown }).error;

    if (typeof message === 'string') {
      return message;
    }

    return typeof error === 'string' ? error : undefined;
  }

  private toPlan(plan: MedusaPlan): PlanDto {
    const metadata = plan.metadata ?? {};
    const features = this.toFeatures(plan);

    return {
      id: plan.id,
      key: plan.key,
      slug: plan.slug,
      name: plan.name ?? plan.title ?? plan.key ?? plan.id,
      tier: this.toTier(plan.tier ?? metadata.tier ?? metadata.tier, plan.key),
      userRole: this.toUserRole(
        plan.role ?? metadata.user_role ?? metadata.userRole,
      ),
      description: plan.description,
      price: Number(plan.price ?? 0),
      currency: plan.currency_code?.toUpperCase(),
      tokenCredit: this.toOptionalNumber(
        metadata.token_credit ?? metadata.tokenCredit ?? plan.yearly_tokens,
      ),
      billingCycle: this.toBillingCycle(
        metadata.billing_cycle ?? metadata.billingCycle,
        plan.billing_cycle,
      ),
      qrImage: plan.qr_image ?? undefined,
      deepLink: plan.deep_link ?? undefined,
      features,
      createdAt: plan.created_at,
      updatedAt: plan.updated_at,
    };
  }

  private toFeatures(plan: MedusaPlan): PlanFeatureDto[] {
    const rawItems = Array.isArray(
      (plan.features as { items?: unknown[] })?.items,
    )
      ? (plan.features as { items: unknown[] }).items
      : [];

    return rawItems.map((item, index) => ({
      feature: this.toSafeString(item),
      displayOrder: index + 1,
    }));
  }

  private toSafeString(value: unknown): string {
    if (typeof value === 'string') {
      return value;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }

    return '';
  }

  private toTier(value: unknown, fallbackKey?: string): PlanTier {
    const normalized = this.toSafeString(value ?? fallbackKey)
      .trim()
      .toUpperCase();

    if (
      normalized === 'FREE' ||
      normalized === 'STARTER' ||
      normalized === 'STANDARD' ||
      normalized === 'PRO'
    ) {
      return normalized;
    }

    if (normalized === 'BUSINESS') {
      return 'PRO';
    }

    return 'STANDARD';
  }

  private toUserRole(value: unknown): UserRole | undefined {
    const normalized = this.toSafeString(value).trim().toUpperCase();

    if (normalized === 'GARAGE' || normalized === 'MECHANIC') {
      return normalized;
    }

    if (normalized === 'CUSTOM' || normalized === 'CUSTOMER') {
      return 'CUSTOM';
    }

    return undefined;
  }

  private toBillingCycle(
    metadataCycle: unknown,
    interval?: unknown,
  ): BillingCycle {
    const normalized = this.toSafeString(metadataCycle).trim().toUpperCase();

    if (normalized === 'MONTHLY' || normalized === 'YEARLY') {
      return normalized;
    }

    const intervalStr = this.toSafeString(interval).trim().toLowerCase();
    if (intervalStr === 'month' || intervalStr === 'monthly') {
      return 'MONTHLY';
    }

    if (intervalStr === 'year' || intervalStr === 'yearly') {
      return 'YEARLY';
    }

    return 'YEARLY';
  }

  private toOptionalNumber(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }

    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
}
