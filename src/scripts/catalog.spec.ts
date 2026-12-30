import {
  catalogRecordSchema,
  matchesFilter,
  toRestaurantData,
  toTaxonomy,
} from './catalog.js';

// The shape written by HUNGREZY-ML's export_catalog (synthetic values).
const line = {
  catalog_version: 1,
  business_id: 'abc123',
  name: " Pat's King of Steaks ",
  address: '1237 E Passyunk Ave',
  city: 'Philadelphia',
  state: 'PA',
  postal_code: '19147',
  latitude: 39.9332,
  longitude: -75.1593,
  categories: ['Restaurants', 'Cheesesteaks', 'Sandwiches'],
  cuisines: ['Cheesesteaks', 'Sandwiches'],
  price_range: 1,
  is_open: true,
  stars: 3.5,
  review_count: 2000,
  hours: { Monday: '0:0-0:0' },
  attributes: { delivery: true, wifi: 'no', alcohol: null },
};

describe('catalog import', () => {
  it('accepts a line written by the ML exporter', () => {
    expect(catalogRecordSchema.safeParse(line).success).toBe(true);
  });

  it('rejects an unknown catalog version and invalid values', () => {
    expect(
      catalogRecordSchema.safeParse({ ...line, catalog_version: 2 }).success,
    ).toBe(false);
    expect(
      catalogRecordSchema.safeParse({ ...line, latitude: 123 }).success,
    ).toBe(false);
    expect(
      catalogRecordSchema.safeParse({ ...line, price_range: 5 }).success,
    ).toBe(false);
    const { business_id: _id, ...missingId } = line;
    expect(catalogRecordSchema.safeParse(missingId).success).toBe(false);
  });

  it('maps to Restaurant columns, keeping business_id as the model join key', () => {
    const data = toRestaurantData(catalogRecordSchema.parse(line));
    expect(data).toMatchObject({
      yelpBusinessId: 'abc123',
      name: "Pat's King of Steaks",
      priceLevel: 1,
      isOpen: true,
      yelpStars: 3.5,
      yelpReviewCount: 2000,
      hours: { Monday: '0:0-0:0' },
    });
    expect(data.attributes).toEqual({
      delivery: true,
      wifi: 'no',
      alcohol: null,
    });
    expect(data).not.toHaveProperty('categories');
    expect(toTaxonomy(catalogRecordSchema.parse(line))).toEqual({
      categories: ['Restaurants', 'Cheesesteaks', 'Sandwiches'],
      cuisines: ['Cheesesteaks', 'Sandwiches'],
    });
  });

  it('drops the review count when stars are missing', () => {
    const data = toRestaurantData(
      catalogRecordSchema.parse({ ...line, stars: null }),
    );
    expect(data.yelpStars).toBeNull();
    expect(data.yelpReviewCount).toBe(0);
  });

  it('narrows by city and state, case-insensitively', () => {
    const record = catalogRecordSchema.parse(line);
    expect(matchesFilter(record, { city: 'philadelphia', state: 'pa' })).toBe(
      true,
    );
    expect(matchesFilter(record, { city: 'Tampa' })).toBe(false);
    expect(matchesFilter(record, {})).toBe(true);
  });
});
