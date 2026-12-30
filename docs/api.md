# HUNGREZY-B API

REST API under `/api/v1`. While the app runs, interactive docs are served at **`/docs`**
(Swagger UI). The OpenAPI document is built from the same Zod schemas that validate requests,
so the docs and the validation can't disagree. Health checks are `/health/live` and
`/health/ready`.

## Modules

| Module | Responsibility |
|---|---|
| `AuthModule` | Register, login, refresh rotation, logout; argon2id passwords; JWT access tokens; global guards |
| `UsersModule` | `users/me`: account, password change, account deletion |
| `ProfilesModule` | Own profile (display name, bio, avatar, home city); public profiles |
| `PreferencesModule` | Onboarding: cuisines, budget (price levels), dietary tags, home location, radius |
| `RestaurantsModule` | Catalog CRUD, soft delete and restore, menus, search/filter/sort, radius search |
| `CategoriesModule` | Category and cuisine lists (cached), admin create/delete |
| `ReviewsModule` | Reviews and star ratings, with rating aggregates kept transactionally |
| `InteractionsModule` | Idempotent event ingestion (impressions, clicks, visits, shares, dismissals) |
| `SavedRestaurantsModule` | Saved places |
| `RecommendationsModule` | Personalized feed, similar restaurants, feedback and history, using the ML client with a popularity fallback |
| `AnalyticsModule` | Admin overview, served/exposed/click CTR per model version |
| `AdminModule` | User list and roles, ML service health, model versions |
| `AppCacheModule` | Response cache: in-memory, or Redis when `REDIS_URL` is set |
| `PrismaModule`, `HealthModule`, `ConfigModule` | Database client, liveness/readiness, validated env config |

## Endpoints

Access levels: 🌐 public · 👤 signed-in user · 🛡 admin. Public routes also accept a token,
and use it when present (e.g. to attribute a similar-restaurants list).

### Auth

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/auth/register` | 🌐 | `{email, password (8+), displayName}`, returns `{user, accessToken, refreshToken}`. 5/min |
| POST | `/auth/login` | 🌐 | Same response. Constant-time for unknown emails. 5/min |
| POST | `/auth/refresh` | 🌐 | Rotates the refresh token; reusing a spent one revokes the whole family. 20/min |
| POST | `/auth/logout` | 🌐 | Revokes the refresh token's family |

- Access tokens are JWTs, valid for 15 min (`JWT_ACCESS_TTL_SECONDS`).
- Refresh tokens are opaque, valid for 30 days (`REFRESH_TOKEN_TTL_DAYS`), and stored hashed.
- Roles are `USER` and `ADMIN`, read from the token. A role change takes effect at the next
  refresh.

### Users, profiles, preferences, saved places

| Method | Path | Access | Notes |
|---|---|---|---|
| GET / PATCH / DELETE | `/users/me` | 👤 | DELETE erases the account (cascades; recommendation logs are anonymised) |
| PATCH | `/users/me/password` | 👤 | Revokes all refresh tokens |
| GET / PATCH | `/users/me/profile` | 👤 | `displayName`, `bio`, `avatarUrl` (https), `homeCity` |
| GET | `/profiles/:userId` | 🌐 | Public view: no email, no home city |
| GET / PUT | `/users/me/preferences` | 👤 | `cuisines` (must exist: unknown names give 400 and are listed), `priceLevels` 1..4, `dietary`, `homeLatitude/Longitude`, `maxDistanceKm` |
| GET | `/users/me/saved` | 👤 | Keyset pages, newest first; hides deactivated places |
| PUT / DELETE | `/users/me/saved/:restaurantId` | 👤 | Idempotent; records one SAVE / UNSAVE |

### Restaurants, menus, taxonomy

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/restaurants` | 🌐 | Filters: `q` (name, trigram), `city`, `cuisine` / `category` (slug), `minPrice`/`maxPrice`, `minRating`. Sort: `popular`, `rating` (rated only), `name`, `newest`. With `lat`, `lng` and `radiusKm`: PostGIS radius search sorted by distance, with `distanceMeters`. Keyset `cursor`, `limit` ≤ 100 |
| GET | `/restaurants/:id` | 🌐 | Details (cached) |
| POST | `/restaurants` | 🛡 | Includes `categories[]` and `cuisines[]` (created on first use) |
| PATCH | `/restaurants/:id` | 🛡 | Taxonomy arrays replace the current ones |
| DELETE | `/restaurants/:id` | 🛡 | **Deactivate** (soft delete), 204 |
| POST | `/restaurants/:id/restore` | 🛡 | Undo deactivation |
| GET | `/restaurants/:id/menus` | 🌐 | Active menus; `?includeUnavailable=true` also lists unavailable items |
| POST | `/restaurants/:id/menus` | 🛡 | Menu with items (`priceCents`, ISO `currency`, `dietaryTags`) |
| DELETE | `/restaurants/:id/menus/:menuId` | 🛡 | |
| GET | `/categories`, `/cuisines` | 🌐 | With restaurant counts (cached 1 h) |
| POST / DELETE | `/categories[/:slug]`, `/cuisines[/:slug]` | 🛡 | Clears the cached list |

