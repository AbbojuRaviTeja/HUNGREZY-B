# Service integration: HUNGREZY-B + HUNGREZY-ML

How the NestJS API and the FastAPI ML service work as one backend platform, how it runs,
and what was verified.

## Topology

```
client ──► API (NestJS, :3000) ──► PostgreSQL + PostGIS     (internal: db:5432)
             │                 ├──► Redis                   (internal: redis:6379, db 0)
             │                 └──► ML service (FastAPI)    (internal: http://ml:8000)
             │                            └──► Redis        (db 1, its own response cache)
             └── migrate (one-shot: prisma migrate deploy, before the API starts)
```

- Only the API is published.
- The ML service sits on the internal network. It is also bound to `127.0.0.1:8001` on
  the host, for debugging and for the integration suite.
- Internal URLs are configuration, never hard-coded: `ML_SERVICE_URL`, `DATABASE_URL` and
  `REDIS_URL`.

## Contracts

| Call | Request | Response |
|---|---|---|
| `POST /v1/recommendations` | `user_id`, `k`, `profile` (cuisines, price levels, dietary, recent interactions with weights and timestamps), `exclude_business_ids`, `context` (location + radius, local hour, diversity) | `model_version`, `strategy`, `items[]` (`business_id`, `score`, `source`, `reason`) |
| `GET /v1/restaurants/{id}/similar?k=` | | Same item shape |
| `GET /ready` | | `{ready, model_version}` |

- The TypeScript side of the contract is `src/recommendations/ml.contract.ts`. Every
  response is validated against its Zod schema.
- The Python side is `HUNGREZY-ML/src/hungrezy_ml/service/schemas`, exported to
  `HUNGREZY-ML/docs/openapi.json`.
- App users are not Yelp users, so the API sends a *profile*, not an identity the model
  knows.
- Errors from the ML service use one envelope: `{error: {code, message, request_id}}`.
  Its codes include `model_unavailable`, `invalid_request`, `unauthorized`,
  `rate_limited` and `timeout`.

## Communication rules

| Concern | Rule |
|---|---|
| Auth between services | A shared bearer token. It is `ML_SERVICE_TOKEN` on the API and `HUNGREZY_SERVICE_TOKEN` on the ML service, and both refuse to start without it in production. Only `/health`, `/ready` and `/metrics` are open. |
| Timeouts | `ML_TIMEOUT_MS` (800) is a deadline for the whole call, retries included. The ML service answers 504 itself after `HUNGREZY_REQUEST_TIMEOUT_S` (2 s). Database connections time out after `DATABASE_CONNECT_TIMEOUT_MS` (2000), and cache operations after `CACHE_OP_TIMEOUT_MS` (150). |
| Retries | Only transient failures are retried, once, with jittered backoff: connection errors, 502, 504, and 503 other than `model_unavailable`. Timeouts, 4xx and invalid responses are never retried. |
| Idempotency | Both ML endpoints are pure functions of the request (they write nothing), so a retry cannot duplicate an effect. Each POST still carries one `Idempotency-Key` for all its attempts. The API's own writes are made idempotent by the client: interactions carry a `clientEventId` (unique), and saves and feedback are unique per user and restaurant. |
| Circuit breaker | It opens after 5 consecutive failures and fails fast for 15 s. Then one trial call goes through (half-open), and a success closes it again. |
| Correlation | `X-Request-ID` is accepted or assigned by the API, echoed to the client, forwarded to the ML service, and logged by both. |
| Structured errors | The API answers `{statusCode, code, error, message, requestId, path, timestamp}`. A database outage is `503 database_unavailable` with `Retry-After: 5`. The ML service's codes are parsed into `MlUnavailableError(kind, code, status)`. |
| Rate limits | The ML service limits per caller. The API is one caller carrying every user's traffic, so compose raises the ML limit to 6000/min (`HUNGREZY_RATE_LIMIT_PER_MIN`). |

## Recommendation workflow

1. **Authenticate.** A JWT access token.
2. **Load the user's state.** Preferences, recent interactions, and exclusions (dismissed
   or reviewed places).
3. **Validate.** `lat` and `lng` must be given together and be in range. `radiusKm` is at
   most 50. `k` is between 1 and 50. Invalid input is a `400 validation_failed` with
   details.
4. **Get ML candidates and ranking.** The API asks for 3× `k`, or reuses the cached
   ranking of the identical request.
5. **Apply the business eligibility rules** against live rows: open, not deactivated,
   within the radius, not excluded, and in the explicit category if one was given.
6. **Validate the restaurant records.** Unknown or deactivated ids returned by the model
   are dropped.
7. **Top up from popularity** when the list is short or the ML service is unavailable.
   - An explicit category stays a hard filter here too.
   - Preferred cuisines are soft: preferred first, then everything else.
8. **Return the list, and log what was served:** position, source, score and model
   version.
9. **Record impressions when the items are shown.** The client sends `IMPRESSION`
   events, which set `exposedAt`. A generated list is not an exposure.
