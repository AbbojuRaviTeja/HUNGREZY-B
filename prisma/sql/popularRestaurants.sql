-- Popularity ranking with a Bayesian average, used when the ML service is
-- unavailable and for users with no history.
--
--   score = (C * m + sum_of_ratings) / (C + n)
--
-- n  = number of ratings (Yelp + HUNGREZY), sum = their total
-- m  = global mean rating over all active restaurants
-- C  = prior weight: how many "virtual average ratings" each place starts with.
-- A place with 2 five-star ratings is pulled towards m; a place with 2,000
-- ratings is barely moved. cuisines (names) narrows to restaurants serving any
-- of them; an empty array means no cuisine filter.
-- @param {Float} $1:priorWeight
-- @param {Float} $3:lat?
-- @param {Float} $4:lng?
-- @param {Float} $5:radiusMeters?
-- @param {Int} $7:pageSize
WITH stats AS (
  SELECT COALESCE(
    SUM(COALESCE("yelpStars", 0) * "yelpReviewCount" + "ratingSum")::float8
      / NULLIF(SUM("yelpReviewCount" + "ratingCount"), 0),
    3.5
  ) AS m
  FROM "Restaurant"
  WHERE "deletedAt" IS NULL
)
SELECT
  r.id,
  (
    ($1::float8 * s.m) + COALESCE(r."yelpStars", 0) * r."yelpReviewCount" + r."ratingSum"
  ) / ($1::float8 + r."yelpReviewCount" + r."ratingCount") AS score
FROM "Restaurant" r
CROSS JOIN stats s
WHERE r."isOpen"
  AND r."deletedAt" IS NULL
  AND (
    cardinality($2::text[]) = 0 OR EXISTS (
      SELECT 1 FROM "RestaurantCuisine" rc JOIN "Cuisine" c ON c.id = rc."cuisineId"
      WHERE rc."restaurantId" = r.id AND c.name = ANY ($2::text[])
    )
  )
  AND (
    $3::float8 IS NULL
    OR ST_DWithin(
      r.location,
      ST_SetSRID(ST_MakePoint($4::float8, $3::float8), 4326)::geography,
      $5::float8
    )
  )
  AND NOT (r.id = ANY ($6::uuid[]))
ORDER BY score DESC, r.id
LIMIT $7::int;
