import { z } from 'zod';

/**
 * One line of yelp_academic_dataset_business.json (newline-delimited JSON).
 * Yelp encodes some values oddly (categories as one comma-separated string,
 * attribute values as Python literals like "u'free'" or "True"); we normalise
 * only what the backend queries and keep the rest raw.
 */
export const yelpBusinessSchema = z.object({
  business_id: z.string().min(1),
  name: z.string(),
  address: z.string().nullable().optional(),
  city: z.string(),
  state: z.string(),
  postal_code: z.string().nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  stars: z.number().nullable().optional(),
  review_count: z.number().int().nonnegative().default(0),
  is_open: z.number().int(),
  attributes: z.record(z.string(), z.unknown()).nullable().optional(),
  categories: z.string().nullable().optional(),
  hours: z.record(z.string(), z.string()).nullable().optional(),
});
export type YelpBusiness = z.infer<typeof yelpBusinessSchema>;

export interface ImportFilter {
  city?: string;
  state?: string;
  minReviews: number;
}

export function parseCategories(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  ];
}

/** RestaurantsPriceRange2 arrives as "2", "'2'" or "None". */
export function parsePriceLevel(
  attributes: Record<string, unknown> | null | undefined,
): number | null {
  const raw = attributes?.RestaurantsPriceRange2;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const level = Number.parseInt(String(raw).replace(/['"]/g, ''), 10);
  return level >= 1 && level <= 4 ? level : null;
}

export function isWanted(
  business: YelpBusiness,
  filter: ImportFilter,
): boolean {
  if (!parseCategories(business.categories).includes('Restaurants'))
    return false;
  if (business.review_count < filter.minReviews) return false;
  if (
    filter.city &&
    business.city.trim().toLowerCase() !== filter.city.toLowerCase()
  )
    return false;
  if (
    filter.state &&
    business.state.trim().toUpperCase() !== filter.state.toUpperCase()
  )
    return false;
  return true;
}

export function toRestaurantData(business: YelpBusiness) {
  const hasStars = business.stars !== null && business.stars !== undefined;
  return {
    yelpBusinessId: business.business_id,
    name: business.name.trim(),
    address: business.address?.trim() || null,
    city: business.city.trim(),
    state: business.state.trim(),
    postalCode: business.postal_code?.trim() || null,
    latitude: business.latitude,
    longitude: business.longitude,
    categories: parseCategories(business.categories),
    priceLevel: parsePriceLevel(business.attributes),
    attributes: business.attributes ?? undefined,
    hours: business.hours ?? undefined,
    isOpen: business.is_open === 1,
    yelpStars: hasStars ? business.stars : null,
    // A count without stars can't contribute to an average.
    yelpReviewCount: hasStars ? business.review_count : 0,
  };
}
