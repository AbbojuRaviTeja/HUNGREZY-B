# HUNGREZY database

PostgreSQL 17 + PostGIS 3.5. The model is in `prisma/schema.prisma`. The migrations in
`prisma/migrations` are SQL files: Prisma generates most of each file, and the rules Prisma
can't express (CHECK constraints, triggers, extensions, data moves) are written by hand at
the end of the migration that introduces them.

- CRUD goes through the Prisma client.
- Spatial and other hand-tuned queries are TypedSQL files in `prisma/sql`. Prisma checks
  their parameters and result types against the live schema when it generates the client.

| | |
|---|---|
| Fresh build check | `npm run db:verify`: creates an empty database, applies every migration, diffs it against `schema.prisma` (must be empty) and drops it |
| Demo data | `npm run build && npm run db:seed`: synthetic and deterministic; running it twice changes nothing |
| Repository tests | `test/repositories.e2e-spec.ts`: constraints, triggers, geo, soft delete, idempotency and cascades, against real PostGIS |

## Entity-relationship diagram

```mermaid
erDiagram
    User ||--o| UserProfile : "has (1:1, shared PK)"
    User ||--o| UserPreference : "has (1:1, shared PK)"
    User ||--o{ RefreshToken : "signs in with"
    UserPreference ||--o{ UserCuisinePreference : "prefers"
    Cuisine ||--o{ UserCuisinePreference : ""

    Restaurant ||--o{ RestaurantCategory : ""
    Category ||--o{ RestaurantCategory : "M:N"
    Restaurant ||--o{ RestaurantCuisine : ""
    Cuisine ||--o{ RestaurantCuisine : "M:N"
    Restaurant ||--o{ Menu : "has"
    Menu ||--o{ MenuItem : "lists"

    User ||--o{ Review : "writes"
    Restaurant ||--o{ Review : "receives"
    User ||--o{ SavedRestaurant : "saves"
    Restaurant ||--o{ SavedRestaurant : ""
    User ||--o{ Interaction : "does"
    Restaurant ||--o{ Interaction : ""

    ModelVersion ||--o{ RecommendationRequest : "served"
    User |o--o{ RecommendationRequest : "asked (nullable)"
    Restaurant |o--o{ RecommendationRequest : "seed of SIMILAR"
    RecommendationRequest ||--o{ RecommendationImpression : "served items"
    Restaurant ||--o{ RecommendationImpression : ""
    RecommendationRequest ||--o{ RecommendationFeedback : ""
    User ||--o{ RecommendationFeedback : "gives"
    RecommendationRequest |o--o{ Interaction : "context of"

    User {
        uuid id PK
        text email UK
        text passwordHash
        Role role
    }
    UserProfile {
        uuid userId PK,FK
        text displayName
        text bio
        text avatarUrl
        text homeCity
    }
    UserPreference {
        uuid userId PK,FK
        int[] priceLevels
        text[] dietary
        float homeLatitude
        float homeLongitude
        float maxDistanceKm
    }
    Restaurant {
        uuid id PK
        text yelpBusinessId UK
        text name
        geography location "Point 4326, GiST"
        int priceLevel
        float ratingAvg "trigger"
        timestamptz deletedAt "soft delete"
    }
    Category {
        int id PK
        text name UK
        text slug UK
    }
    Cuisine {
        int id PK
        text name UK
        text slug UK
    }
    Menu {
        uuid id PK
        uuid restaurantId FK
        text name "UK with restaurantId"
    }
    MenuItem {
        uuid id PK
        uuid menuId FK
        int priceCents
        char3 currency
    }
    Review {
        uuid id PK
        uuid userId FK "UK with restaurantId"
        uuid restaurantId FK
        int rating "1..5"
    }
    SavedRestaurant {
        uuid userId PK,FK
        uuid restaurantId PK,FK
    }
    Interaction {
        bigint id PK
        uuid userId FK
        uuid restaurantId FK
        InteractionType type
        Surface surface
        uuid requestId FK
        int position
        int value "RATING only"
        uuid clientEventId "UK with userId"
        timestamptz occurredAt
        timestamptz createdAt
    }
    ModelVersion {
        int id PK
        text version UK
    }
    RecommendationRequest {
        uuid id PK
        uuid userId FK "SET NULL"
        RecommendationKind kind
        int modelVersionId FK
        bool fallback
        bool usedLocation
        float radiusKm
    }
    RecommendationImpression {
        uuid requestId PK,FK
        int position PK
        uuid restaurantId FK "UK with requestId"
        float score
        CandidateSource source
        timestamptz exposedAt
    }
    RecommendationFeedback {
        uuid id PK
        uuid requestId FK
        uuid userId FK
        uuid restaurantId FK
        FeedbackType type
    }
```

