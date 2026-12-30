/**
 * Loads the synthetic demo data from seed-data.ts. Idempotent: ids are
 * deterministic and every write is an upsert or an insert that skips
 * duplicates, so running it again changes nothing.
 *
 *   npm run build && npm run db:seed
 *
 * Refuses to run when NODE_ENV=production. Demo users sign in with
 * SEED_USER_PASSWORD (default "demo-password-123", development only).
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import { PrismaClient } from '../generated/prisma/client.js';
import {
  ensureTaxonomy,
  setRestaurantTaxonomy,
} from '../restaurants/taxonomy.js';
import { buildSeedData } from './seed-data.js';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed a production database');
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const password = process.env.SEED_USER_PASSWORD ?? 'demo-password-123';
  if (password.length < 8)
    throw new Error('SEED_USER_PASSWORD must be 8+ characters');

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  // A fixed anchor keeps timestamps (and so the data) identical between runs.
  const data = buildSeedData(new Date('2026-12-30T12:00:00.000Z'));
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

  try {
    await prisma.$transaction(
      async (tx) => {
        await ensureTaxonomy(
          tx,
          'category',
          data.restaurants.flatMap((r) => r.categories),
        );
        await ensureTaxonomy(
          tx,
          'cuisine',
          data.restaurants.flatMap((r) => r.cuisines),
        );

        for (const r of data.restaurants) {
          const fields = {
            name: r.name,
            address: r.address,
            city: r.city,
            state: r.state,
            postalCode: r.postalCode,
            latitude: r.latitude,
            longitude: r.longitude,
            priceLevel: r.priceLevel,
            isOpen: r.isOpen,
            deletedAt: r.deleted ? new Date('2026-12-29T00:00:00.000Z') : null,
          };
          await tx.restaurant.upsert({
            where: { id: r.id },
            create: { id: r.id, ...fields },
            update: fields,
          });
          await setRestaurantTaxonomy(tx, r.id, r);
          for (const menu of r.menus) {
            await tx.menu.upsert({
              where: { id: menu.id },
              create: {
                id: menu.id,
                restaurantId: r.id,
                name: menu.name,
                position: menu.position,
              },
              update: { name: menu.name, position: menu.position },
            });
            await tx.menuItem.createMany({
              data: menu.items.map((item) => ({ ...item, menuId: menu.id })),
              skipDuplicates: true,
            });
          }
        }

        for (const u of data.users) {
          await tx.user.upsert({
            where: { id: u.id },
            create: { id: u.id, email: u.email, role: u.role, passwordHash },
            update: { email: u.email, role: u.role },
          });
          await tx.userProfile.upsert({
            where: { userId: u.id },
            create: {
              userId: u.id,
              displayName: u.displayName,
              homeCity: u.homeCity,
            },
            update: { displayName: u.displayName, homeCity: u.homeCity },
          });
          if (!u.preference) continue;
          const { cuisines, ...pref } = u.preference;
          await tx.userPreference.upsert({
            where: { userId: u.id },
            create: { userId: u.id, ...pref },
            update: pref,
          });
          const ids = await ensureTaxonomy(tx, 'cuisine', cuisines);
          await tx.userCuisinePreference.deleteMany({
            where: { userId: u.id },
          });
          await tx.userCuisinePreference.createMany({
            data: [...ids.values()].map((cuisineId) => ({
              userId: u.id,
              cuisineId,
            })),
          });
        }

        await tx.review.createMany({
          data: data.reviews,
          skipDuplicates: true,
        });
        await tx.savedRestaurant.createMany({
          data: data.saved,
          skipDuplicates: true,
        });

        const model = await tx.modelVersion.upsert({
          where: { version: data.modelVersion },
          create: { version: data.modelVersion },
          update: {},
        });
        const { impressions, feedback, ...request } = data.request;
        await tx.recommendationRequest.upsert({
          where: { id: request.id },
          create: {
            ...request,
            kind: 'PERSONALIZED',
            modelVersionId: model.id,
            fallback: false,
            usedLocation: true,
            latencyMs: 42,
          },
          update: {},
        });
        await tx.recommendationImpression.createMany({
          data: impressions.map((i) => ({ ...i, requestId: request.id })),
          skipDuplicates: true,
        });
        await tx.recommendationFeedback.createMany({
          data: feedback.map((f) => ({
            ...f,
            requestId: request.id,
            userId: request.userId,
          })),
          skipDuplicates: true,
        });
        await tx.interaction.createMany({
          data: data.interactions.map((e) => ({
            ...e,
            createdAt: e.occurredAt,
          })),
          skipDuplicates: true,
        });

        // Review aggregates are normally kept by ReviewsService in the same
        // transaction as the review; here they're recomputed from the rows.
        // The ratingAvg trigger then refreshes the combined average.
        await tx.$executeRaw`
          UPDATE "Restaurant" r
          SET "ratingSum" = COALESCE(s.sum, 0), "ratingCount" = COALESCE(s.count, 0)
          FROM (
            SELECT r2.id, SUM(v.rating)::int AS sum, COUNT(v.id)::int AS count
            FROM "Restaurant" r2 LEFT JOIN "Review" v ON v."restaurantId" = r2.id
            WHERE r2.id = ANY(${data.restaurants.map((x) => x.id)}::uuid[])
            GROUP BY r2.id
          ) s
          WHERE r.id = s.id`;
      },
      { timeout: 60_000 },
    );

    const counts = await Promise.all([
      prisma.restaurant.count(),
      prisma.user.count(),
      prisma.review.count(),
      prisma.interaction.count(),
    ]);
    console.log(
      `Seeded. Totals now: ${counts[0]} restaurants, ${counts[1]} users, ` +
        `${counts[2]} reviews, ${counts[3]} interactions. ` +
        `Demo sign-in: demo1@example.com / admin@example.com.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
