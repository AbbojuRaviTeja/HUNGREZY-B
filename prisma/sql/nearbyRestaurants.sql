-- Restaurants within radiusMeters of (lat, lng), nearest first.
-- Keyset pagination on (distanceMeters, id): pass the last row's values as
-- afterDistance/afterId to get the next page. ST_DWithin on geography uses
-- the GiST index on "location"; distances are in metres on the spheroid.
-- @param {Float} $1:lat
-- @param {Float} $2:lng
-- @param {Float} $3:radiusMeters
-- @param {String} $4:category?
-- @param {Int} $5:priceLevel?
-- @param {Float} $6:minRating?
-- @param {Float} $7:afterDistance?
-- @param {String} $8:afterId?
-- @param {Int} $9:pageSize
SELECT *
FROM (
  SELECT
    r.id,
    r."yelpBusinessId",
    r.name,
    r.address,
    r.city,
    r.state,
    r.latitude,
    r.longitude,
    r.categories,
    r."priceLevel",
    r."isOpen",
    r."yelpStars",
    r."yelpReviewCount",
    r."ratingSum",
    r."ratingCount",
    ST_Distance(
      r.location,
      ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography
    ) AS "distanceMeters"
  FROM "Restaurant" r
  WHERE r.location IS NOT NULL
    AND ST_DWithin(
      r.location,
      ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography,
      $3::float8
    )
    AND ($4::text IS NULL OR $4::text = ANY (r.categories))
    AND ($5::int IS NULL OR r."priceLevel" = $5::int)
    AND (
      $6::float8 IS NULL
      OR (COALESCE(r."yelpStars", 0) * r."yelpReviewCount" + r."ratingSum")
         / NULLIF(r."yelpReviewCount" + r."ratingCount", 0) >= $6::float8
    )
) t
WHERE $7::float8 IS NULL
   OR (t."distanceMeters", t.id) > ($7::float8, $8::uuid)
ORDER BY t."distanceMeters", t.id
LIMIT $9::int;
