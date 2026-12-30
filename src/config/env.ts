import { z } from 'zod';

/**
 * Every environment variable the app reads, validated once at startup.
 * A missing or malformed value stops the boot with a clear message instead of
 * failing later on the first request that touches it.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  JWT_ACCESS_SECRET: z
    .string()
    .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  ML_SERVICE_URL: z.url().default('http://localhost:8000'),
  // Total time budget for one ML call, retries included.
  ML_TIMEOUT_MS: z.coerce.number().int().positive().default(800),
  // Extra attempts after a transient failure (connection error, 502/503/504).
  ML_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  // Circuit breaker: after this many consecutive failures, skip the ML service
  // for ML_CIRCUIT_RESET_MS and serve the fallback straight away.
  ML_CIRCUIT_FAILURES: z.coerce.number().int().positive().default(5),
  ML_CIRCUIT_RESET_MS: z.coerce.number().int().positive().default(15_000),
  // Shared secret the ML service checks (its HUNGREZY_SERVICE_TOKEN). Optional
  // in development; an empty value means "not set".
  ML_SERVICE_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .min(16, 'ML_SERVICE_TOKEN must be at least 16 characters')
      .optional(),
  ),
  // Shared response cache. Unset: in-process memory (one instance only).
  // Bound on opening a database connection (pg's default is no limit).
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  REDIS_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.url({ protocol: /^rediss?$/ }).optional(),
  ),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  // Per-operation bound: a slow or down cache counts as a miss after this.
  CACHE_OP_TIMEOUT_MS: z.coerce.number().int().positive().default(150),
  // Cached ML rankings per user (invalidated early by significant changes).
  REC_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(120),
  POPULARITY_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(300),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
});

export type Env = z.infer<typeof envSchema>;

/** Rules that span variables: production must authenticate to the ML service. */
const productionRules = envSchema.superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production' && !env.ML_SERVICE_TOKEN) {
    ctx.addIssue({
      code: 'custom',
      path: ['ML_SERVICE_TOKEN'],
      message: 'ML_SERVICE_TOKEN is required when NODE_ENV=production',
    });
  }
});

/** Used as ConfigModule's `validate` hook. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = productionRules.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
