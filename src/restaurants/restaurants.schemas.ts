import { z } from 'zod';
import { pageQuerySchema } from '../common/pagination.js';

export const listRestaurantsQuerySchema = pageQuerySchema
  .extend({
    q: z.string().trim().min(2).max(100).optional(),
    city: z.string().trim().min(1).max(100).optional(),
    category: z.string().trim().min(1).max(50).optional(),
    priceLevel: z.coerce.number().int().min(1).max(4).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    // Near-me mode: set both lat and lng.
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radiusKm: z.coerce.number().positive().max(50).default(5),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: 'lat and lng must be given together',
    path: ['lng'],
  })
  .refine((v) => !(v.lat !== undefined && v.q !== undefined), {
    message: 'Text search (q) and near-me search (lat/lng) cannot be combined',
    path: ['q'],
  });
export type ListRestaurantsQuery = z.infer<typeof listRestaurantsQuerySchema>;

export const uuidSchema = z.uuid();

export const createRestaurantSchema = z.object({
  yelpBusinessId: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(50),
  postalCode: z.string().trim().max(20).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  categories: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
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
