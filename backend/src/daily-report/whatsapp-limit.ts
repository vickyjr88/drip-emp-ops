/**
 * Meta's messaging limit: how many different people the business may start a conversation with (send a template to, outside
 * their own 24-hour window) in any rolling 24 hours. It is set per business portfolio by Meta and rises with quality and
 * verification: 250 for an unverified business, then 2,000, 10,000, 100,000 and unlimited.
 *
 * Until Jan 2027 the shop used a fixed WHATSAPP_DAILY_SEND_CAP of 200 per Nairobi calendar day. A calendar day lets a send at
 * 23:00 and another at 08:00 count against different days while Meta counts both in the same 24 hours, and 200 fell short of
 * the real 250. These rules replace that: the limit comes from Meta, and what has been used is counted over the last 24 hours.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Meta's tier names (messaging_limit_tier / whatsapp_business_manager_messaging_limit) and what each allows. */
export const TIER_LIMITS: Record<string, number> = {
  TIER_50: 50,
  TIER_250: 250,
  TIER_1K: 1_000,
  TIER_2K: 2_000,
  TIER_10K: 10_000,
  TIER_100K: 100_000,
  TIER_UNLIMITED: Number.POSITIVE_INFINITY,
};

/** What a tier allows, or null when the value is missing or not one Meta is known to use. */
export function limitFromTier(tier: string | null | undefined): number | null {
  if (!tier) return null;
  const limit = TIER_LIMITS[tier.trim().toUpperCase()];
  return limit === undefined ? null : limit;
}

const positiveInt = (raw: string | undefined): number | null => {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

/** Used when Meta cannot be asked: WHATSAPP_MESSAGING_LIMIT (default 250, the limit of an unverified business). */
export function fallbackLimit(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInt(env.WHATSAPP_MESSAGING_LIMIT) ?? 250;
}

/** An optional lower ceiling the shop sets itself (WHATSAPP_DAILY_SEND_CAP); never raises the limit above Meta's. */
export function capOverride(env: NodeJS.ProcessEnv = process.env): number | null {
  return positiveInt(env.WHATSAPP_DAILY_SEND_CAP);
}

export type LimitSource = 'meta' | 'fallback';
export type MessagingLimit = { limit: number; tier: string | null; source: LimitSource; override: number | null };

/** The limit in force: Meta's tier when known, otherwise the fallback, and never above the shop's own ceiling. */
export function effectiveLimit(tier: string | null, env: NodeJS.ProcessEnv = process.env): MessagingLimit {
  const fromMeta = limitFromTier(tier);
  const override = capOverride(env);
  const base = fromMeta ?? fallbackLimit(env);
  return { limit: override === null ? base : Math.min(base, override), tier: fromMeta === null ? null : tier, source: fromMeta === null ? 'fallback' : 'meta', override };
}

/** The start of Meta's rolling window for a send at `now`. */
export function windowStart(now: Date): Date {
  return new Date(now.getTime() - DAY_MS);
}

/**
 * One person, however the number was written: Meta counts people, and the shop stores numbers as 0722..., 254722... or +254 722....
 * The last nine digits identify a Kenyan mobile; a foreign number keeps all its digits.
 */
export function personKey(phone: string | null | undefined): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 9) return null;
  if (digits.startsWith('254') || digits.startsWith('0') || digits.length === 9) return digits.slice(-9);
  return digits;
}

/** How many different people the numbers cover. */
export function countPeople(phones: Iterable<string | null | undefined>): number {
  const people = new Set<string>();
  for (const p of phones) {
    const key = personKey(p);
    if (key) people.add(key);
  }
  return people.size;
}

/** How many more people may be messaged now, keeping `reserve` of the limit back for another sender. */
export function remaining(limit: number, used: number, reserve = 0): number {
  if (!Number.isFinite(limit)) return Number.POSITIVE_INFINITY;
  return Math.max(0, limit - reserve - used);
}

/**
 * What marketing senders (outreach batches, the onboarding sequence, review requests) leave unused for cart follow-ups, which
 * may use the whole limit: LEAD_FOLLOWUP_RESERVE (default 40) while follow-ups are on, else nothing.
 */
export function followUpReserve(env: NodeJS.ProcessEnv = process.env): number {
  if ((env.LEAD_FOLLOWUP_ENABLED ?? 'true') === 'false') return 0;
  return positiveInt(env.LEAD_FOLLOWUP_RESERVE) ?? 40;
}
