import { z } from 'zod';

/**
 * One line of restaurants_catalog.jsonl, written by the HUNGREZY-ML data pipeline
 * (src/hungrezy_ml/data/export.py). The ML side has already cleaned and validated
 * the data (restaurant filter, coordinates, categories, price, attributes), so
 * importing this file means the database holds exactly the restaurants the models
 * were trained on: every ML recommendation can be resolved to a row here.
 *
 * The schema is strict about the fields we use and rejects an unknown catalog
 * version, so a format change on the ML side fails loudly instead of importing
 * half-understood data.
 */
export const SUPPORTED_CATALOG_VERSION = 1;

export const catalogRecordSchema = z.object({
  catalog_version: z.literal(SUPPORTED_CATALOG_VERSION),
  business_id: z.string().min(1).max(64),
  name: z.string(),
  address: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  postal_code: z.string().nullable(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  categories: z.array(z.string()),
  cuisines: z.array(z.string()),
  price_range: z.number().int().min(1).max(4).nullable(),
  is_open: z.boolean(),
  stars: z.number().min(1).max(5).nullable(),
  review_count: z.number().int().nonnegative(),
  hours: z.record(z.string(), z.string()).nullable(),
  attributes: z.record(
    z.string(),
    z.union([z.string(), z.boolean(), z.null()]),
  ),
});
export type CatalogRecord = z.infer<typeof catalogRecordSchema>;

export interface CatalogFilter {
  city?: string;
  state?: string;
}

/**
 * Optional narrowing at import time (e.g. one metro area for local development).
 * Not a second cleaning step: every record has already passed the ML pipeline.
 */
export function matchesFilter(
  record: CatalogRecord,
  filter: CatalogFilter,
): boolean {
  if (filter.city && record.city.toLowerCase() !== filter.city.toLowerCase())
    return false;
  if (filter.state && record.state.toUpperCase() !== filter.state.toUpperCase())
    return false;
  return true;
}

/** Categories and cuisines of a record: rows in Category / Cuisine plus join tables. */
export function toTaxonomy(record: CatalogRecord) {
  return { categories: record.categories, cuisines: record.cuisines };
}

/** Maps a catalog record to Restaurant columns. yelpBusinessId is the join key with the models. */
export function toRestaurantData(record: CatalogRecord) {
  const hasStars = record.stars !== null;
  return {
    yelpBusinessId: record.business_id,
    name: record.name.trim(),
    address: record.address?.trim() || null,
    city: record.city,
    state: record.state,
    postalCode: record.postal_code?.trim() || null,
    latitude: record.latitude,
    longitude: record.longitude,
    priceLevel: record.price_range,
    attributes: record.attributes,
    hours: record.hours ?? undefined,
    isOpen: record.is_open,
    yelpStars: hasStars ? record.stars : null,
    // A count without stars can't contribute to an average.
    yelpReviewCount: hasStars ? record.review_count : 0,
  };
}
