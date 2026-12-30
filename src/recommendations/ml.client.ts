import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import { currentRequestId } from '../common/request-context.js';
import {
  type MlRecommendRequest,
  type MlRecommendResponse,
  mlRecommendResponseSchema,
} from './ml.contract.js';

/** Why the ML service could not answer; callers fall back to popularity. */
export type MlFailureKind =
  'timeout' | 'connection' | 'http' | 'invalid_response' | 'circuit_open';

export class MlUnavailableError extends Error {
  constructor(
    reason: string,
    readonly kind: MlFailureKind = 'http',
    /** The ML service's own error code (its {error: {code}} body), if any. */
    readonly code?: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(`ML service unavailable: ${reason}`, options);
  }
}

/** A failure worth another attempt: the next one may well succeed. */
function isTransient(error: MlUnavailableError): boolean {
  if (error.kind === 'connection') return true;
  if (error.kind !== 'http') return false;
  // 503 model_unavailable means no model is loaded: retrying won't change that.
  if (error.status === 503 && error.code === 'model_unavailable') return false;
  return error.status === 502 || error.status === 503 || error.status === 504;
}

/** The ML service's structured error body: {"error": {"code", "message", "request_id"}}. */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === 'string' ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * HTTP client for the FastAPI ML service (contract: ml.contract.ts).
 *
 * - Auth: ML_SERVICE_TOKEN as a bearer token (required in production).
 * - Correlation: the incoming X-Request-ID is forwarded, so one id appears in
 *   the logs of both services.
 * - Deadline: ML_TIMEOUT_MS is the budget for the whole call, retries
 *   included. A slow model must not make the feed slow: the caller serves
 *   popularity instead.
 * - Retries: up to ML_RETRIES more attempts, only for transient failures
 *   (connection errors, 502, 504, 503 other than "no model loaded"), with
 *   jittered backoff, and only while budget remains. Timeouts are not retried:
 *   the budget is spent. Every call is safe to repeat: GET similar is read
 *   only, and POST /v1/recommendations is a pure function of its body (it
 *   writes nothing). POSTs still carry an Idempotency-Key, identical across
 *   the attempts of one call, so the guarantee survives future changes.
 * - Circuit breaker: after ML_CIRCUIT_FAILURES consecutive failures, calls
 *   fail fast for ML_CIRCUIT_RESET_MS, then one trial call decides.
 * - Responses are validated with Zod: a bug on the other side becomes a
 *   fallback here, not a 500.
 */
@Injectable()
export class MlClient {
  private readonly logger = new Logger(MlClient.name);
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly circuitFailures: number;
  private readonly circuitResetMs: number;
  private readonly authHeaders: Record<string, string>;
  private consecutiveFailures = 0;
  private openUntil = 0;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config
      .get('ML_SERVICE_URL', { infer: true })
      .replace(/\/$/, '');
    this.timeoutMs = config.get('ML_TIMEOUT_MS', { infer: true });
    this.retries = config.get('ML_RETRIES', { infer: true }) ?? 1;
    this.circuitFailures =
      config.get('ML_CIRCUIT_FAILURES', { infer: true }) ?? 5;
    this.circuitResetMs =
      config.get('ML_CIRCUIT_RESET_MS', { infer: true }) ?? 15_000;
    const token = config.get('ML_SERVICE_TOKEN', { infer: true });
    this.authHeaders = token ? { authorization: `Bearer ${token}` } : {};
  }

  recommend(request: MlRecommendRequest): Promise<MlRecommendResponse> {
    return this.call('/v1/recommendations', mlRecommendResponseSchema, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify(request),
    });
  }

  similar(businessId: string, k: number): Promise<MlRecommendResponse> {
    const path = `/v1/restaurants/${encodeURIComponent(businessId)}/similar?k=${k}`;
    return this.call(path, mlRecommendResponseSchema, { method: 'GET' });
  }

  /** Circuit state, for readiness reporting and admin. */
  circuit(): { state: 'closed' | 'open'; consecutiveFailures: number } {
    return {
      state: Date.now() < this.openUntil ? 'open' : 'closed',
      consecutiveFailures: this.consecutiveFailures,
    };
  }

  async health(): Promise<{ up: boolean; detail?: unknown }> {
    try {
      const response = await fetch(`${this.baseUrl}/ready`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const detail = (await response.json().catch(() => undefined)) as
        { ready?: unknown } | undefined;
      // /ready answers 200 with ready=false while no model is loaded.
      return { up: response.ok && detail?.ready !== false, detail };
    } catch (error) {
      return {
        up: false,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async call<S extends z.ZodType>(
    path: string,
    schema: S,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
  ): Promise<z.infer<S>> {
    if (Date.now() < this.openUntil) {
      throw new MlUnavailableError('circuit open', 'circuit_open');
    }
    const deadline = Date.now() + this.timeoutMs;
    let attempt = 0;
    for (;;) {
      try {
        const result = await this.attempt(path, schema, init, deadline);
        this.consecutiveFailures = 0;
        return result;
      } catch (error) {
        if (!(error instanceof MlUnavailableError)) throw error;
        const backoff = 25 * 2 ** attempt + Math.random() * 25;
        const budgetLeft = deadline - Date.now() - backoff;
        if (attempt < this.retries && isTransient(error) && budgetLeft > 50) {
          attempt++;
          this.logger.debug(
            `retrying ${path} after ${error.message} (attempt ${attempt + 1})`,
          );
          await sleep(backoff);
          continue;
        }
        this.recordFailure();
        throw error;
      }
    }
  }

  private recordFailure(): void {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.circuitFailures) {
      this.openUntil = Date.now() + this.circuitResetMs;
      // Half-open: after the reset the next call is a trial; one more failure
      // re-opens the circuit immediately.
      this.consecutiveFailures = this.circuitFailures - 1;
      this.logger.warn(
        `ML circuit open for ${this.circuitResetMs}ms after repeated failures`,
      );
    }
  }

  private async attempt<S extends z.ZodType>(
    path: string,
    schema: S,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> },
    deadline: number,
  ): Promise<z.infer<S>> {
    const requestId = currentRequestId();
    const remaining = Math.max(1, deadline - Date.now());
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          ...this.authHeaders,
          ...(requestId && { 'x-request-id': requestId }),
          ...init.headers,
        },
        signal: AbortSignal.timeout(remaining),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new MlUnavailableError(
        timedOut ? `timed out after ${this.timeoutMs}ms` : 'connection failed',
        timedOut ? 'timeout' : 'connection',
        undefined,
        undefined,
        { cause: error },
      );
    }
    if (!response.ok) {
      const code = await errorCode(response);
      throw new MlUnavailableError(
        `HTTP ${response.status}${code ? ` ${code}` : ''}`,
        'http',
        code,
        response.status,
      );
    }

    const parsed = schema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success) {
      this.logger.error(
        `ML response for ${path} violated the contract`,
        parsed.error.message,
      );
      throw new MlUnavailableError('invalid response body', 'invalid_response');
    }
    return parsed.data;
  }
}
