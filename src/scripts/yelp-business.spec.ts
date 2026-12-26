import {
  type YelpBusiness,
  isWanted,
  parseCategories,
  parsePriceLevel,
  toRestaurantData,
  yelpBusinessSchema,
} from './yelp-business.js';

const business: YelpBusiness = yelpBusinessSchema.parse({
  business_id: 'abc123',
  name: " Pat's King of Steaks ",
  address: '1237 E Passyunk Ave',
  city: 'Philadelphia ',
  state: 'PA',
  postal_code: '19147',
  latitude: 39.9332,
  longitude: -75.1593,
  stars: 3.5,
  review_count: 2000,
  is_open: 1,
  attributes: { RestaurantsPriceRange2: "'1'", WiFi: "u'no'" },
  categories: 'Cheesesteaks, Restaurants, Sandwiches, Restaurants',
  hours: { Monday: '0:0-0:0' },
});

describe('Yelp business parsing', () => {
  it('splits, trims and deduplicates categories', () => {
    expect(parseCategories(business.categories)).toEqual([
      'Cheesesteaks',
      'Restaurants',
      'Sandwiches',
    ]);
    expect(parseCategories(null)).toEqual([]);
  });

  it('parses the price range in its odd encodings', () => {
    expect(parsePriceLevel({ RestaurantsPriceRange2: '2' })).toBe(2);
    expect(parsePriceLevel({ RestaurantsPriceRange2: "'3'" })).toBe(3);
    expect(parsePriceLevel({ RestaurantsPriceRange2: 'None' })).toBeNull();
    expect(parsePriceLevel({ RestaurantsPriceRange2: '9' })).toBeNull();
    expect(parsePriceLevel(null)).toBeNull();
  });

  it('keeps restaurants that match the filter, case-insensitively', () => {
    expect(
      isWanted(business, { city: 'philadelphia', state: 'pa', minReviews: 5 }),
    ).toBe(true);
    expect(isWanted(business, { city: 'Tampa', minReviews: 0 })).toBe(false);
    expect(isWanted(business, { minReviews: 5000 })).toBe(false);
    expect(
      isWanted({ ...business, categories: 'Hair Salons' }, { minReviews: 0 }),
    ).toBe(false);
  });

  it('maps to Restaurant columns', () => {
    const data = toRestaurantData(business);
    expect(data).toMatchObject({
      yelpBusinessId: 'abc123',
      name: "Pat's King of Steaks",
      city: 'Philadelphia',
      priceLevel: 1,
      isOpen: true,
      yelpStars: 3.5,
      yelpReviewCount: 2000,
    });
  });

  it('drops the review count when stars are missing', () => {
    expect(toRestaurantData({ ...business, stars: null }).yelpReviewCount).toBe(
      0,
    );
  });
});

describe('parsePriceLevel edge cases', () => {
  it('rejects non-scalar values instead of stringifying them', () => {
    expect(
      parsePriceLevel({ RestaurantsPriceRange2: { level: 2 } }),
    ).toBeNull();
    expect(parsePriceLevel({ RestaurantsPriceRange2: 3 })).toBe(3);
  });
});
