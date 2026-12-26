import { preferencesSchema } from './preferences.schemas.js';

describe('preferencesSchema', () => {
  it('fills defaults for an empty body', () => {
    expect(preferencesSchema.parse({})).toEqual({
      cuisines: [],
      priceLevels: [],
      dietary: [],
      homeLatitude: null,
      homeLongitude: null,
      maxDistanceKm: 10,
    });
  });

  it('deduplicates and sorts', () => {
    const parsed = preferencesSchema.parse({
      cuisines: ['Thai', 'Thai', 'Mexican'],
      priceLevels: [3, 1, 3],
    });
    expect(parsed.cuisines).toEqual(['Thai', 'Mexican']);
    expect(parsed.priceLevels).toEqual([1, 3]);
  });

  it('requires latitude and longitude together', () => {
    expect(preferencesSchema.safeParse({ homeLatitude: 39.95 }).success).toBe(
      false,
    );
    expect(
      preferencesSchema.safeParse({
        homeLatitude: 39.95,
        homeLongitude: -75.16,
      }).success,
    ).toBe(true);
  });

  it('rejects out-of-range price levels', () => {
    expect(preferencesSchema.safeParse({ priceLevels: [5] }).success).toBe(
      false,
    );
  });
});
