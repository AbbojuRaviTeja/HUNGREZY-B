import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  AllExceptionsFilter,
  isDatabaseUnavailable,
} from './all-exceptions.filter.js';

const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('db error', {
    code,
    clientVersion: 'test',
  });

describe('AllExceptionsFilter.describe', () => {
  const filter = new AllExceptionsFilter();

  it('keeps HttpException status, message and details', () => {
    expect(
      filter.describe(new NotFoundException('Restaurant not found')),
    ).toEqual({
      statusCode: 404,
      message: 'Restaurant not found',
      details: undefined,
    });
    const details = [{ path: 'email', message: 'Invalid email' }];
    expect(
      filter.describe(
        new BadRequestException({ message: 'Validation failed', details }),
      ),
    ).toEqual({
      statusCode: 400,
      code: 'validation_failed',
      message: 'Validation failed',
      details,
    });
  });

  it('maps Prisma constraint errors to HTTP statuses', () => {
    expect(filter.describe(known('P2002')).statusCode).toBe(409);
    expect(filter.describe(known('P2025')).statusCode).toBe(404);
    expect(filter.describe(known('P2003')).statusCode).toBe(400);
  });

  it('hides the details of unexpected errors', () => {
    expect(
      filter.describe(new Error('password=hunter2 in connection string')),
    ).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
  });

  it('reports an unreachable database as 503 database_unavailable', () => {
    expect(filter.describe(known('P1001'))).toMatchObject({
      statusCode: 503,
      code: 'database_unavailable',
    });
    // What the pg driver adapter throws when the server is down.
    const refused = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:5433'),
      { code: 'ECONNREFUSED' },
    );
    expect(
      filter.describe(new Error('query failed', { cause: refused })),
    ).toMatchObject({ statusCode: 503, code: 'database_unavailable' });
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false);
  });
});
