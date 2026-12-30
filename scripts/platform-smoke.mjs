// End-to-end check of the composed platform (docker-compose.platform.yml):
// the real API, the real ML service, PostGIS and Redis, over HTTP only.
//
//   node scripts/platform-smoke.mjs [full|ml-down|redis-down|db-down|wait-healthy]
//
// full        seeds the synthetic catalog that matches the ML integration bundle
//             (b0-b9 pizza in Philadelphia, b10-b20 sushi in Tampa, b7 closed),
//             then walks the recommendation workflow and checks every answer.
// ml-down     run with the ml service stopped: feeds still answer, from fallback.
// redis-down  run with redis stopped: everything answers, cache reported degraded.
// db-down     run with db stopped: structured 503s, readiness fails.
// wait-healthy  waits until every dependency is back (run after each drill).
//
// The degraded modes reuse the user that `full` created (tokens saved in the OS
// temp directory). API (default http://localhost:3000) and PLATFORM_ENV_FILE
// (default .env.platform, used to run the admin script in the container) can be
// overridden. Exits non-zero on the first failed check; prints a JSON summary.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const API = process.env.API ?? 'http://localhost:3000';
const V1 = `${API}/api/v1`;
const STATE = join(tmpdir(), 'hungrezy-platform-smoke.json');
const mode = process.argv[2] ?? 'full';
const results = [];

function check(name, condition, detail) {
  results.push({ check: name, ok: Boolean(condition) });
  if (!condition) {
    console.error(JSON.stringify({ mode, failed: name, detail }, null, 2));
    process.exit(1);
  }
}

async function call(method, path, options = {}, attempt = 0) {
  const res = await send(method, path, options);
  // Auth routes allow 5 calls a minute per client: wait as told, then retry.
  if (res.status === 429 && attempt < 2) {
    const seconds = Math.min(Number(res.headers.get('retry-after')) || 15, 65);
    await new Promise((r) => setTimeout(r, seconds * 1000));
    return call(method, path, options, attempt + 1);
  }
  return res;
}

