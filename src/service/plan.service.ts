import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CurrentUserDto, PlanDto, PlanFeatureDto } from '../dto';
import { BillingCycle, PlanTier, sameRole, UserRole } from '../enum';
import { withSpan } from '../graphql/plugin/span-tracing';
import { errorMessage } from '../utils/error.util';
import { RedisService } from '../utils/redis.service';

/** How long one catalogue read answers every request. Default 5 minutes. */
const PLAN_CACHE_TTL_SECONDS = positiveSeconds(
  process.env.PLAN_CACHE_TTL_SECONDS,
  300,
);
/**
 * How often the catalogue is re-read in the background, before it expires,
 * so a request almost never finds the cache empty. Default: a minute before
 * the TTL ends (4 minutes for the 5-minute default).
 */
const PLAN_CACHE_REFRESH_SECONDS = positiveSeconds(
  process.env.PLAN_CACHE_REFRESH_SECONDS,
  Math.max(
    PLAN_CACHE_TTL_SECONDS - 60,
    Math.ceil(PLAN_CACHE_TTL_SECONDS * 0.8),
  ),
);
/** While the super admin is down, the last good catalogue is reused this long before asking again. */
const PLAN_FALLBACK_TTL_SECONDS = 30;
/** One background refresh per this window across every instance. */
const PLAN_REFRESH_LOCK_SECONDS = 30;
/**
 * A plan the app sent that differs from the cache forces a re-read at most
 * once per this window across every instance, so a client sending a stale or
 * forged plan cannot make each request call the super admin.
 */
const PLAN_RELOAD_GUARD_SECONDS = 30;

/** The super admin's internal plan API (it replaced Medusa's /store/plans). */
const PLANS_PATH = '/api/admin/internal/plans';
const PLANS_CACHE_KEY = 'plans:catalog';
/** No TTL: what is served when the super admin is down and the cache expired. */
const PLANS_LAST_GOOD_KEY = 'plans:catalog:last-good';
const PLANS_REFRESH_LOCK_KEY = 'plans:catalog:refresh-lock';
const PLANS_RELOAD_GUARD_KEY = 'plans:catalog:reload-guard';

function positiveSeconds(value: string | undefined, fallback: number): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}

/**
 * The plan fields the app read from the super admin and sent back on create /
 * change plan. Each one sent is compared with the cached catalogue; the
 * subscription is always built from the cached values, never from these.
 */
export interface ClaimedPlan {
  tier?: string;
  price?: number;
  currency?: string;
  tokenCredit?: number;
  billingCycle?: string;
}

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
  features?:
    | { items?: string[] | Record<string, string> }
    | Record<string, unknown>
    | null;
  qr_image?: string | null;
  deep_link?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
};

