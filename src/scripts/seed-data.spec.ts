import { buildSeedData, seedId } from './seed-data.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');

describe('seed data', () => {
  it('is deterministic, so re-seeding writes the same ids', () => {
    expect(buildSeedData(NOW)).toEqual(buildSeedData(NOW));
    expect(seedId('x')).toBe(seedId('x'));
    expect(seedId('x')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('respects the schema rules the database enforces', () => {
    const data = buildSeedData(NOW);
    const ids = new Set(data.restaurants.map((r) => r.id));
    expect(ids.size).toBe(40);
    for (const r of data.restaurants) {
      expect(r.priceLevel).toBeGreaterThanOrEqual(1);
      expect(r.priceLevel).toBeLessThanOrEqual(4);
      expect(r.cuisines.length).toBeGreaterThan(0);
    }
    // One review per (user, restaurant), ratings 1..5, never on a deleted row.
    const deleted = new Set(
      data.restaurants.filter((r) => r.deleted).map((r) => r.id),
    );
    const pairs = data.reviews.map((r) => `${r.userId}:${r.restaurantId}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    for (const review of data.reviews) {
      expect(review.rating).toBeGreaterThanOrEqual(1);
      expect(review.rating).toBeLessThanOrEqual(5);
      expect(deleted.has(review.restaurantId)).toBe(false);
    }
    // RATING events carry a value, nothing else does; client event ids are unique.
    for (const e of data.interactions) {
      expect(e.value !== null).toBe(e.type === 'RATING');
      expect(e.position !== null).toBe(e.requestId !== null);
    }
    const eventIds = data.interactions.map((e) => e.clientEventId);
    expect(new Set(eventIds).size).toBe(eventIds.length);
  });

  it('keeps served and exposed apart in the logged list', () => {
    const { request, interactions } = buildSeedData(NOW);
    const exposed = request.impressions
      .filter((i) => i.exposedAt)
      .map((i) => i.restaurantId);
    const reported = interactions
      .filter((e) => e.type === 'IMPRESSION' && e.requestId === request.id)
      .map((e) => e.restaurantId);
    expect(request.impressions).toHaveLength(5);
    expect(exposed).toEqual(reported);
    const served = new Set(request.impressions.map((i) => i.restaurantId));
    for (const f of request.feedback)
      expect(served.has(f.restaurantId)).toBe(true);
  });

  it('uses only reserved example.com addresses', () => {
    for (const user of buildSeedData(NOW).users)
      expect(user.email).toMatch(/@example\.com$/);
  });
});
