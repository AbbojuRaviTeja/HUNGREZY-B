import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * Cursor (keyset) pagination. The cursor is an opaque base64url string that
 * encodes the position of the last item returned. Unlike OFFSET, the database
 * seeks straight to that position, so page 500 costs the same as page 1, and
 * rows inserted meanwhile don't shift items between pages.
 */
export const pageQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function encodeCursor(position: unknown): string {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

export function decodeCursor<S extends z.ZodType>(
  cursor: string,
  schema: S,
): z.infer<S> {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    return schema.parse(parsed);
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}

/**
 * Fetch limit + 1 rows, then call this: the extra row only tells us whether
 * another page exists, and is not returned.
 */
export function toPage<T>(
  rows: T[],
  limit: number,
  positionOf: (last: T) => unknown,
): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      hasMore && last !== undefined ? encodeCursor(positionOf(last)) : null,
  };
}

export const idCursorSchema = z.object({ id: z.uuid() });
