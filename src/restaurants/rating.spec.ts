import { summarizeRating } from './rating.js';

describe('summarizeRating', () => {
  it('weights each source by its number of ratings', () => {
    // (4.0 * 100 + 10) / (100 + 2) = 410 / 102 = 4.0196...
    const summary = summarizeRating({
      yelpStars: 4,
      yelpReviewCount: 100,
      ratingSum: 10,
      ratingCount: 2,
    });
    expect(summary.average).toBe(4.02);
    expect(summary.count).toBe(102);
    expect(summary.hungrezy).toEqual({ average: 5, count: 2 });
  });

  it('returns null averages when there are no ratings', () => {
    const summary = summarizeRating({
      yelpStars: null,
      yelpReviewCount: 0,
      ratingSum: 0,
      ratingCount: 0,
    });
    expect(summary.average).toBeNull();
    expect(summary.count).toBe(0);
    expect(summary.hungrezy.average).toBeNull();
  });

  it('ignores a Yelp count that has no stars', () => {
    const summary = summarizeRating({
      yelpStars: null,
      yelpReviewCount: 50,
      ratingSum: 8,
      ratingCount: 2,
    });
    expect(summary.average).toBe(4);
    expect(summary.count).toBe(2);
  });
});
