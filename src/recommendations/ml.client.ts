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

export class MlUnavailableError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(`ML service unavailable: ${reason}`, options);
  }
}

/**
 * HTTP client for the FastAPI ML service. Every call has a hard timeout
 * (ML_TIMEOUT_MS): a slow model must not make the feed slow, because the
 * caller falls back to popularity instead. Responses are validated with Zod,
 * since a bug on the other side shouldn't become a 500 here. When
 * ML_SERVICE_TOKEN is set it is sent as a bearer token; /health stays open.
 */
@Injectable()
export class MlClient {
  private readonly logger = new Logger(MlClient.name);
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly authHeaders: Record<string, string>;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config
      .get('ML_SERVICE_URL', { infer: true })
      .replace(/\/$/, '');
    this.timeoutMs = config.get('ML_TIMEOUT_MS', { infer: true });
    const token = config.get('ML_SERVICE_TOKEN', { infer: true });
    this.authHeaders = token ? { authorization: `Bearer ${token}` } : {};
  }

  recommend(request: MlRecommendRequest): Promise<MlRecommendResponse> {
    return this.call('/v1/recommendations', mlRecommendResponseSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
  }

  similar(businessId: string, k: number): Promise<MlRecommendResponse> {
    const path = `/v1/restaurants/${encodeURIComponent(businessId)}/similar?k=${k}`;
    return this.call(path, mlRecommendResponseSchema, { method: 'GET' });
  }

  async health(): Promise<{ up: boolean; detail?: unknown }> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return {
        up: response.ok,
        detail: await response.json().catch(() => undefined),
      };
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
    const requestId = currentRequestId();
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          ...this.authHeaders,
          ...(requestId && { 'x-request-id': requestId }),
          ...init.headers,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason =
        error instanceof Error && error.name === 'TimeoutError'
          ? `timed out after ${this.timeoutMs}ms`
          : 'connection failed';
      throw new MlUnavailableError(reason, { cause: error });
    }
    if (!response.ok) throw new MlUnavailableError(`HTTP ${response.status}`);

    const parsed = schema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success) {
      this.logger.error(
        `ML response for ${path} violated the contract`,
        parsed.error.message,
      );
      throw new MlUnavailableError('invalid response body');
    }
    return parsed.data;
  }
}