async function send(method, path, { token, body, headers = {} } = {}) {
  const started = performance.now();
  const url = path.startsWith('http') ? path : `${V1}${path}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(body && { 'content-type': 'application/json' }),
        ...(token && { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`${method} ${url}: ${error.cause?.code ?? error.message}`, { cause: error });
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return {
    status: res.status,
    body: json,
    headers: res.headers,
    ms: Math.round(performance.now() - started),
  };
}

async function waitFor(predicate, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      // not up yet
    }
    if (Date.now() > until) return undefined;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const yelpOf = (item) => Number(item.restaurant.name.replace('Place ', ''));

async function register(email) {
  const res = await call('POST', '/auth/register', {
    body: { email, password: 'smoke test password', displayName: 'Smoke' },
  });
  check(`register ${email}`, res.status === 201, res.body);
  return res.body;
}

async function full() {
  const ready = await waitFor(async () => {
    const res = await call('GET', `${API}/health/ready`);
    return res.status === 200 && !res.body.info.ml.degraded && res;
  });
  check('API ready with database, cache and ML up', ready, 'timed out');
  check('cache is Redis and healthy', ready.body.info.cache.backend === 'redis' && !ready.body.info.cache.degraded, ready.body.info.cache);
  const modelVersion = ready.body.info.ml.modelVersion;
  check('ML reports a promoted model version', typeof modelVersion === 'string', ready.body.info.ml);

  // Admin, for the catalog. The first admin is made from the server shell.
  const stamp = Date.now();
  const adminEmail = `smoke-admin-${stamp}@example.com`;
  await register(adminEmail);
  // Async on purpose: a blocked event loop would miss the server closing idle
  // keep-alive sockets, and the next request would hit a dead one.
  await promisify(execFile)(
    'docker',
    ['compose', '-f', 'docker-compose.platform.yml', '--env-file', process.env.PLATFORM_ENV_FILE ?? '.env.platform',
      'exec', '-T', 'backend', 'node', 'dist/scripts/promote-admin.js', adminEmail],
  );
  const admin = (await call('POST', '/auth/login', { body: { email: adminEmail, password: 'smoke test password' } })).body;
  check('admin login', admin?.accessToken, admin);

  for (let i = 0; i <= 20; i++) {
    const pizza = i < 10;
    const res = await call('POST', '/restaurants', {
      token: admin.accessToken,
      body: {
        yelpBusinessId: `b${i}`,
        name: `Place ${i}`,
        city: pizza ? 'Philadelphia' : 'Tampa',
        state: pizza ? 'PA' : 'FL',
        latitude: (pizza ? 39.95 : 27.95) + i * 0.001,
        longitude: pizza ? -75.16 : -82.45,
        categories: ['Restaurants', ...(pizza ? ['Pizza', 'Italian'] : ['Sushi Bars', 'Japanese'])],
        cuisines: pizza ? ['Pizza', 'Italian'] : ['Sushi Bars', 'Japanese'],
        priceLevel: pizza ? 1 : 3,
        isOpen: i !== 7,
      },
    });
    check(`catalog b${i}`, res.status === 201 || res.status === 409, res.body);
  }
  const listed = await call('GET', '/restaurants?sort=name&limit=100');
  const idOf = new Map(listed.body.items.map((r) => [r.name, r.id]));
  check('catalog listed', idOf.size >= 20, listed.body);

  // A new user with onboarding preferences and no history: cold start.
  const user = await register(`smoke-user-${stamp}@example.com`);
  const prefs = await call('PUT', '/users/me/preferences', {
    token: user.accessToken,
    body: { cuisines: ['Japanese'], priceLevels: [3], homeLatitude: 27.96, homeLongitude: -82.45, maxDistanceKm: 20 },
  });
  check('preferences saved', prefs.status === 200, prefs.body);

  const feed = await call('GET', '/recommendations?k=5', { token: user.accessToken, headers: { 'x-request-id': `smoke-${stamp}` } });
  check('feed answers 200', feed.status === 200, feed.body);
  check('feed ranked by the ML service (no fallback)', feed.body.fallback === false && feed.body.modelVersion === modelVersion, feed.body);
  check('feed has 5 unique items', feed.body.items.length === 5 && new Set(feed.body.items.map((i) => i.restaurant.id)).size === 5, feed.body.items);
  check('feed honours the Japanese preference and location', feed.body.items.every((i) => yelpOf(i) >= 10), feed.body.items.map(yelpOf));
  check('every item carries an ML candidate source', feed.body.items.every((i) => !['POPULARITY_FALLBACK', 'UNKNOWN'].includes(i.source)), feed.body.items.map((i) => i.source));
  check('request id echoed', feed.headers.get('x-request-id') === `smoke-${stamp}`, Object.fromEntries(feed.headers));

  // Exposure is recorded when the client shows the item, once.
  const event = {
    clientEventId: crypto.randomUUID(),
    restaurantId: feed.body.items[0].restaurant.id,
    type: 'IMPRESSION',
    surface: 'RECOMMENDATION',
    requestId: feed.body.requestId,
    position: 1,
  };
  const ev1 = await call('POST', '/interactions', { token: user.accessToken, body: { events: [event] } });
  const ev2 = await call('POST', '/interactions', { token: user.accessToken, body: { events: [event] } });
  check('impression recorded once', ev1.status === 202 && ev1.body.inserted === 1 && ev2.body.duplicates === 1, [ev1.body, ev2.body]);

  const pizzaFeed = await call('GET', '/recommendations?k=20&category=Pizza&lat=39.955&lng=-75.16&radiusKm=10', { token: user.accessToken });
  check('explicit filter: only open pizza places', pizzaFeed.status === 200 && pizzaFeed.body.items.length > 0 && pizzaFeed.body.items.every((i) => yelpOf(i) < 10 && yelpOf(i) !== 7), pizzaFeed.body.items?.map(yelpOf));

  const similar = await call('GET', `/restaurants/${idOf.get('Place 2')}/similar?k=3`);
  check('similar restaurants from the ML service', similar.status === 200 && similar.body.items.length > 0 && similar.body.items[0].source !== 'POPULARITY_FALLBACK' && !similar.body.items.some((i) => yelpOf(i) === 2), similar.body);

  const bad = await call('GET', '/recommendations?lat=200&lng=0', { token: user.accessToken, headers: { 'x-request-id': 'smoke-bad' } });
  check('invalid location: structured 400', bad.status === 400 && bad.body.code === 'validation_failed' && bad.body.requestId === 'smoke-bad', bad.body);

  const unauth = await call('GET', '/recommendations');
  check('feed requires authentication', unauth.status === 401, unauth.body);

  const again = await call('GET', '/recommendations?k=5', { token: user.accessToken });
  check('repeat feed (cached ranking) answers the same list', JSON.stringify(again.body.items.map((i) => i.restaurant.id)) === JSON.stringify(feed.body.items.map((i) => i.restaurant.id)), [again.ms, feed.ms]);

  writeFileSync(STATE, JSON.stringify({ token: user.accessToken, similarId: idOf.get('Place 2') }));
  return { modelVersion, feedMs: feed.ms, cachedFeedMs: again.ms };
}

function saved() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    check('saved smoke user (run `full` first)', false, STATE);
  }
}

async function mlDown() {
  const { token } = saved();
  const ready = await call('GET', `${API}/health/ready`);
  check('still ready (ML is optional)', ready.status === 200 && ready.body.info.ml.degraded === true, ready.body);
  // A different k makes a different ML request, so no cached ranking can hide the outage.
  const feed = await call('GET', '/recommendations?k=7', { token });
  check('feed answers from popularity fallback', feed.status === 200 && feed.body.fallback === true && feed.body.modelVersion === null && feed.body.items.length > 0, feed.body);
  check('fallback respects the location preference', feed.body.items.every((i) => yelpOf(i) >= 10), feed.body.items.map(yelpOf));
  check('fallback answers quickly', feed.ms < 3000, feed.ms);
  return { feedMs: feed.ms, circuit: ready.body.info.ml.circuit };
}

async function redisDown() {
  const { token, similarId } = saved();
  const ready = await call('GET', `${API}/health/ready`);
  check('still ready, cache degraded', ready.status === 200 && ready.body.info.cache.degraded === true, ready.body);
  const feed = await call('GET', '/recommendations?k=6', { token });
  check('feed still ML-ranked without the cache', feed.status === 200 && feed.body.fallback === false, feed.body);
  const detail = await call('GET', `/restaurants/${similarId}`);
  check('restaurant detail without the cache', detail.status === 200, detail.body);
  return { feedMs: feed.ms, detailMs: detail.ms };
}

async function dbDown() {
  const { token } = saved();
  const ready = await call('GET', `${API}/health/ready`);
  check('not ready without the database', ready.status === 503, ready.body);
  const live = await call('GET', `${API}/health/live`);
  check('still live (no restart loop)', live.status === 200, live.body);
  const list = await call('GET', '/restaurants');
  check('structured 503 database_unavailable', list.status === 503 && list.body.code === 'database_unavailable' && list.headers.get('retry-after') === '5', list.body);
  const feed = await call('GET', '/recommendations', { token });
  check('feed also 503, never a 500', feed.status === 503, feed.body);
  return { listMs: list.ms };
}

// After a drill: wait until the stack is fully back (DB ready, cache healthy,
// ML circuit closed again), so the next step starts from a healthy platform.
async function waitHealthy() {
  const res = await waitFor(async () => {
    const r = await send('GET', `${API}/health/ready`);
    return r.status === 200 && !r.body.info.ml.degraded && !r.body.info.cache.degraded && r;
  }, 180_000);
  check('platform healthy again', res, 'timed out');
  return { ml: res.body.info.ml, cache: res.body.info.cache };
}

const run = { full, 'ml-down': mlDown, 'redis-down': redisDown, 'db-down': dbDown, 'wait-healthy': waitHealthy }[mode];
if (!run) throw new Error(`unknown mode ${mode}`);
const info = await run();
console.log(JSON.stringify({ mode, passed: results.length, info, checks: results.map((r) => r.check) }, null, 2));
