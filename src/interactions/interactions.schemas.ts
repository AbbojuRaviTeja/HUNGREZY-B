import { z } from 'zod';
import { pageQuerySchema } from '../common/pagination.js';

/**
 * Where the user saw the restaurant. Analytics uses this to compute
 * recommendation click-through rate per source and model version.
 */
export const interactionContextSchema = z
  .object({
    source: z.enum([
      'recommendation',
      'similar',
      'search',
      'nearby',
      'saved',
      'detail',
    ]),
    rank: z.number().int().min(0).max(1000).optional(),
    modelVersion: z.string().max(100).optional(),
    requestId: z.string().max(100).optional(),
  })
  .strict();

// SAVE, UNSAVE and REVIEW are recorded by the server as side effects of those
// endpoints, so a client can't fabricate them.
export const clientInteractionSchema = z.object({
  restaurantId: z.uuid(),
  type: z.enum(['IMPRESSION', 'VIEW', 'CLICK', 'DISMISS']),
  context: interactionContextSchema.optional(),
});

/** Batched, because one recommendation list produces many impressions. */
export const recordInteractionsSchema = z.object({
  events: z.array(clientInteractionSchema).min(1).max(100),
});
export type RecordInteractionsInput = z.infer<typeof recordInteractionsSchema>;

export const listSavedQuerySchema = pageQuerySchema;
export type ListSavedQuery = z.infer<typeof listSavedQuerySchema>;
