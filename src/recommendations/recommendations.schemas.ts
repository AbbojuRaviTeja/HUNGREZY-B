import { z } from 'zod';

export const feedQuerySchema = z
  .object({
    k: z.coerce.number().int().min(1).max(50).default(20),
    category: z.string().trim().min(1).max(50).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radiusKm: z.coerce.number().positive().max(50).optional(),
    // The user's local hour (0-23): the server's clock is in the wrong timezone.
    hour: z.coerce.number().int().min(0).max(23).optional(),
    // 0 = most relevant first, 1 = as varied as possible.
    diversity: z.coerce.number().min(0).max(1).optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: 'lat and lng must be given together',
    path: ['lng'],
  });
export type FeedQuery = z.infer<typeof feedQuerySchema>;

export const similarQuerySchema = z.object({
  k: z.coerce.number().int().min(1).max(50).default(10),
});
export type SimilarQuery = z.infer<typeof similarQuerySchema>;
