# HUNGREZY-B

The main backend of **HUNGREZY**, a restaurant recommendation platform. It runs on NestJS 12,
with PostgreSQL + PostGIS through Prisma 7. It handles users, profiles, preferences, auth,
restaurants (with cuisines, categories and menus), reviews, saved places, interactions,
recommendation tracking, analytics and admin. Recommendations come from the FastAPI ML
service in the sibling repo **HUNGREZY-ML**; when that service is slow or down, the backend
falls back to popularity ranking.

- **[docs/api.md](docs/api.md):** modules, every endpoint, validation, guards, logging,
  rate limits, caching and the ML client.
- **[docs/database.md](docs/database.md):** ER diagram, keys and constraints,
  normalization, transactions, indexes with measured query plans, pagination, soft delete,
  geo queries, interaction and recommendation tracking, and privacy.

## Architecture

```
client ──► HUNGREZY-B (NestJS, :3000) ──► PostgreSQL + PostGIS (:5433)
                    ├──► Redis (:6379, optional response cache)
                    │
                    └──► HUNGREZY-ML (FastAPI, :8000)   POST /v1/recommendations
                                                         GET  /v1/restaurants/{id}/similar
```

- **ML contract:** `src/recommendations/ml.contract.ts` is the spec, and HUNGREZY-ML implements
  it. App users are not Yelp users, so the backend sends a *profile* with each request
  (onboarding preferences plus recent interactions) instead of a user id.
- **Business rules stay here:** the ML service ranks, and the backend applies the rules that
  depend on live data (open now, distance, category, dismissed or reviewed places). It asks
  the model for 3× more candidates than it needs.
- **Geo:** `Restaurant.location` is a `geography(Point, 4326)` column kept in sync with
  latitude/longitude by a trigger (first migration) and covered by a GiST index. Spatial
  queries live in `prisma/sql/*.sql` (Prisma TypedSQL).
- **Auth:** short-lived JWT access tokens, plus rotating opaque refresh tokens stored hashed.
  Reusing a rotated token revokes its whole token family.

## Setup

```bash
npm install
cp .env.example .env            # then set JWT_ACCESS_SECRET
docker compose up -d            # PostGIS on localhost:5433, Redis on localhost:6379
npx prisma migrate deploy       # create the schema
npx prisma generate --sql       # Prisma client + TypedSQL types (needs the DB running)
npm run db:verify               # optional: migrations build the schema from empty, no drift
```

Redis is optional: set `REDIS_URL=redis://localhost:6379` to share the response cache
between instances; without it the cache is in-process.

For local development without the Yelp data, load synthetic demo data. It is
deterministic and safe to re-run, and refuses to run with `NODE_ENV=production`:

```bash
npm run build && npm run db:seed   # 40 restaurants in Philadelphia and Tampa, demo users
# sign in as demo1@example.com or admin@example.com, password demo-password-123
# (or set SEED_USER_PASSWORD before seeding)
```

Import restaurants from the catalog the HUNGREZY-ML data pipeline writes, so the
database holds exactly the restaurants the models know (`yelpBusinessId` is the join key):

```bash
npm run build
npm run import:catalog -- --file <HUNGREZY_DATA_DIR>/processed/restaurants_catalog.jsonl
npm run import:catalog -- --file <...> --state PA --city Philadelphia   # one metro only
npm run admin:promote -- you@example.com   # first admin
```

Send app activity back to the ML side for retraining. Views, clicks, saves, unsaves,
dismissals and impressions are exported as JSON Lines (visits, shares and ratings are
recorded but not exported yet: the ML loader doesn't accept those types). Restaurants without a
`yelpBusinessId` are skipped, because the models don't know them. Pass the printed
`last_id` as `--after-id` next time for an incremental export:

```bash
npm run export:interactions -- --out <HUNGREZY_DATA_DIR>/app/interactions.jsonl
# then, in HUNGREZY-ML:
uv run python -m hungrezy_ml.data.app_events <HUNGREZY_DATA_DIR>/app/interactions.jsonl
```

## Run

```bash
npm run start:dev     # http://localhost:3000, Swagger UI at /docs
```

## Tests

```bash
npm test              # unit tests
npm run test:e2e      # API journey + repository/schema tests against a separate
                      # hungrezy_test database (created automatically)
npm run db:verify     # fresh-database migration check
npm run lint
```

Cross-service integration test (the real ML service over HTTP):

```bash
# in HUNGREZY-ML
uv run python scripts/integration_bundle.py ./models-integration
HUNGREZY_MODEL_DIR=./models-integration uv run uvicorn hungrezy_ml.service.app:app --port 8000
# here
ML_INTEGRATION_URL=http://127.0.0.1:8000 npm run test:e2e
```
