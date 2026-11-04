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
  process.env.PLAN_CACHE_TTL_SECONDS ?? 120,
);

/** The super admin's internal plan API (it replaced Medusa's /store/plans). */
const PLANS_PATH = '/api/admin/internal/plans';
const PLANS_CACHE_KEY = 'plans:catalog';

type CatalogPlan = {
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
export class PlanService {
  private readonly logger = new Logger(PlanService.name);
  // PLAN_SERVICE_URL / PLAN_SERVICE_KEY: the super admin's base URL and the
  // X-Service-Key it issued to this service - env only, never a request.
  private readonly planServiceUrl = (process.env.PLAN_SERVICE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  private readonly planServiceKey = (process.env.PLAN_SERVICE_KEY ?? '').trim();

  constructor(private readonly redisService: RedisService) {}

  async getPlans(user: CurrentUserDto | undefined): Promise<PlanDto[]> {
    const plans = (await this.getCatalogPlans()).map((plan) =>
      this.toPlan(plan),
    );

    // When no user role is provided (e.g. an admin or internal caller), return
    // all plans unfiltered so the full catalogue is visible.
    if (!user) {
      return plans;
    }

    return plans.filter((plan) => plan.userRole === user.role);
  }

  async getPlan(planId: string, user?: CurrentUserDto): Promise<PlanDto> {
    const normalizedPlanId =
      typeof planId === 'string' ? planId.trim() : undefined;

    if (!normalizedPlanId) {
      throw new BadRequestException('planId is required');
    }

    if (normalizedPlanId.includes('{{') || normalizedPlanId.includes('}}')) {
      throw new BadRequestException(
        'planId is not resolved. Run the List Plans request first or set the plan id in Postman.',
      );
    }

    const plan = (await this.getCatalogPlans())
      .map((catalogPlan) => this.toPlan(catalogPlan))
      .find(
        (catalogPlan) =>
          catalogPlan.id === normalizedPlanId ||
          catalogPlan.key === normalizedPlanId ||
          catalogPlan.slug === normalizedPlanId,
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

  private async getCatalogPlans(): Promise<CatalogPlan[]> {
    // One catalogue for everyone: the key is this service's own, so the cache
    // is no longer split per caller-supplied key (nor named after one).
    const cached = await this.redisService.get<unknown>(PLANS_CACHE_KEY);
    if (cached) {
      return this.usablePlans(cached);
    }

    const response = await this.fetchJson<{
      plans?: CatalogPlan[];
      data?: { plans?: CatalogPlan[] };
    }>(PLANS_PATH);
    // The catalogue is untrusted JSON: a null body, a non-object body or a
    // malformed entry must neither crash the request nor reach a transaction.
    const body: { plans?: unknown; data?: { plans?: unknown } } =
      response !== null && typeof response === 'object' ? response : {};
    const data =
      body.data !== null && typeof body.data === 'object' ? body.data : {};
    const plans = this.usablePlans(data.plans ?? body.plans);

    await this.redisService.set(PLANS_CACHE_KEY, plans, PLAN_CACHE_TTL_SECONDS);
    return plans;
  }

  /** Keeps only entries that can be safely mapped and priced; skips the rest. */
  private usablePlans(candidate: unknown): CatalogPlan[] {
    if (!Array.isArray(candidate)) {
      return [];
    }

    return candidate.filter((entry): entry is CatalogPlan => {
      const usable = this.isUsablePlan(entry);
      if (!usable) {
        this.logger.warn('Skipping a malformed plan from the plan catalogue');
      }
      return usable;
    });
  }

  private isUsablePlan(entry: unknown): boolean {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return false;
    }

    const plan = entry as CatalogPlan;
    if (typeof plan.id !== 'string' || plan.id.trim().length === 0) {
      return false;
    }

    // The price becomes the amount a user is asked to pay: it must be a real,
    // finite, non-negative number.
    const price = this.parsePrice(plan.price);
    if (!Number.isFinite(price) || price < 0) {
      return false;
    }

    try {
      this.toPlan(plan);
      return true;
    } catch {
      return false;
    }
  }

  private parsePrice(value: unknown): number {
    if (value === undefined || value === null) {
      return 0;
    }

    if (typeof value === 'number') {
      return value;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      return Number(value);
    }

    return Number.NaN;
  }

  private async fetchJson<T>(path: string): Promise<T> {
    let response: Response;

    if (!this.planServiceUrl) {
      this.logger.error('PLAN_SERVICE_URL is not set; plans cannot be read');
      throw new ServiceUnavailableException('Plan service is not configured');
    }

    try {
      response = await withSpan(
        'plan_service.request',
        () =>
          fetch(`${this.planServiceUrl}${path}`, {
            headers: {
              'X-Service-Key': this.planServiceKey,
            },
          }),
        { attributes: { 'plan_service.path': path, 'http.method': 'GET' } },
      );
    } catch (error) {
      this.logger.error(
        `Plan service request failed path=${path}: ${errorMessage(error)}`,
      );

      throw new ServiceUnavailableException('Plan service is unavailable');
    }

    const bodyText = await response.text();
    const body = this.parseJsonBody(bodyText);
    const message = this.getResponseMessage(body);

    if (response.status === 400) {
      this.logger.warn(
        `Plan service request rejected path=${path}: ${message ?? 'no message'}`,
      );

      throw new BadRequestException(
        message ?? `Plan service rejected request ${path}`,
      );
    }

    if (response.status === 404) {
      this.logger.warn(`Plan service resource not found path=${path}`);

      throw new NotFoundException(message ?? 'Plan not found');
    }

    if (!response.ok) {
      this.logger.error(
        `Plan service request failed path=${path} status=${response.status}: ${message ?? 'no message'}`,
      );

      throw new ServiceUnavailableException(
        message ?? `Plan service returned ${response.status}`,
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

  private toPlan(plan: CatalogPlan): PlanDto {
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
      price: this.parsePrice(plan.price),
      currency:
        typeof plan.currency_code === 'string'
          ? plan.currency_code.toUpperCase()
          : undefined,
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

  private toFeatures(plan: CatalogPlan): PlanFeatureDto[] {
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

    const tierByNormalized: Record<string, PlanTier> = {
      FREE: 'Free',
      STARTER: 'Starter',
      STANDARD: 'Standard',
      PRO: 'Pro',
      ACTIVE: 'Active',
      UNLIMITED: 'Unlimited',
      BASIC: 'Basic',
      PREMIUM: 'Premium',
      BUSINESS: 'Pro',
    };

    return tierByNormalized[normalized] ?? 'Standard';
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