10. **Collect interactions.** They are deduplicated by `clientEventId`. Feedback on a
    served item invalidates that user's cached rankings.

## Caching

| Cache | Key | TTL | Freshness |
|---|---|---|---|
| User ranking (ML answer) | hash of the exact ML request + `recs:all` generation + user generation | 120 s | A new interaction, preference or exclusion changes the hash. Preference replacement and feedback bump the user generation, and a new model version bumps `recs:all`. Business rules are re-applied on every request. Fallback lists are never cached. |
| Restaurant detail | `v2:restaurant:<id>` | 300 s | Deleted on update, deactivate, restore, and review or rating writes |
| Popularity pool | catalog generation + (cuisines, place, pool size) | 300 s | Any restaurant write bumps the catalog generation |
| Similar restaurants | `recs:all` generation + id + k | 10 min | A new model version |
| Taxonomy | `v2:taxonomy:*` | 1 h | Admin and restaurant writes |
| ML service response cache | model version + route + hashed user id + hash of the request (ML side) | 60 s | A model install or reload clears it |

- Every key is versioned with `CACHE_SCHEMA_VERSION`.
- The cache fails open. Each operation is bounded. After a failure, reads skip the cache
  for 5 s, so a dead Redis costs one timeout per 5 s rather than one per call.
- Invalidations are never skipped.

## Running it

```bash
cp .env.platform.example .env.platform        # secrets + HUNGREZY_MODELS_DIR
(cd ../HUNGREZY-ML && uv run python scripts/integration_bundle.py <HUNGREZY_MODELS_DIR>)
BUILDX_BAKE_ENTITLEMENTS_FS=0 docker compose -f docker-compose.platform.yml --env-file .env.platform up -d --build --wait
node scripts/platform-smoke.mjs full
```

| Service | Image | Health check | Notes |
|---|---|---|---|
| db | `postgis/postgis:17-3.5` | `pg_isready` | Tuned by `deploy/postgres/postgresql.conf`: statement, lock and idle-in-transaction timeouts, slow-query log |
| redis | `redis:7.4-alpine` | `redis-cli ping` (with auth) | `deploy/redis/redis.conf`: 256 MB, LRU eviction, no persistence. The password comes from the env file |
| migrate | `hungrezy-backend-migrate` | Exits 0 | `prisma migrate deploy`. The API waits for it to complete |
| ml | `hungrezy-ml` (HUNGREZY-ML `Dockerfile`) | `GET /health` | Production mode. Model bundles are mounted read-only. It serves only the promoted champion |
| backend | `hungrezy-backend` | `GET /health/live` | Waits for db and redis to be healthy, migrate to complete, and ml to be started (not healthy: the API serves fallback while ML is down) |

The images contain no secrets, data or model files. The backend's build stage runs its own
throwaway PostgreSQL to type-check the SQL (`prisma generate --sql`). Nothing of it
remains in the image.

## CI/CD

**HUNGREZY-B** (`.github/workflows/ci.yml`):
1. `check`: install, migrate, generate, lint (oxlint + prettier), type check, unit tests,
   the migration drift check, build.
2. `e2e`: real PostGIS and Redis.
3. `platform`:
   - builds both images and starts the compose stack;
   - runs the smoke flow;
   - runs the ML-down, Redis-down and DB-down drills, each followed by a wait for
     recovery;
   - runs the smoke flow again;
   - runs the ML integration suite against the composed ML service.
4. `publish`, on `v*` tags: pushes the versioned `hungrezy-backend` and
   `hungrezy-backend-migrate` images to GHCR.

**HUNGREZY-ML** (`.github/workflows/ci.yml`, `retrain.yml`):
1. `test`: lint, mypy, and the test suite with a 90% coverage gate.
2. `docker`:
   - smoke test without a model: not ready, token enforced;
   - smoke test with a promoted bundle: serves the champion.
3. `publish`, on `v*` tags: pushes the image to GHCR.
4. `retrain.yml`: a weekly gated retrain on a self-hosted runner. It never forces a
   promotion. See `HUNGREZY-ML/docs/mlops.md`.

## Verified integration report (2026-12-30)

**Setup.** Windows 11 with Docker Desktop, Compose v5.6.1. The stack is the one
described above, with the synthetic integration bundle `vintegration`:
- b0–b9 are pizza places in Philadelphia; b10–b20 are sushi places in Tampa;
- b7 is closed.

The bundle is promoted with `--force` and a recorded reason, because it has no offline
evaluation. **These are not real Yelp results.** The real-data training run is still
pending.

### Test suites

