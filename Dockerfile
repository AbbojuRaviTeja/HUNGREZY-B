# HUNGREZY backend image (NestJS). Three stages:
#   build    - compiles the app. TypedSQL (prisma generate --sql) checks every
#              query against a live, migrated schema, so this stage runs its own
#              throwaway PostGIS server inside the RUN step: nothing from the
#              host, no network database, and nothing of it ends up in the image.
#   migrate  - `prisma migrate deploy`, run once per release (compose: migrate).
#   runtime  - the default target: compiled app and production dependencies.
# No secrets or data are baked in: DATABASE_URL, JWT_ACCESS_SECRET,
# ML_SERVICE_TOKEN and the rest come from the environment at run time.

FROM node:24-bookworm-slim AS node

FROM postgis/postgis:17-3.5 AS build
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
WORKDIR /app
COPY package.json package-lock.json ./
# argon2 (password hashing) is only used at run time, and its prebuilt binary is
# for the runtime's newer glibc: skip install scripts here, then run only the
# ones the build needs (Prisma's engines, for migrate and generate).
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --fetch-retries=5 --ignore-scripts \
 && npm rebuild prisma @prisma/engines
COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
ENV PGDATA=/tmp/pgdata \
    DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build?schema=public
RUN mkdir -p "$PGDATA" && chown postgres "$PGDATA" \
 && gosu postgres initdb --username=build --auth=trust >/dev/null \
 && gosu postgres pg_ctl -w -o "-c listen_addresses=127.0.0.1" start >/dev/null \
 && gosu postgres createdb --username=build build \
 && npx prisma migrate deploy \
 && npx prisma generate --sql \
 && gosu postgres pg_ctl -w stop >/dev/null \
 && rm -rf "$PGDATA" \
 && npm run build

FROM node:24-bookworm-slim AS migrate
WORKDIR /app
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/prisma.config.ts ./
COPY --from=build /app/prisma ./prisma
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund --fetch-retries=5
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
