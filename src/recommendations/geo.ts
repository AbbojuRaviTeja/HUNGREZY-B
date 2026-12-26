const EARTH_RADIUS_M = 6_371_008.8; // mean Earth radius (IUGG)

/**
 * Great-circle distance with the haversine formula:
 *
 *   a = sin²(Δφ/2) + cos φ1 · cos φ2 · sin²(Δλ/2)
 *   d = 2R · atan2(√a, √(1−a))
 *
 * φ is latitude and λ longitude, in radians. It treats the Earth as a sphere,
 * so it's off by up to ~0.5% compared to PostGIS geography (which uses the
 * WGS84 spheroid). That's fine for filtering a few dozen ML results in
 * memory; radius queries over the whole table go to PostGIS.
 */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dPhi = toRad(lat2 - lat1);
  const dLambda = toRad(lng2 - lng1);
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
