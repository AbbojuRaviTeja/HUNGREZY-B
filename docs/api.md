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
| GET | `/admin/ml/health` | Proxies the ML service's readiness |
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

**Exception filter.** `AllExceptionsFilter` gives every error the same JSON shape and maps
Prisma errors:

| Prisma error | Meaning | HTTP |
|---|---|---|
| P2002 | unique violation | 409 |
| P2025 | not found | 404 |
| P2003 | foreign key violation | 400 |

Unexpected errors return 500 without internals; the stack is logged with the request id.

**Configuration.** `@nestjs/config` with a Zod schema (`src/config/env.ts`): the app refuses
to start with a missing or invalid variable. See `.env.example`.

**Rate limiting** (`@nestjs/throttler`):

| Scope | Limit |
|---|---|
| Default | 100/min per client |
| Register, login | 5/min |
| Refresh | 20/min |
| Interactions | 300/min |

The counters live in memory, so each instance limits on its own. A multi-instance
deployment would need a shared (Redis) throttler storage.

**Caching** (`@nestjs/cache-manager`, cache-aside). Redis is used when `REDIS_URL` is set
(keys under `hungrezy::`); otherwise there is an in-process store. Only read-heavy data
that is the same for everyone is cached:

| Key | TTL | Invalidated by |
|---|---|---|
| `taxonomy:category`, `taxonomy:cuisine` | 1 h | Admin create/delete; restaurant create, update, deactivate, restore |
| `restaurant:<id>` (details) | `CACHE_TTL_SECONDS` (300) | Update, deactivate, restore; review and rating writes |
| `ml:similar:<id>:<k>` | 10 min | Expiry. The list depends only on the model; filtering for the caller happens after the cache |

The personalized feed is **not** cached: it depends on the user's latest interactions, so a
cached feed would keep showing a place the user just dismissed.

**Transactions.** Every multi-step write is one `prisma.$transaction`; `docs/database.md`
lists them.

**ML client** (`src/recommendations/ml.client.ts`, contract in `ml.contract.ts`):

- Each call has a hard timeout (`ML_TIMEOUT_MS`), and a bearer token is sent when
  `ML_SERVICE_TOKEN` is set.
- Responses are validated against the Zod contract.
- A timeout, connection error, 5xx or invalid response raises `MlUnavailableError`, and the
  feed falls back to popularity ranking. A programming error is not hidden behind the
  fallback.
- The backend sends a *profile* (preferences plus recent interactions), not a user id,
  because app users aren't Yelp users.
- It only applies live business rules: open, not deactivated, within the radius, not
  dismissed or reviewed.

## Tests

| Command | Covers |
|---|---|
| `npm test` | Unit tests: services with mocked repositories, schemas, the logging interceptor, guards, seed data, the cursor and export helpers |
| `npm run test:e2e` | `test/app.e2e-spec.ts` (the user journey over HTTP against a real PostGIS database) and `test/repositories.e2e-spec.ts` (repositories and schema rules). `test/ml-integration.e2e-spec.ts` runs against a real ML service when `ML_INTEGRATION_URL` is set |
| `npm run db:verify` | Migrations build the schema from an empty database, with no drift |
