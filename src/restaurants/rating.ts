/**
 * A restaurant's ratings come from two sources: the imported Yelp aggregate
 * (stars rounded to 0.5, plus a count) and HUNGREZY's own reviews (an exact
 * sum and count). The combined average weights each source by how many
 * ratings it holds:
 *
 *   average = (yelpStars * yelpCount + ratingSum) / (yelpCount + ratingCount)
 */
export interface RatingSource {
  yelpStars: number | null;
  yelpReviewCount: number;
  ratingSum: number;
  ratingCount: number;
}

export interface RatingSummary {
  average: number | null;
  count: number;
  yelp: { stars: number | null; count: number };
  hungrezy: { average: number | null; count: number };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function summarizeRating(source: RatingSource): RatingSummary {
  const yelpCount = source.yelpStars === null ? 0 : source.yelpReviewCount;
  const count = yelpCount + source.ratingCount;
  const total = (source.yelpStars ?? 0) * yelpCount + source.ratingSum;
  return {
    average: count === 0 ? null : round2(total / count),
    count,
    yelp: { stars: source.yelpStars, count: yelpCount },
    hungrezy: {
      average:
        source.ratingCount === 0
          ? null
          : round2(source.ratingSum / source.ratingCount),
      count: source.ratingCount,
    },
  };
}