@Injectable()
export class PlanService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PlanService.name);
  // PLAN_SERVICE_URL / X-Service-Key: the super admin's base URL and the
  // X-Service-Key it issued to this service - env only, never a request.
  private readonly planServiceUrl = (process.env.PLAN_SERVICE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  private readonly planServiceKey = (process.env['X-Service-Key'] ?? '').trim();
  // The catalogue read in progress in this instance: requests that find the
  // cache empty at the same moment share it instead of each calling.
  private loading?: Promise<CatalogPlan[]>;
  private refreshTimer?: NodeJS.Timeout;

  constructor(private readonly redisService: RedisService) {}

  onModuleInit(): void {
    this.refreshTimer = setInterval(
      () => void this.refreshInBackground(),
      PLAN_CACHE_REFRESH_SECONDS * 1000,
    );
    // Never keeps the process alive on its own (shutdown, tests).
    this.refreshTimer.unref();
    this.logger.log(
      `Plan cache: ttl=${PLAN_CACHE_TTL_SECONDS}s, background refresh every ${PLAN_CACHE_REFRESH_SECONDS}s`,
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.refreshTimer);
  }

  /**
   * Re-reads the catalogue before the cache expires. Only the instance that
   * takes the Redis lock calls the super admin; the others skip this round.
   * A failure is logged and the current cache keeps serving until it expires.
   */
  async refreshInBackground(): Promise<void> {
    if (!this.planServiceUrl) {
      return;
    }

    try {
      const won = await this.redisService.setIfAbsent(
        PLANS_REFRESH_LOCK_KEY,
        1,
        PLAN_REFRESH_LOCK_SECONDS,
      );
      if (!won) {
        return;
      }

      const plans = await this.loadFromSuperAdmin();
      this.logger.log(
        `Plan cache refreshed in background: ${plans.length} plans`,
      );
    } catch (error) {
      this.logger.warn(
        `Background plan refresh failed: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * The plan the app wants, checked against the catalogue. Every field the
   * app sent (tier, price, currency, tokenCredit, billingCycle) must match the
   * cached plan. On a mismatch the catalogue is re-read once - the price may
   * just have changed in the super admin - and checked again; still different
   * is 409. The plan returned is always the catalogue's, never the app's.
   */
  async getVerifiedPlan(
    planId: string,
    user: CurrentUserDto,
    input: unknown,
  ): Promise<PlanDto> {
    const claimed = this.parseClaimedPlan(input);
    const plan = await this.getPlan(planId, user);

    const differences = this.planDifferences(plan, claimed);
    if (differences.length === 0) {
      return plan;
    }

    if (await this.reloadCatalog()) {
      const fresh = await this.getPlan(planId, user);
      if (this.planDifferences(fresh, claimed).length === 0) {
        return fresh;
      }
    }

    this.logger.warn(
      `Plan sent by the app does not match the catalogue planId=${plan.id} userId=${user.id} fields=${differences.join(',')}`,
    );
    throw new ConflictException('Plan has changed, please refresh');
  }

  async getPlans(user: CurrentUserDto | undefined): Promise<PlanDto[]> {
    const plans = (await this.getCatalogPlans()).map((plan) =>
      this.toPlan(plan),
    );

    // When no user role is provided (e.g. an admin or internal caller), return
    // all plans unfiltered so the full catalogue is visible.
    if (!user) {
      return plans;
    }

    // SSO's "user" matches a CUSTOMER plan (see sameRole).
    return plans.filter((plan) => sameRole(plan.userRole, user.role));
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

    if (user && !sameRole(plan.userRole, user.role)) {
      throw new ForbiddenException('Plan is not available for this user role');
    }

    return plan;
  }

  private async getCatalogPlans(): Promise<CatalogPlan[]> {
    // One catalogue for everyone: the key is this service's own, so the cache
    // is no longer split per caller-supplied key (nor named after one).
    const cached = await this.redisService.get<unknown>(PLANS_CACHE_KEY)
      .catch(() => undefined);
    if (cached) {
      return this.usablePlans(cached);
    }

    return this.loadOnce();
  }

  /**
   * Re-reads the catalogue now, bypassing the cache - at most once per
   * PLAN_RELOAD_GUARD_SECONDS across every instance. False when skipped.
   */
  private async reloadCatalog(): Promise<boolean> {
    const allowed = await this.redisService.setIfAbsent(
      PLANS_RELOAD_GUARD_KEY,
      1,
      PLAN_RELOAD_GUARD_SECONDS,
    );
    if (!allowed) {
      return false;
    }

    await this.loadOnce();
    return true;
  }

  /** One read at a time in this instance; concurrent callers share it. */
  private loadOnce(): Promise<CatalogPlan[]> {
    this.loading ??= this.loadWithFallback().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  /**
   * Reads the super admin. If it fails, the last good catalogue is served
   * (and cached briefly, so an outage does not mean one call per request).
   * With no last good catalogue the failure goes to the caller.
   */
  private async loadWithFallback(): Promise<CatalogPlan[]> {
    try {
      return await this.loadFromSuperAdmin();
    } catch (error) {
      const lastGood = await this.redisService
        .get<unknown>(PLANS_LAST_GOOD_KEY)
        .catch((): undefined => undefined);
      if (!lastGood) {
        throw error;
      }

      const plans = this.usablePlans(lastGood);
      this.logger.warn(
        `Plan service unavailable, serving the last good catalogue (${plans.length} plans): ${errorMessage(error)}`,
      );
      await this.redisService
        .set(PLANS_CACHE_KEY, plans, PLAN_FALLBACK_TTL_SECONDS)
        .catch((): undefined => undefined);
      return plans;
    }
  }

  /** Calls the super admin and stores the catalogue (and the last good copy). */
  private async loadFromSuperAdmin(): Promise<CatalogPlan[]> {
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

    await this.redisService.set(PLANS_CACHE_KEY, plans, PLAN_CACHE_TTL_SECONDS)
      .catch(() => this.logger.warn('Could not cache plan catalogue'));
    // An empty answer is cached like any other, but never replaces the last
    // good catalogue.
    if (plans.length > 0) {
      await this.redisService.set(PLANS_LAST_GOOD_KEY, plans)
        .catch(() => this.logger.warn('Could not cache last good plans'));
    }
    return plans;
  }

  /**
   * Reads the plan fields the app sent. Missing fields are not checked;
   * present ones must have the right type (400 otherwise).
   */
  private parseClaimedPlan(input: unknown): ClaimedPlan {
    const source =
      input !== null && typeof input === 'object'
        ? (input as Record<string, unknown>)
        : {};
    const claimed: ClaimedPlan = {};

    for (const field of ['tier', 'currency', 'billingCycle'] as const) {
      const value = source[field];
      if (value === undefined || value === null) {
        continue;
      }
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new BadRequestException(`${field} must be a non-empty string`);
      }
      claimed[field] = value.trim();
    }

    for (const field of ['price', 'tokenCredit'] as const) {
      const value = source[field];
      if (value === undefined || value === null) {
        continue;
      }
      const number =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim().length > 0
            ? Number(value)
            : Number.NaN;
      if (!Number.isFinite(number)) {
        throw new BadRequestException(`${field} must be a number`);
      }
      claimed[field] = number;
    }

    return claimed;
  }

  /** The names of the fields the app sent that differ from the catalogue plan. */
  private planDifferences(plan: PlanDto, claimed: ClaimedPlan): string[] {
    const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
    const differences: string[] = [];

    if (claimed.tier !== undefined && !same(claimed.tier, plan.tier)) {
      differences.push('tier');
    }
    if (claimed.price !== undefined && claimed.price !== plan.price) {
      differences.push('price');
    }
    if (
      claimed.currency !== undefined &&
      !same(claimed.currency, plan.currency ?? 'USD')
    ) {
      differences.push('currency');
    }
    if (
      claimed.tokenCredit !== undefined &&
      claimed.tokenCredit !== (plan.tokenCredit ?? 0)
    ) {
      differences.push('tokenCredit');
    }
    if (
      claimed.billingCycle !== undefined &&
      !same(claimed.billingCycle, plan.billingCycle)
    ) {
      differences.push('billingCycle');
    }

    return differences;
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
    const items = plan.features?.items;
    if (Array.isArray(items)) {
      return items.map((item, index) => ({
        feature: this.toSafeString(item),
        displayOrder: index + 1,
      }));
    }

    if (!items || typeof items !== 'object') return [];

    return Object.entries(items)
      .filter(
        ([key]) => /^[1-9]\d*$/.test(key) && Number.isSafeInteger(Number(key)),
      )
      .map(([key, item]) => ({
        feature: this.toSafeString(item),
        displayOrder: Number(key),
      }))
      .sort((a, b) => a.displayOrder - b.displayOrder);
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
