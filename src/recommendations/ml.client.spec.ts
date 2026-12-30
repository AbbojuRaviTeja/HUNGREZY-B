import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import { requestContext } from '../common/request-context.js';
import { MlClient, MlUnavailableError } from './ml.client.js';

const body = { model_version: 'v1', strategy: 'personalized', items: [] };

function client(token?: string, extra: Partial<Env> = {}): MlClient {
  const values: Partial<Env> = {
    ML_SERVICE_URL: 'http://ml:8000/',
    ML_TIMEOUT_MS: 500,
    ML_SERVICE_TOKEN: token,
    ML_RETRIES: 1,
    ML_CIRCUIT_FAILURES: 5,
    ML_CIRCUIT_RESET_MS: 15_000,
    ...extra,
  };
  const config = {
    get: (key: keyof Env) => values[key],
  } as unknown as ConfigService<Env, true>;
  return new MlClient(config);
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function headersOf(
  fetchMock: ReturnType<typeof vi.fn>,
): Record<string, string> {
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  return init.headers as Record<string, string>;
}

describe('MlClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the service token as a bearer header when configured', async () => {
    const fetchMock = stubFetch(Response.json(body));
    await client('token-0123456789abcdef').similar('b1', 5);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://ml:8000/v1/restaurants/b1/similar?k=5',
    );
    expect(headersOf(fetchMock)).toEqual({
      authorization: 'Bearer token-0123456789abcdef',
    });
  });

  it('keeps the content type alongside the token on POST', async () => {
    const fetchMock = stubFetch(Response.json(body));
    await client('token-0123456789abcdef').recommend({
      user_id: 'u1',
      k: 3,
    } as never);
    expect(headersOf(fetchMock)).toEqual({
      authorization: 'Bearer token-0123456789abcdef',
      'content-type': 'application/json',
      'idempotency-key': expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('sends no authorization header without a token', async () => {
    const fetchMock = stubFetch(Response.json(body));
    await client().similar('b1', 5);
    expect(headersOf(fetchMock)).not.toHaveProperty('authorization');
  });

  it('forwards the incoming request id, so one id spans both services', async () => {
    const fetchMock = stubFetch(Response.json(body));
    await requestContext.run({ requestId: 'req-42' }, () =>
      client().similar('b1', 5),
    );
    expect(headersOf(fetchMock)).toEqual({ 'x-request-id': 'req-42' });
  });

  it('treats a rejected token as the service being unavailable', async () => {
    stubFetch(new Response('{}', { status: 401 }));
    await expect(
      client('wrong-token-000000000').similar('b1', 5),
    ).rejects.toThrow(MlUnavailableError);
  });

  it('retries a transient failure once, with the same idempotency key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 502 }))
      .mockResolvedValueOnce(Response.json(body));
    vi.stubGlobal('fetch', fetchMock);
    await client().recommend({ user_id: 'u1', k: 3 } as never);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const keys = fetchMock.mock.calls.map(
      (call) =>
        (call[1] as RequestInit & { headers: Record<string, string> }).headers[
          'idempotency-key'
        ],
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it('does not retry when no model is loaded, and parses the error code', async () => {
    const fetchMock = stubFetch(
      Response.json(
        { error: { code: 'model_unavailable', message: 'no model' } },
        { status: 503 },
      ),
    );
    const error = await client()
      .similar('b1', 5)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MlUnavailableError);
    expect(error).toMatchObject({ code: 'model_unavailable', status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry client errors (4xx)', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 422 }));
    await expect(client().similar('b1', 5)).rejects.toThrow('HTTP 422');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries connection errors but keeps to the overall deadline', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);
    const started = Date.now();
    const error = await client()
      .similar('b1', 5)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'connection' });
    expect(fetchMock).toHaveBeenCalledTimes(2); // ML_RETRIES = 1
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('opens the circuit after repeated failures and fails fast', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);
    const ml = client(undefined, { ML_RETRIES: 0, ML_CIRCUIT_FAILURES: 2 });
    await expect(ml.similar('b1', 5)).rejects.toThrow('connection failed');
    await expect(ml.similar('b1', 5)).rejects.toThrow('connection failed');
    expect(ml.circuit().state).toBe('open');
    await expect(ml.similar('b1', 5)).rejects.toMatchObject({
      kind: 'circuit_open',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // the third call never left
  });

  it('reports a service without a model as not up', async () => {
    stubFetch(Response.json({ ready: false, model_version: null }));
    expect((await client().health()).up).toBe(false);
  });
});
