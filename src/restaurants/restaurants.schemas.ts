import { z } from 'zod';
import { pageQuerySchema } from '../common/pagination.js';
import { slugify } from '../common/slug.js';

const slugParam = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .transform(slugify)
  .refine((s) => s.length > 0, 'Invalid name');

export const RESTAURANT_SORTS = [
  'popular', // most reviewed first
  'rating', // combined rating, best first; unrated restaurants are left out
  'name',
  'newest',
  'distance', // near-me mode only (lat/lng), the default there
] as const;

export const listRestaurantsQuerySchema = pageQuerySchema
  .extend({
    q: z.string().trim().min(2).max(100).optional(),
    city: z.string().trim().min(1).max(100).optional(),
    // Cuisine or category by name or slug: "Sushi Bars" and "sushi-bars" both work.
    cuisine: slugParam.optional(),
    category: slugParam.optional(),
    minPrice: z.coerce.number().int().min(1).max(4).optional(),
    maxPrice: z.coerce.number().int().min(1).max(4).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    // Near-me mode: set both lat and lng.
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radiusKm: z.coerce.number().positive().max(50).default(5),
    sort: z.enum(RESTAURANT_SORTS).optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: 'lat and lng must be given together',
    path: ['lng'],
  })
  .refine((v) => !(v.lat !== undefined && v.q !== undefined), {
    message: 'Text search (q) and near-me search (lat/lng) cannot be combined',
    path: ['q'],
  })
  .refine(
    (v) =>
      v.minPrice === undefined ||
      v.maxPrice === undefined ||
      v.minPrice <= v.maxPrice,
    { message: 'minPrice must not exceed maxPrice', path: ['maxPrice'] },
  )
  .refine(
    (v) =>
      v.lat === undefined
        ? v.sort !== 'distance'
        : v.sort === undefined || v.sort === 'distance',
    {
      message:
        'sort=distance needs lat/lng, and near-me results are always by distance',
      path: ['sort'],
    },
  );
export type ListRestaurantsQuery = z.infer<typeof listRestaurantsQuerySchema>;

export const uuidSchema = z.uuid();

const names = z.array(z.string().trim().min(1).max(60)).max(30);

export const createRestaurantSchema = z.object({
  yelpBusinessId: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(50),
  postalCode: z.string().trim().max(20).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  categories: names.default([]),
  cuisines: names.default([]),
  priceLevel: z.number().int().min(1).max(4).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  hours: z.record(z.string(), z.string()).optional(),
  isOpen: z.boolean().default(true),
});
export type CreateRestaurantInput = z.infer<typeof createRestaurantSchema>;

export const updateRestaurantSchema = createRestaurantSchema
  .omit({ yelpBusinessId: true })
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    'Provide at least one field',
  );
export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;

export const listMenusQuerySchema = z.object({
  // Query strings are text: z.coerce.boolean() would read "false" as true.
  includeUnavailable: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const createMenuSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  position: z.number().int().min(0).max(1000).default(0),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(500).optional(),
        priceCents: z.number().int().min(0).max(10_000_000),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, 'ISO 4217 code, e.g. USD')
          .default('USD'),
        dietaryTags: z
          .array(z.string().trim().min(1).max(30))
          .max(10)
          .default([]),
        isAvailable: z.boolean().default(true),
        position: z.number().int().min(0).max(1000).default(0),
      }),
    )
    .max(200)
    .default([]),
});
export type CreateMenuInput = z.infer<typeof createMenuSchema>;
