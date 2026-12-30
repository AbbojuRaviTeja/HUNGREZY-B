import { z } from 'zod';

/**
 * The REST contract between HUNGREZY-B and the FastAPI ML service
 * (HUNGREZY-ML, Phase 9). This file is the spec the Python side implements.
 * Identifiers are Yelp business_ids, because that's what the models were
 * trained on; app users are not Yelp users, so the ML service never looks a
 * user up by id: it builds the user's vector from the profile sent here
 * (onboarding preferences + recent interactions), which is how cold start is
 * handled.
 *
 * The optional `context` carries where and when the user is asking: the
 * location drives geographic candidates and distance decay, radius_km is a
 * hard filter, hour (the user's local hour) feeds time-of-day relevance and
 * diversity (0..1) trades relevance for variety in the list. Location is
 * optional so hour and diversity can be sent without one.
 *
 * POST {ML_SERVICE_URL}/v1/recommendations      body: MlRecommendRequest
 * GET  {ML_SERVICE_URL}/v1/restaurants/{business_id}/similar?k=20
 * GET  {ML_SERVICE_URL}/health
 * All return MlRecommendResponse except /health.
 */
export const mlInteractionSchema = z.object({
  business_id: z.string(),
  type: z.enum(['VIEW', 'CLICK', 'SAVE', 'UNSAVE', 'DISMISS', 'REVIEW']),
  weight: z.number(),
  timestamp: z.string(),
});

export const mlContextSchema = z
  .object({
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    radius_km: z.number().positive().max(500).optional(),
    hour: z.number().int().min(0).max(23).optional(),
    diversity: z.number().min(0).max(1).optional(),
  })
  .refine((v) => (v.latitude === undefined) === (v.longitude === undefined), {
    message: 'latitude and longitude must be given together',
  })
  .refine((v) => v.radius_km === undefined || v.latitude !== undefined, {
    message: 'radius_km needs a location',
  });
export type MlContext = z.infer<typeof mlContextSchema>;

export const mlRecommendRequestSchema = z.object({
  user_id: z.string(),
  k: z.number().int().positive(),
  profile: z.object({
    cuisines: z.array(z.string()),
    price_levels: z.array(z.number().int()),
    dietary: z.array(z.string()),
    interactions: z.array(mlInteractionSchema),
  }),
  exclude_business_ids: z.array(z.string()),
  context: mlContextSchema.optional(),
});
export type MlRecommendRequest = z.infer<typeof mlRecommendRequestSchema>;

export const mlRecommendResponseSchema = z.object({
  model_version: z.string(),
  items: z.array(
    z.object({
      business_id: z.string(),
      score: z.number(),
      reason: z
        .string()
        .nullish()
        .transform((v) => v ?? undefined),
      // Candidate source that contributed most (content, collaborative,
      // matrix_factorization, popularity, geographic, similarity). Optional, so
      // an older ML service still satisfies the contract.
      source: z
        .string()
        .nullish()
        .transform((v) => v ?? undefined),
    }),
  ),
});
export type MlRecommendResponse = z.infer<typeof mlRecommendResponseSchema>;
