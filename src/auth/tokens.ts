import { createHash, randomBytes } from 'node:crypto';

/**
 * Refresh tokens are 256 random bits, not JWTs: they're only ever checked
 * against the database, so they need no signature, and they can be revoked.
 *
 * They're stored as SHA-256 hashes so a database leak doesn't hand out live
 * sessions. A fast hash is enough here, unlike passwords: with 2^256 possible
 * tokens there's nothing to brute-force, so a slow hash like argon2 would only
 * add latency.
 */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
