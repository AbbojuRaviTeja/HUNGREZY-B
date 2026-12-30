-- Normalised catalogue (categories, cuisines, menus), user profiles, idempotent
-- interaction ingestion and recommendation tracking (requests, impressions,
-- feedback, model versions). Existing data is carried over before any column is
-- dropped. See docs/database.md.

-- Trigram index support for restaurant name search (ILIKE '%...%').
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "Surface" AS ENUM ('RECOMMENDATION', 'SIMILAR', 'SEARCH', 'NEARBY', 'SAVED', 'DETAIL');

-- CreateEnum
CREATE TYPE "RecommendationKind" AS ENUM ('PERSONALIZED', 'SIMILAR');

-- CreateEnum
CREATE TYPE "CandidateSource" AS ENUM ('CONTENT', 'COLLABORATIVE', 'MATRIX_FACTORIZATION', 'POPULARITY', 'GEOGRAPHIC', 'SIMILARITY', 'POPULARITY_FALLBACK', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "FeedbackType" AS ENUM ('LIKE', 'DISLIKE', 'NOT_INTERESTED', 'ALREADY_VISITED', 'TOO_FAR', 'TOO_EXPENSIVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InteractionType" ADD VALUE 'VISIT';
ALTER TYPE "InteractionType" ADD VALUE 'RATING';
ALTER TYPE "InteractionType" ADD VALUE 'SHARE';

-- ---------------------------------------------------------------- new tables

-- CreateTable
CREATE TABLE "UserProfile" (
    "userId" UUID NOT NULL,
    "displayName" TEXT NOT NULL,
    "bio" TEXT,
    "avatarUrl" TEXT,
    "homeCity" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "UserCuisinePreference" (
    "userId" UUID NOT NULL,
    "cuisineId" INTEGER NOT NULL,

    CONSTRAINT "UserCuisinePreference_pkey" PRIMARY KEY ("userId","cuisineId")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestaurantCategory" (
    "restaurantId" UUID NOT NULL,
    "categoryId" INTEGER NOT NULL,

    CONSTRAINT "RestaurantCategory_pkey" PRIMARY KEY ("restaurantId","categoryId")
);

-- CreateTable
CREATE TABLE "Cuisine" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,

    CONSTRAINT "Cuisine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestaurantCuisine" (
    "restaurantId" UUID NOT NULL,
    "cuisineId" INTEGER NOT NULL,

    CONSTRAINT "RestaurantCuisine_pkey" PRIMARY KEY ("restaurantId","cuisineId")
);

-- CreateTable
CREATE TABLE "Menu" (
    "id" UUID NOT NULL,
    "restaurantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Menu_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MenuItem" (
    "id" UUID NOT NULL,
    "menuId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceCents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "dietaryTags" TEXT[],
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MenuItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelVersion" (
    "id" SERIAL NOT NULL,
    "version" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationRequest" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "kind" "RecommendationKind" NOT NULL,
    "modelVersionId" INTEGER,
    "seedRestaurantId" UUID,
    "k" INTEGER NOT NULL,
    "fallback" BOOLEAN NOT NULL,
    "usedLocation" BOOLEAN NOT NULL DEFAULT false,
    "radiusKm" DOUBLE PRECISION,
    "hour" INTEGER,
    "diversity" DOUBLE PRECISION,
    "cuisine" TEXT,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecommendationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationImpression" (
    "requestId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "restaurantId" UUID NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "source" "CandidateSource" NOT NULL,
    "exposedAt" TIMESTAMP(3),

    CONSTRAINT "RecommendationImpression_pkey" PRIMARY KEY ("requestId","position")
);

-- CreateTable
CREATE TABLE "RecommendationFeedback" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "restaurantId" UUID NOT NULL,
    "type" "FeedbackType" NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecommendationFeedback_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Interaction" ADD COLUMN     "clientEventId" UUID,
ADD COLUMN     "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "position" INTEGER,
ADD COLUMN     "requestId" UUID,
ADD COLUMN     "surface" "Surface",
ADD COLUMN     "value" INTEGER;

ALTER TABLE "Restaurant" ADD COLUMN "deletedAt" TIMESTAMP(3),
ADD COLUMN "ratingAvg" DOUBLE PRECISION;

-- ---------------------------------------------------------------- data migration

-- Slug: lower case, runs of other characters become one hyphen ("Sushi Bars" -> "sushi-bars").
CREATE OR REPLACE FUNCTION hungrezy_slug(t text) RETURNS text
  LANGUAGE sql IMMUTABLE AS $$
    SELECT trim(both '-' from regexp_replace(lower(t), '[^a-z0-9]+', '-', 'g'))
  $$;

-- displayName moves from the account to the profile.
INSERT INTO "UserProfile" ("userId", "displayName", "updatedAt")
SELECT "id", "displayName", CURRENT_TIMESTAMP FROM "User";

-- Category arrays become rows plus a join table.
INSERT INTO "Category" ("name", "slug")
SELECT DISTINCT ON (hungrezy_slug(c)) c, hungrezy_slug(c)
FROM "Restaurant", unnest("categories") AS c
WHERE hungrezy_slug(c) <> ''
ORDER BY hungrezy_slug(c), c;

INSERT INTO "RestaurantCategory" ("restaurantId", "categoryId")
SELECT DISTINCT r."id", k."id"
FROM "Restaurant" r, unnest(r."categories") AS c
JOIN "Category" k ON k."slug" = hungrezy_slug(c);

-- Cuisines came from the ML catalogue (stored under attributes.cuisines) and
-- from users' onboarding answers.
INSERT INTO "Cuisine" ("name", "slug")
SELECT DISTINCT ON (hungrezy_slug(c)) c, hungrezy_slug(c)
FROM (
  SELECT jsonb_array_elements_text(r."attributes" -> 'cuisines') AS c
  FROM "Restaurant" r
  WHERE jsonb_typeof(r."attributes" -> 'cuisines') = 'array'
  UNION
  SELECT unnest(p."cuisines") FROM "UserPreference" p
) s
WHERE hungrezy_slug(c) <> ''
ORDER BY hungrezy_slug(c), c;

INSERT INTO "RestaurantCuisine" ("restaurantId", "cuisineId")
SELECT DISTINCT r."id", k."id"
FROM "Restaurant" r,
     jsonb_array_elements_text(
       CASE WHEN jsonb_typeof(r."attributes" -> 'cuisines') = 'array'
            THEN r."attributes" -> 'cuisines' ELSE '[]'::jsonb END) AS c
JOIN "Cuisine" k ON k."slug" = hungrezy_slug(c);

UPDATE "Restaurant" SET "attributes" = "attributes" - 'cuisines'
WHERE "attributes" ? 'cuisines';

INSERT INTO "UserCuisinePreference" ("userId", "cuisineId")
SELECT DISTINCT p."userId", k."id"
FROM "UserPreference" p, unnest(p."cuisines") AS c
JOIN "Cuisine" k ON k."slug" = hungrezy_slug(c);

-- Interaction context JSON becomes typed columns. Old request ids were never
-- stored server-side, so they cannot become foreign keys and are dropped.
UPDATE "Interaction" SET
  "occurredAt" = "createdAt",
  "surface" = CASE "context" ->> 'source'
      WHEN 'recommendation' THEN 'RECOMMENDATION'::"Surface"
      WHEN 'similar' THEN 'SIMILAR'::"Surface"
      WHEN 'search' THEN 'SEARCH'::"Surface"
      WHEN 'nearby' THEN 'NEARBY'::"Surface"
      WHEN 'saved' THEN 'SAVED'::"Surface"
      WHEN 'detail' THEN 'DETAIL'::"Surface"
    END,
  "position" = CASE WHEN "context" ->> 'rank' ~ '^[0-9]+$'
      THEN ("context" ->> 'rank')::int + 1 END,
  "context" = NULLIF("context" - 'source' - 'rank' - 'requestId', '{}'::jsonb)
WHERE "context" IS NOT NULL;

-- ---------------------------------------------------------------- drop replaced columns

DROP INDEX "Interaction_type_createdAt_idx";
DROP INDEX "Interaction_userId_createdAt_idx";
DROP INDEX "Restaurant_categories_idx";
ALTER TABLE "Restaurant" DROP COLUMN "categories";
ALTER TABLE "User" DROP COLUMN "displayName";
ALTER TABLE "UserPreference" DROP COLUMN "cuisines";

-- ---------------------------------------------------------------- indexes and foreign keys

-- CreateIndex
CREATE INDEX "UserCuisinePreference_cuisineId_idx" ON "UserCuisinePreference"("cuisineId");

-- CreateIndex
CREATE UNIQUE INDEX "Category_name_key" ON "Category"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "RestaurantCategory_categoryId_idx" ON "RestaurantCategory"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "Cuisine_name_key" ON "Cuisine"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Cuisine_slug_key" ON "Cuisine"("slug");

-- CreateIndex
CREATE INDEX "RestaurantCuisine_cuisineId_idx" ON "RestaurantCuisine"("cuisineId");

-- CreateIndex
CREATE UNIQUE INDEX "Menu_restaurantId_name_key" ON "Menu"("restaurantId", "name");

-- CreateIndex
CREATE INDEX "MenuItem_menuId_position_idx" ON "MenuItem"("menuId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "ModelVersion_version_key" ON "ModelVersion"("version");

-- CreateIndex
CREATE INDEX "RecommendationRequest_userId_createdAt_id_idx" ON "RecommendationRequest"("userId", "createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "RecommendationRequest_createdAt_idx" ON "RecommendationRequest"("createdAt");

-- CreateIndex
CREATE INDEX "RecommendationRequest_modelVersionId_createdAt_idx" ON "RecommendationRequest"("modelVersionId", "createdAt");

-- CreateIndex
CREATE INDEX "RecommendationImpression_restaurantId_idx" ON "RecommendationImpression"("restaurantId");

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationImpression_requestId_restaurantId_key" ON "RecommendationImpression"("requestId", "restaurantId");

-- CreateIndex
CREATE INDEX "RecommendationFeedback_userId_createdAt_idx" ON "RecommendationFeedback"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "RecommendationFeedback_type_createdAt_idx" ON "RecommendationFeedback"("type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationFeedback_requestId_userId_restaurantId_key" ON "RecommendationFeedback"("requestId", "userId", "restaurantId");

-- CreateIndex
CREATE INDEX "Interaction_userId_occurredAt_idx" ON "Interaction"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "Interaction_type_occurredAt_idx" ON "Interaction"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "Interaction_requestId_idx" ON "Interaction"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "Interaction_userId_clientEventId_key" ON "Interaction"("userId", "clientEventId");

-- CreateIndex
CREATE INDEX "Restaurant_ratingAvg_id_idx" ON "Restaurant"("ratingAvg" DESC, "id");

-- CreateIndex
CREATE INDEX "Restaurant_yelpReviewCount_id_idx" ON "Restaurant"("yelpReviewCount" DESC, "id");

-- CreateIndex
CREATE INDEX "Restaurant_name_idx" ON "Restaurant" USING GIN ("name" gin_trgm_ops);

-- AddForeignKey
ALTER TABLE "UserProfile" ADD CONSTRAINT "UserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserCuisinePreference" ADD CONSTRAINT "UserCuisinePreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "UserPreference"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserCuisinePreference" ADD CONSTRAINT "UserCuisinePreference_cuisineId_fkey" FOREIGN KEY ("cuisineId") REFERENCES "Cuisine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantCategory" ADD CONSTRAINT "RestaurantCategory_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantCategory" ADD CONSTRAINT "RestaurantCategory_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantCuisine" ADD CONSTRAINT "RestaurantCuisine_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantCuisine" ADD CONSTRAINT "RestaurantCuisine_cuisineId_fkey" FOREIGN KEY ("cuisineId") REFERENCES "Cuisine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Menu" ADD CONSTRAINT "Menu_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_menuId_fkey" FOREIGN KEY ("menuId") REFERENCES "Menu"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interaction" ADD CONSTRAINT "Interaction_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RecommendationRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationRequest" ADD CONSTRAINT "RecommendationRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationRequest" ADD CONSTRAINT "RecommendationRequest_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationRequest" ADD CONSTRAINT "RecommendationRequest_seedRestaurantId_fkey" FOREIGN KEY ("seedRestaurantId") REFERENCES "Restaurant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationImpression" ADD CONSTRAINT "RecommendationImpression_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RecommendationRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationImpression" ADD CONSTRAINT "RecommendationImpression_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationFeedback" ADD CONSTRAINT "RecommendationFeedback_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RecommendationRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationFeedback" ADD CONSTRAINT "RecommendationFeedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationFeedback" ADD CONSTRAINT "RecommendationFeedback_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written additions (Prisma cannot express these in schema.prisma)
-- ---------------------------------------------------------------------------

-- Combined rating (Yelp history + HUNGREZY reviews), kept by a trigger so it can
-- be filtered and sorted with an index:
--   ratingAvg = (yelpStars * yelpReviewCount + ratingSum) / (yelpReviewCount + ratingCount)
CREATE OR REPLACE FUNCTION restaurant_sync_rating_avg() RETURNS trigger AS $$
BEGIN
  NEW."ratingAvg" := (COALESCE(NEW."yelpStars", 0) * NEW."yelpReviewCount" + NEW."ratingSum")::float8
                     / NULLIF(NEW."yelpReviewCount" + NEW."ratingCount", 0);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Restaurant_sync_rating_avg"
  BEFORE INSERT OR UPDATE OF "yelpStars", "yelpReviewCount", "ratingSum", "ratingCount"
  ON "Restaurant" FOR EACH ROW EXECUTE FUNCTION restaurant_sync_rating_avg();

UPDATE "Restaurant" SET "ratingSum" = "ratingSum";  -- fires the trigger: backfill

-- Domain rules, enforced by the database whatever the client.
ALTER TABLE "UserProfile"
  ADD CONSTRAINT "UserProfile_displayName_length" CHECK (char_length("displayName") BETWEEN 1 AND 60),
  ADD CONSTRAINT "UserProfile_bio_length" CHECK ("bio" IS NULL OR char_length("bio") <= 500),
  ADD CONSTRAINT "UserProfile_avatarUrl_https" CHECK (
    "avatarUrl" IS NULL OR ("avatarUrl" ~ '^https://' AND char_length("avatarUrl") <= 500));

ALTER TABLE "UserPreference"
  ADD CONSTRAINT "UserPreference_priceLevels_domain" CHECK ("priceLevels" <@ ARRAY[1, 2, 3, 4]),
  ADD CONSTRAINT "UserPreference_maxDistanceKm_range" CHECK ("maxDistanceKm" > 0 AND "maxDistanceKm" <= 100),
  ADD CONSTRAINT "UserPreference_home_pair" CHECK (("homeLatitude" IS NULL) = ("homeLongitude" IS NULL)),
  ADD CONSTRAINT "UserPreference_home_range" CHECK (
    ("homeLatitude" IS NULL OR "homeLatitude" BETWEEN -90 AND 90)
    AND ("homeLongitude" IS NULL OR "homeLongitude" BETWEEN -180 AND 180));

ALTER TABLE "Restaurant"
  ADD CONSTRAINT "Restaurant_coordinates_range" CHECK (
    "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "Restaurant_yelpStars_range" CHECK ("yelpStars" IS NULL OR "yelpStars" BETWEEN 1 AND 5),
  ADD CONSTRAINT "Restaurant_yelpReviewCount_nonnegative" CHECK ("yelpReviewCount" >= 0);

ALTER TABLE "Category"
  ADD CONSTRAINT "Category_slug_format" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT "Category_name_nonblank" CHECK (btrim("name") <> '');
ALTER TABLE "Cuisine"
  ADD CONSTRAINT "Cuisine_slug_format" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT "Cuisine_name_nonblank" CHECK (btrim("name") <> '');

ALTER TABLE "Menu" ADD CONSTRAINT "Menu_position_nonnegative" CHECK ("position" >= 0);
ALTER TABLE "MenuItem"
  ADD CONSTRAINT "MenuItem_price_nonnegative" CHECK ("priceCents" >= 0),
  ADD CONSTRAINT "MenuItem_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "MenuItem_position_nonnegative" CHECK ("position" >= 0);

-- RATING carries a 1..5 value and nothing else does. type is compared as text:
-- the RATING enum value was added in this same transaction.
ALTER TABLE "Interaction"
  ADD CONSTRAINT "Interaction_value_only_for_rating" CHECK (
    ("type"::text = 'RATING') = ("value" IS NOT NULL)),
  ADD CONSTRAINT "Interaction_value_range" CHECK ("value" IS NULL OR "value" BETWEEN 1 AND 5),
  ADD CONSTRAINT "Interaction_position_positive" CHECK ("position" IS NULL OR "position" >= 1),
  -- Client clocks may run a little fast, never into the future beyond 5 minutes.
  ADD CONSTRAINT "Interaction_occurredAt_not_future" CHECK (
    "occurredAt" <= "createdAt" + interval '5 minutes');

ALTER TABLE "RecommendationRequest"
  ADD CONSTRAINT "RecommendationRequest_k_range" CHECK ("k" BETWEEN 1 AND 100),
  ADD CONSTRAINT "RecommendationRequest_hour_range" CHECK ("hour" IS NULL OR "hour" BETWEEN 0 AND 23),
  ADD CONSTRAINT "RecommendationRequest_diversity_range" CHECK (
    "diversity" IS NULL OR "diversity" BETWEEN 0 AND 1),
  ADD CONSTRAINT "RecommendationRequest_radius_positive" CHECK ("radiusKm" IS NULL OR "radiusKm" > 0),
  ADD CONSTRAINT "RecommendationRequest_latency_nonnegative" CHECK ("latencyMs" IS NULL OR "latencyMs" >= 0);

ALTER TABLE "RecommendationImpression"
  ADD CONSTRAINT "RecommendationImpression_position_positive" CHECK ("position" >= 1);

ALTER TABLE "RecommendationFeedback"
  ADD CONSTRAINT "RecommendationFeedback_comment_length" CHECK (
    "comment" IS NULL OR char_length("comment") <= 500);

