/**
 * Exports app interactions for retraining in HUNGREZY-ML.
 *
 *   npm run build
 *   npm run export:interactions -- --out D:/HUNGREZY-data/app/interactions.jsonl
 *   npm run export:interactions -- --out <path> --after-id 12345
 *
 * Reads the Interaction table in id order with keyset pagination (WHERE id > last),
 * which stays fast on a large table and never skips or repeats rows the way OFFSET
 * can while new rows arrive. --after-id makes exports incremental: pass the
 * last_id printed by the previous run. Then on the ML side:
 *
 *   uv run python -m hungrezy_ml.data.app_events <path>
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { createWriteStream } from 'node:fs';
import { rename } from 'node:fs/promises';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { PrismaClient } from '../generated/prisma/client.js';
import {
  EXPORTED_TYPES,
  type SkipReason,
  toAppEvent,
} from './interaction-export.js';

const PAGE_SIZE = 5000;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, 'after-id': { type: 'string' } },
  });
  if (!values.out) throw new Error('--out is required');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  let lastId = BigInt(values['after-id'] ?? '0');

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  // Write to a temp file and rename, so a crash never leaves a half-written export.
  const tmp = `${values.out}.tmp`;
  const out = createWriteStream(tmp, 'utf8');
  let written = 0;
  const skipped: Record<SkipReason, number> = {
    not_in_ml_catalog: 0,
    type_not_exported: 0,
  };

  try {
    for (;;) {
      const page = await prisma.interaction.findMany({
        where: { id: { gt: lastId }, type: { in: [...EXPORTED_TYPES] } },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        select: {
          id: true,
          userId: true,
          type: true,
          createdAt: true,
          context: true,
          restaurant: { select: { yelpBusinessId: true } },
        },
      });
      if (page.length === 0) break;
      for (const row of page) {
        const event = toAppEvent(row);
        if ('skip' in event) {
          skipped[event.skip] += 1;
          continue;
        }
        if (!out.write(`${JSON.stringify(event)}\n`)) await once(out, 'drain');
        written += 1;
      }
      lastId = page[page.length - 1].id;
    }
    out.end();
    await once(out, 'finish');
    await rename(tmp, values.out);
  } finally {
    await prisma.$disconnect();
  }
  console.log(
    `Done. written=${written} skipped_not_in_ml_catalog=${skipped.not_in_ml_catalog} last_id=${lastId}`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
