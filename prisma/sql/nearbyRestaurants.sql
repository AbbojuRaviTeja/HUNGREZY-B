-- Active restaurants within radiusMeters of (lat, lng), nearest first.
--
-- ST_DWithin on geography is index-assisted: it uses the GiST index on
-- "location" to keep only points whose bounding boxes are near, then checks the
-- exact spheroid distance. ST_Distance gives metres on the WGS84 spheroid.
-- Keyset pagination on (distanceMeters, id): pass the last row's values as
-- afterDistance/afterId for the next page. Returns ids and distances only; the
-- caller loads the rows (with categories and cuisines) in one more query.
-- @param {Float} $1:lat
-- @param {Float} $2:lng
-- @param {Float} $3:radiusMeters
-- @param {String} $4:cuisineSlug?
-- @param {String} $5:categorySlug?
-- @param {Int} $6:minPrice?
-- @param {Int} $7:maxPrice?
-- @param {Float} $8:minRating?
-- @param {Float} $9:afterDistance?
-- @param {String} $10:afterId?
-- @param {Int} $11:pageSize
SELECT t.id, t."distanceMeters"
FROM (
  SELECT
    r.id,
    ST_Distance(
      r.location,
      ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography
    ) AS "distanceMeters"
  FROM "Restaurant" r
  WHERE r."deletedAt" IS NULL
    AND r.location IS NOT NULL
    AND ST_DWithin(
      r.location,
      ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography,
      $3::float8
    )
    AND (
      $4::text IS NULL OR EXISTS (
        SELECT 1 FROM "RestaurantCuisine" rc JOIN "Cuisine" c ON c.id = rc."cuisineId"
        WHERE rc."restaurantId" = r.id AND c.slug = $4::text
      )
    )
    AND (
      $5::text IS NULL OR EXISTS (
        SELECT 1 FROM "RestaurantCategory" rk JOIN "Category" k ON k.id = rk."categoryId"
        WHERE rk."restaurantId" = r.id AND k.slug = $5::text
      )
    )
    AND ($6::int IS NULL OR r."priceLevel" >= $6::int)
    AND ($7::int IS NULL OR r."priceLevel" <= $7::int)
    AND ($8::float8 IS NULL OR r."ratingAvg" >= $8::float8)
) t
WHERE $9::float8 IS NULL
   OR (t."distanceMeters", t.id) > ($9::float8, $10::uuid)
ORDER BY t."distanceMeters", t.id
LIMIT $11::int;