The 14 entities the spec asks for map onto these tables:

| Entity | Table(s) |
|---|---|
| users | `User` (credentials and role only) |
| user profiles | `UserProfile` |
| user preferences | `UserPreference` + `UserCuisinePreference` |
| restaurants | `Restaurant` |
| restaurant categories | `Category` + `RestaurantCategory` |
| restaurant cuisines | `Cuisine` + `RestaurantCuisine` |
| restaurant menus | `Menu` + `MenuItem` |
| restaurant reviews | `Review` |
| user interactions | `Interaction` |
| saved restaurants | `SavedRestaurant` |
| recommendation requests | `RecommendationRequest` |
| recommendation impressions | `RecommendationImpression` |
| recommendation feedback | `RecommendationFeedback` |
| model versions | `ModelVersion` |

`RefreshToken` supports auth (rotating refresh tokens with reuse detection).

## Keys

**Primary keys.** The key type depends on how the table is used:

| Key | Used on | Why |
|---|---|---|
| UUID | Users, restaurants, reviews, menus, requests | Ids appear in URLs and can't be guessed or counted, unlike a serial. Clients can also create a recommendation request id before the row exists. |
| `int` identity | `Category`, `Cuisine`, `ModelVersion` | Small lookup tables; their ids are repeated in large join and log tables, so a 4-byte key keeps those tables small. |
| `bigint` identity | `Interaction` | The highest-volume table. The key is append-only and sequential, so new rows always go at the right edge of the index. |
| Composite natural key | `SavedRestaurant (userId, restaurantId)`, join tables, `RecommendationImpression (requestId, position)` | The pair *is* the identity, so a surrogate would only add an index. |
| Shared PK | `UserProfile.userId`, `UserPreference.userId` | Makes the 1:1 relationship structural: at most one profile per user. |

**Foreign keys** are declared for every reference, and each `ON DELETE` rule follows what
the data means:

| On delete of | Rule | Children |
|---|---|---|
| User | CASCADE | profile, preferences, tokens, reviews, saved, interactions, feedback (personal data: see *Privacy*) |
| User | SET NULL | `RecommendationRequest.userId`: the log stays as anonymous aggregate data |
| Restaurant | CASCADE | join rows, menus, reviews, impressions (only reached by a real purge: the API soft-deletes) |
| RecommendationRequest | SET NULL | `Interaction.requestId`: the event stays and only loses its list context |
| ModelVersion | SET NULL | `RecommendationRequest.modelVersionId` |

**Unique constraints** encode the business rules:

| Constraint | Rule |
|---|---|
| `User.email` | One account per email. |
| `Restaurant.yelpBusinessId` | The join key with the ML models. |
| `Category.slug`/`name`, `Cuisine.slug`/`name` | A taxonomy name is stored once. |
| `Review (userId, restaurantId)` | One review per user per place. |
| `Menu (restaurantId, name)` | Menu names don't repeat within a restaurant. |
| `Interaction (userId, clientEventId)` | Idempotent event ingestion. |
| `RecommendationImpression (requestId, restaurantId)` | A list never shows a restaurant twice. |
| `RecommendationFeedback (requestId, userId, restaurantId)` | One feedback per served item (updates overwrite it). |

**CHECK constraints** keep invalid data out whatever the client is: the API, the import
script, or `psql`. They cover:

- Ratings 1..5, price levels 1..4, coordinates within ±90/±180, non-negative money and
  counts.
