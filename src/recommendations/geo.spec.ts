import { haversineMeters } from './geo.js';

describe('haversineMeters', () => {
  it('is zero for the same point', () => {
    expect(haversineMeters(39.95, -75.16, 39.95, -75.16)).toBe(0);
  });

  it('gives 2πR/360 for one degree of latitude', () => {
    const oneDegree = (2 * Math.PI * 6_371_008.8) / 360; // ≈ 111,195 m
    expect(haversineMeters(0, 0, 1, 0)).toBeCloseTo(oneDegree, 3);
  });

  it('shrinks longitude distance by cos(latitude)', () => {
    const atEquator = haversineMeters(0, 0, 0, 1);
    const at60 = haversineMeters(60, 0, 60, 1);
    expect(at60 / atEquator).toBeCloseTo(0.5, 3);
  });

  it('is symmetric', () => {
    expect(haversineMeters(39.95, -75.16, 40.0, -75.1)).toBeCloseTo(
      haversineMeters(40.0, -75.1, 39.95, -75.16),
      9,
    );
  });
});