### Reviews and ratings

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/restaurants/:id/reviews` | 🌐 | Keyset pages |
| POST | `/restaurants/:id/reviews` | 👤 | One per user and restaurant (409 on a second) |
| PUT | `/restaurants/:id/rating` | 👤 | Star rating without text (upsert); records a RATING interaction |
| GET | `/users/me/reviews` | 👤 | |
| PATCH / DELETE | `/reviews/:id` | 👤 | Author only; aggregates updated in the same transaction |

### Interactions

`POST /interactions` 👤, 300/min. It returns **202** with `{received, inserted, duplicates}`.

```json
{
  "events": [
    {
      "clientEventId": "6f1d9c56-0d1b-4a55-9a43-0e7a1f0c0001",
      "restaurantId": "…",
      "type": "IMPRESSION",
      "surface": "RECOMMENDATION",
      "requestId": "…",
      "position": 1,
      "occurredAt": "2026-12-30T10:15:02.120Z"
    }
  ]
}
```

- `type` is one of IMPRESSION, VIEW, CLICK, VISIT, SHARE or DISMISS. Saves, ratings and
  reviews are recorded by their own endpoints.
- `clientEventId` is required. Keep it when retrying: a resend counts as a duplicate, not a
  new event.
- `occurredAt` is optional (it defaults to the server time), may be at most 7 days old, and
  at most 5 minutes in the future.
- `requestId` and `position` come from a recommendation response, and must be sent
  together. The request must be the caller's own.
- An IMPRESSION with a `requestId` marks that served item as actually exposed.

### Recommendations

All of these go through the FastAPI ML service. The backend doesn't rank anything itself
(see *ML client*).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/recommendations` | 👤 | Personalized feed. Query: `k` ≤ 50, `lat`/`lng`/`radiusKm` (default: home location and preferred radius), `cuisine`, `hour`, `diversity` |
| GET | `/restaurants/:id/similar` | 🌐 | Similar restaurants; ML response cached 10 min |
| POST | `/recommendations/:requestId/feedback` | 👤 | `{restaurantId, type, comment?}`, where `type` is LIKE, DISLIKE, NOT_INTERESTED, ALREADY_VISITED, TOO_FAR or TOO_EXPENSIVE. The item must have been served in that request. NOT_INTERESTED also records a DISMISS (the place stops being recommended); ALREADY_VISITED records a VISIT |
| GET | `/recommendations/history` | 👤 | Past lists with each item's position, score, source, whether it was exposed, and the feedback given |

Response:

```json
{
  "requestId": "…",
  "modelVersion": "hybrid-…",
  "fallback": false,
  "items": [
    { "position": 1, "score": 0.83, "source": "COLLABORATIVE", "reason": "…", "restaurant": { … } }
  ]
}
```

Clients echo `requestId` and `position` in their interaction events. `source` is the
candidate generator that nominated the item, or `POPULARITY_FALLBACK` when the backend
filled the slot itself.

### Analytics and admin (🛡)

| Method | Path | Notes |
|---|---|---|
| GET | `/analytics/overview?days=30` | Users, restaurants, reviews, interactions by type, recommendation lists, fallback share, average latency, feedback by type |
| GET | `/analytics/recommendations/ctr?days=30` | Per list kind and model version: served, exposed, clicks, and CTR (clicks / exposed) |
| GET | `/admin/users?q=` | Keyset pages; search by email or display name |
| PATCH | `/admin/users/:id/role` | |
| GET | `/admin/ml/health` | Proxies the ML service's readiness, with the client's circuit state |
| POST | `/admin/cache/recommendations/invalidate` | Drops every cached ML ranking (204), e.g. after a manual model rollback |
| GET | `/admin/model-versions` | Each model version seen, with first and last seen times |

## Engineering

**Validation and DTOs.** Request bodies, queries and params are Zod schemas
(`*.schemas.ts`), validated by `StandardSchemaValidationPipe` through `@Body({ schema })`
and `@Query({ schema })`. Types come from `z.infer`, so a DTO and its validator are the same
object. Failures return
`400 {statusCode, message: "Validation failed", details: [{path, message}]}`.