- `priceLevels <@ {1,2,3,4}`; home latitude and longitude set together or not at all.
- Slug format; https-only avatar URLs.
- `value` present exactly when the interaction is a RATING.
- `occurredAt` at most 5 minutes after `createdAt` (client clocks can't log into the future).
- `k`, `hour`, `diversity` and `radiusKm` ranges on recommendation requests.

All of them are named (`Table_rule`), so a violation tells you which rule broke. The
repository tests hit each family of them.

## Relationships and normalization

- **1:1:** User → UserProfile and User → UserPreference. Credentials, the public profile and
  recommendation inputs change at different rates and have different readers. The auth path
  never loads a bio, and a public profile read can't leak the email or password hash.
- **1:N:** Restaurant → Menu → MenuItem, User → Review, RecommendationRequest → Impression.
- **M:N:** Restaurant ↔ Category, Restaurant ↔ Cuisine and UserPreference ↔ Cuisine, through
  join tables with a composite PK plus an index on the reverse column (`categoryId`,
  `cuisineId`), so lookups are fast in both directions.

The schema is in **3NF**: every non-key column depends on the whole key and on nothing else.
The deliberate departures from that are:

1. **`priceLevels int[]` and `dietary text[]` on UserPreference.** These are closed, tiny
   value sets (1..4; a handful of tags) that are always read and written whole, with the
   preference. A join table would add two tables and a join to every feed request, and buy
   nothing: no other table refers to a price level. CHECK constraints guard the domain.
   Cuisines were *not* kept as an array, because they reference a real entity that is also
   filtered and counted.
2. **`ratingSum`, `ratingCount` and `ratingAvg` on Restaurant.** These are aggregates of
   `Review`, which is redundant by design. Recomputing an average per row on every list page
   would mean scanning reviews, while a stored column can be indexed for `sort=rating` and
   `minRating`.
   - Integrity: `ReviewsService` updates the sum and count in the same transaction as the
     review.
   - A `BEFORE INSERT OR UPDATE` trigger derives
     `ratingAvg = (yelpStars·yelpReviewCount + ratingSum) / (yelpReviewCount + ratingCount)`,
     so the combined average can't drift from its inputs.
   - Yelp's historical numbers stay in their own columns, apart from HUNGREZY's reviews.
3. **`Restaurant.location`** duplicates latitude/longitude as a PostGIS geography. A trigger
   writes it, so the Prisma client never has to send a PostGIS type, and the two can't
   disagree. The repository test checks this after an update.

## Transactions

Every multi-statement write runs in one `prisma.$transaction`, so it commits whole or not at
all:

| Operation | Statements |
|---|---|
| Create / update restaurant | Row, then taxonomy upserts (`ensureTaxonomy`), then join table rewrite |
| Review create / edit / delete / rate | Review row, then `ratingSum`/`ratingCount`, then RATING/REVIEW interaction |
| Save / unsave | Saved row, then SAVE/UNSAVE interaction |
| Replace preferences | Preference row, then cuisine join rows |
| Interaction ingest | `INSERT … ON CONFLICT DO NOTHING`, then `exposedAt` on the matching impressions |
| Log a recommendation list | Request row, then impressions (`createMany`) |
| Feedback | Upsert feedback, then the implied DISMISS/VISIT interaction (only when new or changed) |
| Refresh rotation | Mark the old token rotated, then insert the new one; on reuse, revoke the family |
| Catalog import | One interactive transaction per batch |

The repository tests force a failure in the second statement (a duplicate impression; a
taxonomy name too long for its index) and check that the first statement was rolled back.

## Indexes

Every index exists for a specific query:

| Index | Serves |
|---|---|
| `Restaurant (location)` **GiST** | `ST_DWithin` radius filter (nearby search, feed and fallback) |
| `Restaurant (name gin_trgm_ops)` **GIN** | `name ILIKE '%q%'` search (`pg_trgm`) |
| `Restaurant (ratingAvg DESC, id)` | `sort=rating` keyset pages, `minRating` |
| `Restaurant (yelpReviewCount DESC, id)` | `sort=popular` keyset pages, popularity fallback |
| `Restaurant (city)` | city filter |
| `RestaurantCategory (categoryId)`, `RestaurantCuisine (cuisineId)`, `UserCuisinePreference (cuisineId)` | reverse side of each M:N (the PK covers the forward side) |
| `Review (restaurantId, createdAt)` | a restaurant's reviews, newest first |
| `SavedRestaurant (userId, createdAt)` | "my saved places" pages |
| `Interaction (userId, occurredAt)` | recent activity for the ML profile, exclusion lists |
| `Interaction (type, occurredAt)` | analytics by event type and window |
| `Interaction (requestId)`, `(restaurantId)` | CTR joins; FK lookups on delete |
| `RecommendationRequest (userId, createdAt DESC, id)` | history keyset pages |
| `RecommendationRequest (createdAt)`, `(modelVersionId, createdAt)` | analytics windows, per-model CTR |
| `RecommendationImpression (restaurantId)` | FK lookups; per-restaurant exposure |
| `RefreshToken (userId)`, `(familyId)` | revoke all of a user's tokens / one family |

Partial indexes (e.g. `WHERE "deletedAt" IS NULL`) were considered and left out. Prisma
can't declare them, so they would show up as drift in `db:verify` and `migrate dev`. At
this table size the full indexes plus a filter cost little: the plans below include the
`deletedAt` filter. They are the first thing to add if the share of soft-deleted rows grows.

## Query optimization: measured plans

These come from `EXPLAIN (ANALYZE, BUFFERS)` on a scratch database with **50,000 synthetic
restaurants** spread over ~1° around Philadelphia (2% soft-deleted). 40 seed rows would be
too few: the planner rightly prefers a sequential scan there. Cache was warm, on PostgreSQL
17.5 / PostGIS 3.5.2, on a laptop.

**Nearby: 2 km around City Hall, cuisine = thai, nearest first** (`prisma/sql/nearbyRestaurants.sql`)

```
Limit (actual time=3.873..3.877 rows=12)
  -> Sort  Sort Key: st_distance(r.location, ...), r.id   quicksort 25kB
     -> Nested Loop Semi Join (rows=12)
        -> Bitmap Heap Scan on "Restaurant" r (rows=58)
             Filter: "deletedAt" IS NULL AND st_dwithin(location, ..., 2000)
             -> Bitmap Index Scan on "Restaurant_location_idx" (rows=115)
                  Index Cond: location && _st_expand(..., 2000)
        -> Index Only Scan using "RestaurantCuisine_pkey" (loops=58)
        -> Index Scan using "Cuisine_pkey" ... Filter: slug = 'thai'
Execution Time: 3.959 ms
```

- `ST_DWithin` on `geography` is index-assisted: the GiST index returns only the 115 points
  whose boxes overlap the expanded search area, out of 50,000. The exact spheroid distance
  is then checked on those (58 inside 2 km).
- `ST_Distance` is computed only for survivors, and sorting 12 rows is free.
- The cuisine filter is an `EXISTS` semi-join on the composite PK, so it stops at the first
  match and needs no `DISTINCT`.
- The first, cold run took 112 ms, almost all of it PostGIS loading its spheroid parameters
  once per connection. The connection pool keeps that off the request path.

**Browse `sort=rating`, the page after row 30,000** (explicit keyset)

```
Limit (actual time=3.155..3.186 rows=21)
  -> Index Scan using "Restaurant_ratingAvg_id_idx"
       Index Cond: "ratingAvg" IS NOT NULL AND "ratingAvg" <= 2.5
       Filter: "deletedAt" IS NULL AND ("ratingAvg" < 2.5 OR ("ratingAvg" = 2.5 AND id > '814f…'))
       Rows Removed by Filter: 2835
Execution Time: 3.206 ms
```

The same page with `OFFSET 30000` scans and sorts 49,000 rows, spilling to disk: **39.0 ms**.
The 2,835 filtered rows are the ties at exactly 2.5 that sit before the cursor's id. The
synthetic ratings only have 9 distinct values; real averages are far more spread out.

**Name search** `name ILIKE '%a1b%'`

```
Limit (actual time=0.047..0.133 rows=21)
  -> Bitmap Heap Scan on "Restaurant"  Recheck Cond: name ~~* '%a1b%'
     -> Bitmap Index Scan on "Restaurant_name_idx" (rows=42)
Execution Time: 0.152 ms
```

A B-tree can't serve a leading wildcard; the trigram GIN index can.

### A Prisma 7 pitfall that was fixed

Paging was first built on Prisma's `cursor` option. Its generated SQL turned out to have
**no `LIMIT`**: it re-reads every row after the cursor, sorts them all, and applies `take` in
memory. On the 50k table that was a full sequential scan plus a sort of 48,700 rows
(≈60 ms per page), and it gets slower as the table grows.

All list endpoints now use explicit keyset predicates:

```sql
WHERE col <= :v                                    -- seekable bound, implied by the OR
  AND (col < :v OR (col = :v AND id > :id))        -- exact "after (v, id)"
ORDER BY col DESC, id ASC
LIMIT :limit + 1
```

The redundant first term is what lets the `(col DESC, id)` index seek. Without it, the `OR`
makes Postgres walk the index from the top and filter.

- The cursor is opaque base64url JSON of `{sort, value, id}`. A cursor from one sort is
  rejected with 400 if it's used with another.
- `sort=rating` lists only rated restaurants. That keeps `NULL` out of the comparison, and
  matches the index order (Prisma can't declare `NULLS LAST` on an index).

## Pagination

- Keyset (cursor) pagination everywhere: restaurants (each sort), nearby `(distance, id)`,
  reviews, saved places, recommendation history and the admin user list.
- The service fetches `limit + 1` rows; the extra row only tells it whether `nextCursor` is
  set.
- Page *n* costs the same as page 1. A row inserted meanwhile can't shift items between
  pages, which OFFSET can't guarantee.
- `limit` is 1..100.

## Soft delete

Only **restaurants** are soft-deleted (`deletedAt`). This is justified for restaurants:

- Reviews, saved places, interactions and recommendation logs refer to them. A hard delete
  would either cascade away the history the models train on, or fail on the FKs.
- A closure is often temporary, and admins can `POST /restaurants/:id/restore`.
- Every read filters `deletedAt IS NULL`: the repository, the TypedSQL files, the
  popularity fallback, the ML result mapping and saved-place lists.

`isOpen` is a separate thing: the business's own open/closed status from the catalog.

Soft delete is **not** used for the other tables:

- **Users** are hard-deleted, which honours the right to erasure (see below).
- **Reviews, saved places and menus** are deleted outright, because nothing refers to them.
  A deleted review also gives the rating aggregate back, in the same transaction.

## Geography

`Restaurant.location geography(Point, 4326)`: WGS84 longitude/latitude, with distances in
metres on the spheroid.

| Need | How |
|---|---|
| Radius filter | `ST_DWithin(location, point, metres)`, index-assisted (GiST) |
| Distance | `ST_Distance(location, point)`, returned as `distanceMeters` |
| Distance sort | `ORDER BY distance, id`, with keyset `(distance, id) > (:d, :id)` |
| Combined filters | cuisine / category (`EXISTS`), price range, `minRating`, in the same statement |
| Geographic index | `Restaurant_location_idx` (GiST); a repository test asserts the plan uses it |

The feed and the popularity fallback apply the same radius rule. Users' home coordinates
live in `UserPreference` only, and are never copied into logs.

## Interaction tracking

`Interaction` is the append-only event log that the ML side retrains from.

- **Types:**
  - Exposure: `IMPRESSION`.
  - Engagement: `VIEW`, `CLICK`, `SHARE`, `VISIT`.
  - Explicit signals: `SAVE`/`UNSAVE`, `RATING` (with `value`), `REVIEW`.
  - The only explicit negative: `DISMISS`.
  - A missing interaction is never treated as a negative.
- **Context columns:** `surface` (RECOMMENDATION, SIMILAR, SEARCH, NEARBY, SAVED, DETAIL),
  `requestId` and `position` (which list, which slot).
- **Two timestamps:** `occurredAt` is when it happened (client clock: at most 7 days old and
  5 minutes ahead, checked by the API and the CHECK constraint). `createdAt` is when the
  server received it. Chronological training splits use `occurredAt`.
- **Idempotent ingestion:**
  - Clients send a `clientEventId` (UUID) with every event, and keep it across retries.
  - `UNIQUE (userId, clientEventId)` with `INSERT … ON CONFLICT DO NOTHING` turns a retried
    batch into a no-op, and the API reports `{received, inserted, duplicates}`.
  - Duplicate ids within one batch are rejected up front.
  - Server-side events (SAVE from the saved endpoint, RATING/REVIEW, feedback-implied
    DISMISS/VISIT) are written inside the transaction of the action that causes them, so
    they happen exactly once.
- **Who may write what:**
  - Clients may send only IMPRESSION, VIEW, CLICK, VISIT, SHARE and DISMISS.
  - SAVE, RATING and REVIEW come from their own endpoints, so the log can't claim a save
    that didn't happen.
  - A `requestId` must belong to the sender.

### Actual exposures vs offline history

There are three kinds of "a user and a restaurant were connected", kept apart on purpose:

1. **Offline historical data.** The Yelp reviews the models were trained on are not in this
   database. Only their aggregates are (`yelpStars`, `yelpReviewCount`), in columns separate
   from HUNGREZY's own.
2. **Served.** A `RecommendationImpression` row means the backend returned that item at that
   position in that request.
3. **Exposed.** `exposedAt` is set (first time only) when the client reports an
   `IMPRESSION` event for it, i.e. the item was actually rendered on screen.

CTR (`GET /analytics/recommendations/ctr`) is clicks / *exposed*, per model version and
list kind. An item that was served below the fold never counts as a miss.

## Recommendation tracking

| Table | Holds |
|---|---|
| `RecommendationRequest` | Who asked (nullable), the kind (personalized / similar), model version, seed restaurant, `k`, whether the fallback was used, latency, and the coarse context the ranking used: `usedLocation`, `radiusKm`, `hour`, `diversity`, `cuisine` |
| `RecommendationImpression` | Per item: restaurant, position, score, candidate source, `exposedAt` |
| `RecommendationFeedback` | Explicit judgements on served items: LIKE, DISLIKE, NOT_INTERESTED, ALREADY_VISITED, TOO_FAR, TOO_EXPENSIVE |
| `ModelVersion` | Each model version the ML service reported, registered the first time it's seen |

**Candidate source** says which generator nominated an item:

- CONTENT, COLLABORATIVE, MATRIX_FACTORIZATION, POPULARITY, GEOGRAPHIC, SIMILARITY.
- POPULARITY_FALLBACK when the backend filled the list itself because the ML service was
  down or returned too few items.
- UNKNOWN for a source name this backend doesn't know yet, so a new ML version can't break
  logging.

The ML service reports each item's source as the generator with the largest weighted
contribution to its score.

## Privacy

- **No unnecessary personal data in logs:**
  - Recommendation requests store **no coordinates**: only whether a location was used and
    the radius.
  - No IP addresses or user agents are stored anywhere.
  - The access log records the route template, status, latency, request id and user id,
    never query strings, bodies or emails.
- **Erasure:** deleting a user cascades to the profile, preferences, tokens, reviews, saved
  places, interactions and feedback. Recommendation requests keep their rows with
  `userId = NULL`, which preserves served/exposed aggregates without anyone's identity.
  This is covered by a repository test and an e2e test.
- **Public profiles** (`GET /profiles/:userId`) expose the display name, bio, avatar,
  member-since date and review count, never the email or home city.
- **Passwords** are argon2id hashes; refresh tokens are stored only as SHA-256 hashes.

## Migrations

| Migration | What it does |
|---|---|
| `20261226080014_init` | The original schema: PostGIS extension, location trigger, GiST index |
| `20261230090000_catalog_normalization_and_recommendation_tracking` | Profiles split out of User; categories and cuisines normalized; menus; interaction context columns and idempotency key; recommendation tracking tables; `ratingAvg` trigger; `pg_trgm`; CHECK constraints |

The second migration carries existing data across rather than dropping it:

- Display names move to profiles; category arrays and `attributes.cuisines` move to the
  join tables, as do preferred cuisines.
- Interaction `context.rank` moves to `position`.
- `ratingAvg` is backfilled.

It was tested on a copy of the old schema with old-format rows before being applied.

`npm run db:verify` builds a brand-new database from both migrations and diffs it against
`schema.prisma`. The last run reported "No difference detected".
