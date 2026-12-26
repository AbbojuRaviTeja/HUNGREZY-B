/**
 * Loads Yelp businesses into the Restaurant table.
 *
 *   npm run build
 *   node dist/scripts/import-yelp.js --file data/yelp_academic_dataset_business.json \
 *        --state PA --city Philadelphia --min-reviews 5
 *
 * Streams the file line by line (it's ~120 MB), keeps restaurants that match
 * the filter, and upserts by yelpBusinessId in batches, so re-running it
 * updates rows instead of duplicating them. Use the same filter as the ML
 * pipeline in HUNGREZY-ML so the catalog and the models cover the same places.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { type Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  type ImportFilter,
  isWanted,
  toRestaurantData,
  yelpBusinessSchema,
} from './yelp-business.js';

const BATCH_SIZE = 500;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      city: { type: 'string' },
      state: { type: 'string' },
      'min-reviews': { type: 'string', default: '0' },
    },
  });
  if (!values.file) throw new Error('--file is required');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');

  const filter: ImportFilter = {
    city: values.city,
    state: values.state,
    minReviews: Number(values['min-reviews']),
  };
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  let read = 0;
  let invalid = 0;
  let imported = 0;
  let batch: ReturnType<typeof toRestaurantData>[] = [];

  const flush = async () => {
    if (batch.length === 0) return;
    await prisma.$transaction(
      batch.map((data) => {
        const row = {
          ...data,
          attributes: data.attributes as Prisma.InputJsonValue | undefined,
          hours: data.hours as Prisma.InputJsonValue | undefined,
        };
        return prisma.restaurant.upsert({
          where: { yelpBusinessId: data.yelpBusinessId },
          create: row,
          update: row,
        });
      }),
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
  for await (const line of lines) {
    if (!line.trim()) continue;
    read += 1;
    let parsed;
    try {
      parsed = yelpBusinessSchema.safeParse(JSON.parse(line));
    } catch {
      invalid += 1;
      continue;
    }
    if (!parsed.success) {
      invalid += 1;
      continue;
    }
    if (!isWanted(parsed.data, filter)) continue;
    batch.push(toRestaurantData(parsed.data));
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();
  await prisma.$disconnect();
  console.log(`\nDone. read=${read} imported=${imported} invalid=${invalid}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
