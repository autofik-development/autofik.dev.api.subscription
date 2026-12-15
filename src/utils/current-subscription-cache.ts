import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { CurrentUserDto, SubscriptionDto } from '../dto';
import type { RedisService } from '../utils/redis.service';

type Current = SubscriptionDto & { qrImage?: string; deepLink?: string };
const logger = new Logger('CurrentSubscriptionCache');
const keyFor = (userId: string) => 'subscription:me:v1:' + userId;
function currentTtlSeconds(): number {
  const raw = process.env.SUBSCRIPTION_ME_CACHE_TTL_SECONDS?.trim() ?? '';
  const seconds = Number(raw);
  return /^\d+$/.test(raw) && seconds > 0 && Number.isSafeInteger(seconds * 1000)
    ? seconds
    : 10;
}

export async function invalidateCurrent(redis: RedisService, userId: string) {
  try {
    await redis.del(keyFor(userId));
  } catch {
    logger.warn(
      'Current subscription eviction failed. The entry will expire automatically.',
    );
  }
}

function remainingMs(row: Current, user: CurrentUserDto): number {
  if (
    row?.status !== 'ACTIVE' ||
    row.userId !== user.id ||
    !row.id ||
    !row.planId ||
    !row.expAt
  )
    return 0;
  return Math.min(currentTtlSeconds() * 1000, Date.parse(row.expAt) - Date.now());
}

// A write deletes the reservation as well as any cached response. Only the
// original reader can replace its reservation, even across gateway replicas.
const publish = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
  end
  return 0`;

export async function currentSubscription(
  redis: RedisService,
  user: CurrentUserDto,
  load: () => Promise<Current>,
): Promise<Current> {
  if (!user.profileVerified) return load();
  const key = keyFor(user.id);
  const marker = randomUUID();
  let reserved = false;
  try {
    const cached = await redis.get<{ role: string; row: Current }>(key);
    if (cached?.role === user.role && remainingMs(cached.row, user) > 0) {
      return cached.row;
    }
    if (cached === undefined) {
      reserved = await redis.setIfAbsent(key, marker, 5);
    }
  } catch {
    logger.warn('Current subscription cache unavailable. Reading from source.');
  }

  const row = await load();
  const ttl = remainingMs(row, user);
  if (reserved && ttl > 0) {
    try {
      await redis
        .getClient()
        .eval(
          publish,
          1,
          key,
          JSON.stringify(marker),
          JSON.stringify({ role: user.role, row }),
          ttl,
        );
    } catch {
      logger.warn('Could not cache current subscription');
    }
  }
  return row;
}
