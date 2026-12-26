-- Online click-through rate of recommendation lists over the last N days,
-- per list source and model version:  CTR = clicks / impressions.
-- This is the online counterpart of Phase 8's offline metrics (P@K, NDCG):
-- offline says which model ranks held-out data better; CTR says whether
-- real users click more.
-- @param {Int} $1:days
SELECT
  i.context ->> 'source' AS source,
  COALESCE(i.context ->> 'modelVersion', 'popularity') AS "modelVersion",
  COUNT(*) FILTER (WHERE i.type = 'IMPRESSION') AS impressions,
  COUNT(*) FILTER (WHERE i.type = 'CLICK') AS clicks
FROM "Interaction" i
WHERE i."createdAt" >= now() - make_interval(days => $1::int)
  AND i.context ->> 'source' IN ('recommendation', 'similar')
GROUP BY 1, 2
ORDER BY impressions DESC;
