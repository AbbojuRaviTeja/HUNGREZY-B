-- Online metrics of served recommendation lists over the last N days, per list
-- kind and model version (NULL model = popularity fallback only):
--   served    items placed in a list by the server
--   exposed   items the client reported as actually shown (IMPRESSION events)
--   clicks    distinct (list, restaurant) pairs clicked from a list
--   CTR = clicks / exposed: the online counterpart of the offline ranking
--   metrics (P@K, NDCG). Offline says which model ranks held-out data better;
--   CTR says whether real users click more.
-- @param {Int} $1:days
SELECT
  q.kind::text AS kind,
  COALESCE(m.version, 'popularity') AS "modelVersion",
  COUNT(*) AS served,
  COUNT(*) FILTER (WHERE i."exposedAt" IS NOT NULL) AS exposed,
  COUNT(*) FILTER (
    WHERE EXISTS (
      SELECT 1 FROM "Interaction" e
      WHERE e."requestId" = i."requestId"
        AND e."restaurantId" = i."restaurantId"
        AND e.type = 'CLICK'
    )
  ) AS clicks
FROM "RecommendationImpression" i
JOIN "RecommendationRequest" q ON q.id = i."requestId"
LEFT JOIN "ModelVersion" m ON m.id = q."modelVersionId"
WHERE q."createdAt" >= now() - make_interval(days => $1::int)
GROUP BY 1, 2
ORDER BY served DESC;
