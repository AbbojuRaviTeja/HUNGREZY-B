/**
 * Loads the restaurant catalog produced by the HUNGREZY-ML data pipeline.
 *
 *   npm run build
 *   npm run import:catalog -- --file D:/HUNGREZY-data/processed/restaurants_catalog.jsonl
 *   npm run import:catalog -- --file <path> --state PA --city Philadelphia
 *
 * Streams the JSON Lines file, validates every line against the catalog schema,
 * and upserts by yelpBusinessId in batches, so re-running it updates rows instead
 * of duplicating them. Lines that fail validation are counted and reported, never
 * silently imported.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { type Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  type CatalogFilter,
  catalogRecordSchema,
  matchesFilter,
  toRestaurantData,
  toTaxonomy,
} from './catalog.js';
import { ensureTaxonomy, normaliseNames } from '../restaurants/taxonomy.js';

const BATCH_SIZE = 500;
const MAX_REPORTED_ERRORS = 5;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      city: { type: 'string' },
      state: { type: 'string' },
    },
  });
  if (!values.file) throw new Error('--file is required');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');

  const filter: CatalogFilter = { city: values.city, state: values.state };
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  let read = 0;
  let invalid = 0;
  let skipped = 0;
  let imported = 0;
  let batch: {
    data: ReturnType<typeof toRestaurantData>;
    taxonomy: ReturnType<typeof toTaxonomy>;
  }[] = [];

  // One transaction per batch: restaurants, their categories and cuisines are
  // written together, so an interrupted import never leaves a restaurant
  // without its links. Taxonomy rows are ensured once per batch and the join
  // rows rewritten with two set-based statements, not per restaurant.
  const flush = async () => {
    if (batch.length === 0) return;
    await prisma.$transaction(
      async (tx) => {
        const ids: string[] = [];
        for (const { data } of batch) {
          const row = {
            ...data,
            attributes: data.attributes as Prisma.InputJsonValue,
            hours: data.hours as Prisma.InputJsonValue | undefined,
          };
          const saved = await tx.restaurant.upsert({
            where: { yelpBusinessId: data.yelpBusinessId },
            create: row,
            update: row,
            select: { id: true },
          });
          ids.push(saved.id);
        }
        const categoryIds = await ensureTaxonomy(
          tx,
          'category',
          batch.flatMap((b) => b.taxonomy.categories),
        );
        const cuisineIds = await ensureTaxonomy(
          tx,
          'cuisine',
          batch.flatMap((b) => b.taxonomy.cuisines),
        );
        await tx.restaurantCategory.deleteMany({
          where: { restaurantId: { in: ids } },
        });
        await tx.restaurantCuisine.deleteMany({
          where: { restaurantId: { in: ids } },
        });
        await tx.restaurantCategory.createMany({
          data: batch.flatMap((b, i) =>
            [...normaliseNames(b.taxonomy.categories).keys()].flatMap(
              (slug) => {
                const categoryId = categoryIds.get(slug);
                return categoryId ? [{ restaurantId: ids[i], categoryId }] : [];
              },
            ),
          ),
          skipDuplicates: true,
        });
        await tx.restaurantCuisine.createMany({
          data: batch.flatMap((b, i) =>
            [...normaliseNames(b.taxonomy.cuisines).keys()].flatMap((slug) => {
              const cuisineId = cuisineIds.get(slug);
              return cuisineId ? [{ restaurantId: ids[i], cuisineId }] : [];
            }),
          ),
          skipDuplicates: true,
        });
      },
      { timeout: 120_000 },
    );
    imported += batch.length;
    batch = [];
    process.stdout.write(
      `\rread ${read}  imported ${imported}  invalid ${invalid}`,
    );
  };

  const lines = createInterface({
    input: createReadStream(values.file, 'utf8'),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      read += 1;
      let parsed;
      try {
        parsed = catalogRecordSchema.safeParse(JSON.parse(line));
      } catch {
        parsed = null;
      }
      if (!parsed?.success) {
        invalid += 1;
        if (invalid <= MAX_REPORTED_ERRORS) {
          const reason = parsed
            ? parsed.error.issues[0]?.message
            : 'not valid JSON';
          console.error(`\nline ${read}: ${reason}`);
        }
        continue;
      }
      if (!matchesFilter(parsed.data, filter)) {
        skipped += 1;
        continue;
      }
      batch.push({
        data: toRestaurantData(parsed.data),
        taxonomy: toTaxonomy(parsed.data),
      });
      if (batch.length >= BATCH_SIZE) await flush();
    }
    await flush();
  } finally {
    await prisma.$disconnect();
  }
  console.log(
    `\nDone. read=${read} imported=${imported} skipped_by_filter=${skipped} invalid=${invalid}`,
  );
  if (invalid > 0) process.exitCode = 2;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