**Guards**, applied globally in this order:

1. `ThrottlerGuard`: rate limiting.
2. `JwtAuthGuard`: everything needs a bearer token except `@Public()` routes.
3. `RolesGuard`: `@Roles('ADMIN')`.

**Interceptors and middleware.**

- `RequestIdMiddleware` accepts a safe incoming `X-Request-ID` or assigns a UUID, and echoes
  it in the response.
- `LoggingInterceptor` writes one structured log line per request:
  `{requestId, method, route, status, durationMs, userId}`.
  - `route` is the route *template* (`/api/v1/restaurants/:id`), never the raw URL, so query
    strings and emails don't reach the logs.
  - 4xx responses log at warn level, 5xx at error level.
- The request id is also forwarded to the ML service, so one id follows a request across
  both services.

**Errors.** `AllExceptionsFilter` gives every error one JSON shape:

```json
{ "statusCode": 503, "code": "database_unavailable", "error": "SERVICE_UNAVAILABLE",
  "message": "Database unavailable, try again shortly", "requestId": "…", "path": "/api/v1/…" }
```

- `code` is stable and machine-readable: `validation_failed` (with `details`),
  `unauthorized`, `forbidden`, `not_found`, `conflict`, `rate_limited`,
  `database_unavailable`, `internal_error`, ...
- `requestId` is the `X-Request-ID` of the request, for support and log search.
- Prisma errors are mapped:

| Error | Meaning | HTTP |
|---|---|---|
| P2002 | unique violation | 409 |
| P2025 | not found | 404 |
| P2003 | foreign key violation | 400 |
| P1001, P1002, P1008, P1017, connection refused/reset/timeout, initialization error | database unreachable | 503 `database_unavailable` + `Retry-After: 5` |

Unexpected errors return 500 without internals; the stack is logged with the request id.
The access log records the status the client actually received.

**Health.**

- `GET /health/live` is liveness. The process is up, with no dependency checks, so a
  database outage never causes a restart loop.
- `GET /health/ready` is readiness. The database is required (503 when it is down).
  - The cache and the ML service are optional. They always report `up` with
    `degraded: true|false`, because the API keeps answering without them (cache misses,
    popularity fallback).
  - `ml` also reports the circuit state and the served model version.

**Configuration.** `@nestjs/config` with a Zod schema (`src/config/env.ts`): the app refuses
to start with a missing or invalid variable. See `.env.example`. With
`NODE_ENV=production`, `ML_SERVICE_TOKEN` is required (the ML service refuses
unauthenticated calls in production).

**Rate limiting** (`@nestjs/throttler`):

| Scope | Limit |
|---|---|
| Default | 100/min per client |
| Register, login | 5/min |
| Refresh | 20/min |
| Interactions | 300/min |

The counters live in memory, so each instance limits on its own. A multi-instance
deployment would need a shared (Redis) throttler storage.

**Caching** (`src/cache/app-cache.service.ts`, over `@nestjs/cache-manager`). Redis when
`REDIS_URL` is set (shared by every instance), otherwise in-process memory.

- **Fail-open.** Every cache call is bounded by `CACHE_OP_TIMEOUT_MS` (150). An error or a
  timeout counts as a miss (reads) or is skipped (writes), so a slow or dead Redis costs at
  most that bound per call, never a failed request. Errors are logged at most every 30 s.
- **Versioned keys.** Every key starts with the schema version (`v2:`). A release that
  changes what a value means bumps it, so old entries are simply never read again.
- **Generations.** A key may embed the current generation of a scope. `bump(scope)` writes
  a new random generation, which invalidates every key built on the old one at once, with
  no key scans:
  - `recs:user:<id>`: one user's rankings;
  - `recs:all`: every ranking;
  - `catalog`: popularity pools.

| Key | TTL | Invalidated by |
|---|---|---|
| `v2:taxonomy:category`, `v2:taxonomy:cuisine` | 1 h | Admin create/delete; restaurant create, update, deactivate, restore |
| `v2:restaurant:<id>` (details) | `CACHE_TTL_SECONDS` (300) | Update, deactivate, restore; review and rating writes |
| `v2:ml-rank:<recs:all gen>:<user gen>:<hash of the ML request>` | `REC_CACHE_TTL_SECONDS` (120) | See below |
| `v2:pop:<catalog gen>:<cuisines, place, pool size>` | `POPULARITY_CACHE_TTL_SECONDS` (300) | Any restaurant write bumps `catalog` |
| `v2:ml-similar:<recs:all gen>:<yelp id>:<k>` | 10 min | `recs:all` |

