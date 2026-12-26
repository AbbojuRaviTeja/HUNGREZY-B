import { BadRequestException } from '@nestjs/common';
import {
  decodeCursor,
  encodeCursor,
  idCursorSchema,
  toPage,
} from './pagination.js';

const ID = '3f1c2a4e-8b7d-4c6e-9f0a-1b2c3d4e5f60';

describe('cursor pagination', () => {
  it('round-trips a cursor', () => {
    expect(decodeCursor(encodeCursor({ id: ID }), idCursorSchema)).toEqual({
      id: ID,
    });
  });

  it('rejects garbage and well-formed cursors of the wrong shape with 400', () => {
    expect(() => decodeCursor('not-base64-json', idCursorSchema)).toThrow(
      BadRequestException,
    );
    expect(() =>
      decodeCursor(encodeCursor({ id: 'nope' }), idCursorSchema),
    ).toThrow(BadRequestException);
  });

  it('uses the extra row only to detect a next page', () => {
    const page = toPage([1, 2, 3], 2, (last) => ({ last }));
    expect(page.items).toEqual([1, 2]);
    expect(page.nextCursor).toBe(encodeCursor({ last: 2 }));
  });

  it('returns no cursor on the last page', () => {
    expect(toPage([1, 2], 2, (last) => ({ last }))).toEqual({
      items: [1, 2],
      nextCursor: null,
    });
    expect(toPage([], 2, (last) => ({ last }))).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});
