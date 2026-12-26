import { z } from 'zod';

const tag = z.string().trim().min(1).max(50);

export const preferencesSchema = z
  .object({
    cuisines: z.array(tag).max(20).default([]),
    priceLevels: z.array(z.number().int().min(1).max(4)).max(4).default([]),
    dietary: z.array(tag).max(10).default([]),
    homeLatitude: z.number().min(-90).max(90).nullable().default(null),
    homeLongitude: z.number().min(-180).max(180).nullable().default(null),
    maxDistanceKm: z.number().positive().max(100).default(10),
  })
  .refine(
    (value) => (value.homeLatitude === null) === (value.homeLongitude === null),
    {
      message: 'homeLatitude and homeLongitude must be set together',
      path: ['homeLongitude'],
    },
  )
  .transform((value) => ({
    ...value,
    // Deduplicate, so ["Thai", "Thai"] doesn't double-weight a cuisine downstream.
    cuisines: [...new Set(value.cuisines)],
    priceLevels: [...new Set(value.priceLevels)].sort((a, b) => a - b),
    dietary: [...new Set(value.dietary)],
  }));
export type PreferencesInput = z.infer<typeof preferencesSchema>;