**Recommendation freshness.** Only the ML service's *ranking* is cached, never the final
list:

- The key hashes the exact request sent to the ML service: preferences, the recent
  interactions in the profile, exclusions, location, hour and diversity. Any of these
  changing makes a new key, so a new event is never answered from an older ranking.
- Significant changes also bump the user's generation explicitly: replacing preferences,
  and recommendation feedback.
- A model version different from the last one seen bumps `recs:all`, so a deployment or a
  rollback never serves rankings from the previous model. Admins can bump it by hand.
- Business rules (open, deactivated, radius, dismissed or reviewed, explicit filters) are
  applied to the cached ranking on every request, against live data.
- Fallback lists are never cached: once the ML service is back, the next request uses it.

Popularity pools are shared by everyone with the same (cuisines, place). Each caller's
exclusions are removed in memory, and the database is queried directly when they would
leave a pool short.

**Transactions.** Every multi-step write is one `prisma.$transaction`; `docs/database.md`
lists them.

**ML client** (`src/recommendations/ml.client.ts`, contract in `ml.contract.ts`):

- **Auth and correlation.** The bearer token is sent when `ML_SERVICE_TOKEN` is set (the
  ML service requires it in production). The `X-Request-ID` is forwarded, so one id spans
  both services' logs.
- **Deadline.** `ML_TIMEOUT_MS` (800) bounds the whole call, retries included.
- **Retries.** `ML_RETRIES` (1), with jittered backoff, only for transient failures:
  connection errors, 502, 504, and 503 other than `model_unavailable`.
  - Never retried: timeouts (the deadline is spent), 4xx, invalid responses, and "no model
    loaded" (a retry cannot help).
  - The ML endpoints are pure functions of the request (they write nothing), so a retry is
    safe. Each POST still carries one `Idempotency-Key` for all its attempts.
- **Circuit breaker.** After `ML_CIRCUIT_FAILURES` (5) consecutive failures, calls fail
  fast for `ML_CIRCUIT_RESET_MS` (15 s). Then one trial call is let through (half-open).
  While the circuit is open, the feed does not wait on a dead service.
- **Structured errors.** The ML error envelope (`{error: {code, message, request_id}}`) is
  parsed into `MlUnavailableError(kind, code, status)`.
- **Fallback.** Any of these failures yields the popularity fallback. A programming error
  is not hidden behind it.
- **Responses** are validated against the Zod contract.
- **Profile, not id.** The backend sends a *profile* (preferences plus recent
  interactions), not a user id, because app users aren't Yelp users.

**Recommendation workflow** (`RecommendationsService.feed`):

1. Authenticate.
2. Load the preferences, recent interactions and exclusions.
3. Validate the location and filters.
4. Get candidates from the ML service, which retrieves and ranks them (or uses the cached
   ranking).
5. Apply the eligibility rules against live rows: open, not deactivated, in radius, not
   dismissed or reviewed, the explicit category.
6. Top up from popularity:
   - an explicit category stays a hard filter here too;
   - preferred cuisines are soft (preferred first, then everything).
7. Log the list, with each item's position, source and score.
8. Return it.

Exposure is recorded later, when the client sends an `IMPRESSION` for a shown item. A
generated list is not an exposure. Interactions are deduplicated by `clientEventId`.

## Tests

| Command | Covers |
|---|---|
| `npm test` | Unit tests: services with mocked repositories, the ML client (retries, deadline, circuit, idempotency key, error codes), the fail-open cache, the error filter, schemas, guards, seed data, cursors and export helpers |
| `npm run test:e2e` | Real PostGIS: the user journey over HTTP (`app`), repositories and schema rules, workflow edge cases (`recommendation-scenarios`), database down (`database-down`), Redis down (`redis-down`) |
| `REDIS_TEST_URL=redis://localhost:6379/15 npm run test:e2e` | Adds `redis`: two API instances sharing a real Redis, cross-instance invalidation, generation bumps |
| `ML_INTEGRATION_URL=http://127.0.0.1:8001 ML_SERVICE_TOKEN=… npm run test:e2e` | Adds `ml-integration`: the API against the real ML service with the synthetic integration bundle |
| `node scripts/platform-smoke.mjs full\|ml-down\|redis-down\|db-down` | The composed platform over HTTP, and the failure drills (see `docs/integration.md`) |
| `npm run db:verify` | Migrations build the schema from an empty database, with no drift |