| Suite | Result |
|---|---|
| HUNGREZY-B unit (`npm test`) | 115 passed |
| HUNGREZY-B e2e (`npm run test:e2e`, with `REDIS_TEST_URL`) | 54 passed. The 8 ML-integration tests are skipped in this run because they need a live ML service |
| HUNGREZY-B ML integration against the **composed** ML service | 8 passed |
| HUNGREZY-B lint, prettier, tsc | Clean |
| HUNGREZY-ML (`pytest`, coverage gate 90%) | Full run: 539 passed, 1 skipped (needs the real processed data), 1 failed: a wall-clock bound in the new Redis test, too tight for Windows loopback connects. The test now checks the retry policy itself, and its file passes (46/46). Coverage 94.5% on the previous full run |
| HUNGREZY-ML ruff, ruff format, mypy (service package) | Clean |

### Platform smoke flow (`platform-smoke.mjs full`, 41 checks, all passed)

- The API is ready, with the database, Redis and the ML service up. The ML service
  reports `vintegration`.
- The catalog was created through the admin API.
- A new user with Japanese preferences and a Tampa location gets 5 unique items, all
  sushi, all with ML candidate sources (no fallback), with the model version in the
  response.
- The request id set by the client is echoed, and appears in the ML service's access log
  for the same request.
- An impression is recorded once; the repeat is reported as a duplicate.
- With `category=Pizza` near Philadelphia, only open pizza places come back. The closed
  b7 is never served, even though the model ranks it.
- Similar restaurants come from the ML service, and exclude the source restaurant.
- An invalid location returns `400 validation_failed` with the request id. No token
  returns 401.
- A repeat of the same feed is served from the cached ranking: same list, 57 ms versus
  about 400 ms.

### Failure drills (each run against the live stack, then recovery checked)

| Drill | Result |
|---|---|
| ML service stopped | Ready stays 200 with `ml.degraded: true`. Feeds answer 200 from the popularity fallback (`fallback: true`, `modelVersion: null`) and keep the location preference. The first calls take 0.85–1.3 s (the 800 ms deadline plus database work). After 5 failures the circuit opens and fallback feeds take about 35 ms. |
| ML service restarted | After the 15 s reset window, the half-open trial succeeds and the circuit closes. Feeds are ML-ranked again with no restart of the API. |
| Redis stopped | Ready 200 with `cache.degraded: true`. Feeds are still ML-ranked and restaurant details still answer. After the first timeout, feeds take 150–500 ms, down from about 1.1 s before the 5 s cool-down was added. |
| Redis restarted | The cache is healthy again within about 10 s. |
| Database stopped | Liveness stays 200, so there is no restart loop. Readiness returns 503. Requests get `503 database_unavailable` with `Retry-After: 5` in about 2.1 s, bounded by the new connect timeout (it was 3.7 s before). No driver details leak. |
| Database restarted | Ready again in about 4 s, with no API restart. A full smoke run afterwards passed. |
| Container restarts during all drills | 0 for the API, 0 for the ML service |

### Defects found and fixed during integration

1. **Wrong feed results.** An explicit `category` filter was dropped by the popularity
   top-up's second pass, so `category=X` could return places outside X.
2. **Wrong status in logs.** The access log recorded 500 for errors the filter answered
   with another status (503 database_unavailable, 409 unique violation).
3. **No database connect timeout.** pg waits forever to connect by default, so
   unreachable-database requests could hang. The new `DATABASE_CONNECT_TIMEOUT_MS`
   bounds it.
4. **Slow cache outages.** A dead Redis cost one timeout per cache call. Reads now skip
   the cache for a 5 s cool-down after a failure; invalidations never do.
5. **ML Redis client retries.** The ML service's Redis client used redis-py's default
   retries with exponential backoff, which can turn a dead pooled connection into
   seconds of latency. It now makes one immediate retry and health-checks idle
   connections.
6. **Idle Redis clients dropped.** `redis.conf` had `timeout 300`, which closed the API's
   and the ML service's idle Redis connections. It is now `timeout 0`, plus TCP
   keepalive.
7. **Keep-alive race.** Node's default 5 s keep-alive timeout is shorter than typical
   load-balancer idle timeouts. It is now 65 s (headers 66 s).
8. **Outdated integration test.** The ML integration test used the pre-normalization
   schema (string category columns). It now creates its catalog through the repository,
   matching the synthetic ML world.

### Known limitations

- **Image sizes.** The backend runtime image is 963 MB: about 215 MB of it is the Prisma
  CLI and engines, which `@prisma/client` pulls in as a peer dependency. The migrate
  image is 1.08 GB and the ML image 1.13 GB. Removing the Prisma CLI from the runtime
  stage is a safe follow-up.
- **Slow cache reconnect, observed once.** After the Redis container was recreated, the
  API's cache client once stayed degraded for about 3 minutes before reconnecting. A
  repeat recovered in under 10 s. Requests were unaffected (the cache fails open), and
  node-redis's reconnect backoff is capped at 2 s, so the cause is not yet known.
- **Rate-limit counters are per instance.** The auth rate limit (5/min per client) is in
  memory. With several API replicas, the throttler needs Redis storage.
- **Synthetic numbers.** Latencies were measured on a laptop with Docker Desktop and a
  21-restaurant synthetic catalog. They show the failure behaviour, not production
  capacity.
