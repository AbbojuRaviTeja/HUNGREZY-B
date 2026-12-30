import { slugify } from '../common/slug.js';
import type { Prisma } from '../generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;
export type TaxonomyKind = 'category' | 'cuisine';

/** Unique by slug, first spelling wins; blank names are dropped. */
export function normaliseNames(names: readonly string[]): Map<string, string> {
  const bySlug = new Map<string, string>();
  for (const raw of names) {
    const name = raw.trim();
    const slug = slugify(name);
    if (slug && !bySlug.has(slug)) bySlug.set(slug, name);
  }
  return bySlug;
}

/**
 * Makes sure every name exists in Category or Cuisine and returns slug -> id.
 * createMany with skipDuplicates is one INSERT ... ON CONFLICT DO NOTHING, so
 * concurrent imports of the same name cannot fail on the unique constraint.
 */
export async function ensureTaxonomy(
  tx: Tx,
  kind: TaxonomyKind,
  names: readonly string[],
): Promise<Map<string, number>> {
  const bySlug = normaliseNames(names);
  if (bySlug.size === 0) return new Map();
  const data = [...bySlug].map(([slug, name]) => ({ slug, name }));
  const slugs = [...bySlug.keys()];
  if (kind === 'category') {
    await tx.category.createMany({ data, skipDuplicates: true });
    const rows = await tx.category.findMany({ where: { slug: { in: slugs } } });
    return new Map(rows.map((row) => [row.slug, row.id]));
  }
  await tx.cuisine.createMany({ data, skipDuplicates: true });
  const rows = await tx.cuisine.findMany({ where: { slug: { in: slugs } } });
  return new Map(rows.map((row) => [row.slug, row.id]));
}

/** Replaces a restaurant's categories and/or cuisines (undefined = leave unchanged). */
export async function setRestaurantTaxonomy(
  tx: Tx,
  restaurantId: string,
  input: { categories?: readonly string[]; cuisines?: readonly string[] },
): Promise<void> {
  if (input.categories) {
    const ids = await ensureTaxonomy(tx, 'category', input.categories);
    await tx.restaurantCategory.deleteMany({ where: { restaurantId } });
    await tx.restaurantCategory.createMany({
      data: [...ids.values()].map((categoryId) => ({
        restaurantId,
        categoryId,
      })),
    });
  }
  if (input.cuisines) {
    const ids = await ensureTaxonomy(tx, 'cuisine', input.cuisines);
    await tx.restaurantCuisine.deleteMany({ where: { restaurantId } });
    await tx.restaurantCuisine.createMany({
      data: [...ids.values()].map((cuisineId) => ({ restaurantId, cuisineId })),
    });
  }
}
