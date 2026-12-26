/**
 * Maps rows of the Interaction table to the JSON Lines format read by HUNGREZY-ML
 * (src/hungrezy_ml/data/app_events.py). This is how the models learn from people
 * using HUNGREZY, not only from the Yelp snapshot.
 *
 * Rules:
 * - Items are identified by yelpBusinessId, the ID the models were trained on.
 *   Restaurants without one (added in the app) are unknown to the models and are
 *   skipped, with a count.
 * - Users get an "app:" prefix, so an app user can never be mistaken for a Yelp user.
 * - REVIEW is not exported here: the star rating lives in the Review table and is
 *   explicit feedback, which the ML side handles separately from implicit events.
 * - event_id is the Interaction id, so re-importing an overlapping export is
 *   idempotent on the ML side.
 */
import type { InteractionType } from '../generated/prisma/client.js';

export const EXPORT_VERSION = 1;

export const EXPORTED_TYPES = [
  'IMPRESSION',
  'VIEW',
  'CLICK',
  'SAVE',
  'UNSAVE',
  'DISMISS',
] as const satisfies readonly InteractionType[];

export interface InteractionRow {
  id: bigint;
  userId: string;
  type: InteractionType;
  createdAt: Date;
  context: unknown;
  restaurant: { yelpBusinessId: string | null };
}

export interface AppEventRecord {
  export_version: typeof EXPORT_VERSION;
  event_id: string;
  user_id: string;
  business_id: string;
  event_type: Lowercase<(typeof EXPORTED_TYPES)[number]>;
  event_ts: string;
  rank: number | null;
  model_version: string | null;
}

export type SkipReason = 'not_in_ml_catalog' | 'type_not_exported';

function contextField(context: unknown, key: string): unknown {
  if (context && typeof context === 'object' && !Array.isArray(context)) {
    return (context as Record<string, unknown>)[key];
  }
  return undefined;
}

export function toAppEvent(
  row: InteractionRow,
): AppEventRecord | { skip: SkipReason } {
  if (!(EXPORTED_TYPES as readonly string[]).includes(row.type)) {
    return { skip: 'type_not_exported' };
  }
  const businessId = row.restaurant.yelpBusinessId;
  if (!businessId) return { skip: 'not_in_ml_catalog' };

  const rank = contextField(row.context, 'rank');
  const modelVersion = contextField(row.context, 'modelVersion');
  return {
    export_version: EXPORT_VERSION,
    event_id: row.id.toString(),
    user_id: `app:${row.userId}`,
    business_id: businessId,
    event_type: row.type.toLowerCase() as AppEventRecord['event_type'],
    event_ts: row.createdAt.toISOString(),
    rank:
      Number.isInteger(rank) && (rank as number) >= 0 ? (rank as number) : null,
    model_version: typeof modelVersion === 'string' ? modelVersion : null,
  };
}
