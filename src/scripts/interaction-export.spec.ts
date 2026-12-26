import {
  EXPORT_VERSION,
  toAppEvent,
  type InteractionRow,
} from './interaction-export.js';

const base: InteractionRow = {
  id: 42n,
  userId: '6f1c2b1e-0000-4000-8000-000000000001',
  type: 'CLICK',
  createdAt: new Date('2026-12-01T10:30:00.000Z'),
  context: { source: 'recommendation', rank: 3, modelVersion: 'v20261226' },
  restaurant: { yelpBusinessId: 'abc123' },
};

describe('interaction export', () => {
  it('maps an interaction to an ML app event', () => {
    expect(toAppEvent(base)).toEqual({
      export_version: EXPORT_VERSION,
      event_id: '42',
      user_id: 'app:6f1c2b1e-0000-4000-8000-000000000001',
      business_id: 'abc123',
      event_type: 'click',
      event_ts: '2026-12-01T10:30:00.000Z',
      rank: 3,
      model_version: 'v20261226',
    });
  });

  it('skips restaurants the models do not know', () => {
    expect(
      toAppEvent({ ...base, restaurant: { yelpBusinessId: null } }),
    ).toEqual({
      skip: 'not_in_ml_catalog',
    });
  });

  it('does not export reviews as implicit events', () => {
    expect(toAppEvent({ ...base, type: 'REVIEW' })).toEqual({
      skip: 'type_not_exported',
    });
  });

  it('tolerates missing or malformed context', () => {
    for (const context of [
      null,
      'x',
      [1],
      { rank: -1, modelVersion: 7 },
      { rank: 1.5 },
    ]) {
      const out = toAppEvent({ ...base, context });
      expect(out).toMatchObject({ rank: null, model_version: null });
    }
  });

  it('keeps ids beyond the safe integer range exact', () => {
    const out = toAppEvent({ ...base, id: 9007199254740993n });
    expect(out).toMatchObject({ event_id: '9007199254740993' });
  });
});
