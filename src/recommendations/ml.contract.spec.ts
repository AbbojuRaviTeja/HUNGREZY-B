import { mlContextSchema, mlRecommendRequestSchema } from './ml.contract.js';
import { feedQuerySchema } from './recommendations.schemas.js';

const request = {
  user_id: 'u1',
  k: 10,
  profile: { cuisines: [], price_levels: [], dietary: [], interactions: [] },
  exclude_business_ids: [],
};

describe('ML request context', () => {
  it('is optional, so older ML services and callers keep working', () => {
    expect(mlRecommendRequestSchema.safeParse(request).success).toBe(true);
  });

  it('accepts a full context and hour or diversity without a location', () => {
    const full = {
      latitude: 39.95,
      longitude: -75.16,
      radius_km: 5,
      hour: 20,
      diversity: 0.3,
    };
    expect(
      mlRecommendRequestSchema.safeParse({ ...request, context: full }).success,
    ).toBe(true);
    expect(mlContextSchema.safeParse({ hour: 8 }).success).toBe(true);
  });

  it.each([
    [{ latitude: 39.95 }],
    [{ radius_km: 5 }],
    [{ latitude: 95, longitude: 0 }],
    [{ hour: 24 }],
    [{ hour: 7.5 }],
    [{ diversity: 1.5 }],
  ])('rejects %j', (context) => {
    expect(mlContextSchema.safeParse(context).success).toBe(false);
  });
});

describe('feed query', () => {
  it('reads the local hour and diversity from the query string', () => {
    expect(feedQuerySchema.parse({ hour: '20', diversity: '0.5' })).toEqual({
      k: 20,
      hour: 20,
      diversity: 0.5,
    });
    expect(feedQuerySchema.safeParse({ hour: '24' }).success).toBe(false);
    expect(feedQuerySchema.safeParse({ diversity: '-0.1' }).success).toBe(
      false,
    );
  });
});
