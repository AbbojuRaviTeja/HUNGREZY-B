import { validateEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5433/db',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults and coerces numbers', () => {
    const env = validateEnv({ ...valid, PORT: '4000' });
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(900);
    expect(env.ML_TIMEOUT_MS).toBe(800);
  });

  it('splits CORS_ORIGINS into a trimmed list', () => {
    const env = validateEnv({
      ...valid,
      CORS_ORIGINS: ' http://a.test , http://b.test,, ',
    });
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('rejects a short JWT secret and a non-postgres URL, naming both', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'mysql://localhost/db',
        JWT_ACCESS_SECRET: 'short',
      }),
    ).toThrow(
      /DATABASE_URL[\s\S]*JWT_ACCESS_SECRET|JWT_ACCESS_SECRET[\s\S]*DATABASE_URL/,
    );
  });
});
