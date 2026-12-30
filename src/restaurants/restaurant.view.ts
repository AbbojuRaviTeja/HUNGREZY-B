import type { Prisma } from '../generated/prisma/client.js';
import { type RatingSummary, summarizeRating } from './rating.js';

export interface RestaurantSummary {
  id: string;
  yelpBusinessId: string | null;
  name: string;
  address: string | null;
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  categories: string[];
  cuisines: string[];
  priceLevel: number | null;
  isOpen: boolean;
  rating: RatingSummary;
  distanceMeters?: number;
}

export interface RestaurantDetails extends RestaurantSummary {
  postalCode: string | null;
  attributes: Prisma.JsonValue;
  hours: Prisma.JsonValue;
  deleted: boolean;
}

/** The relations every summary needs: two small joins through the M:N tables. */
export const summaryInclude = {
  categories: { select: { category: { select: { name: true } } } },
  cuisines: { select: { cuisine: { select: { name: true } } } },
} satisfies Prisma.RestaurantInclude;

export type SummaryRow = Prisma.RestaurantGetPayload<{
  include: typeof summaryInclude;
}>;

const byName = (a: string, b: string) => a.localeCompare(b);

export function toSummary(row: SummaryRow): RestaurantSummary {
  return {
    id: row.id,
    yelpBusinessId: row.yelpBusinessId,
    name: row.name,
    address: row.address,
    city: row.city,
    state: row.state,
    latitude: row.latitude,
    longitude: row.longitude,
    categories: row.categories.map((c) => c.category.name).sort(byName),
    cuisines: row.cuisines.map((c) => c.cuisine.name).sort(byName),
    priceLevel: row.priceLevel,
    isOpen: row.isOpen,
    rating: summarizeRating(row),
  };
}

export function toDetails(row: SummaryRow): RestaurantDetails {
  return {
    ...toSummary(row),
    postalCode: row.postalCode,
    attributes: row.attributes,
    hours: row.hours,
    deleted: row.deletedAt !== null,
  };
}
