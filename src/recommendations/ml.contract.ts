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
});
export type MlRecommendRequest = z.infer<typeof mlRecommendRequestSchema>;

export const mlRecommendResponseSchema = z.object({
  model_version: z.string(),
  items: z.array(
    z.object({
      business_id: z.string(),
      score: z.number(),
      reason: z.string().optional(),
    }),
  ),
});
export type MlRecommendResponse = z.infer<typeof mlRecommendResponseSchema>;
