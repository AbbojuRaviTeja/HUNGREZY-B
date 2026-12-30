import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import { requestContext } from '../common/request-context.js';
import { MlClient, MlUnavailableError } from './ml.client.js';

const body = { model_version: 'v1', strategy: 'personalized', items: [] };

function client(token?: string): MlClient {
  const values: Partial<Env> = {
    ML_SERVICE_URL: 'http://ml:8000/',
    ML_TIMEOUT_MS: 500,
    ML_SERVICE_TOKEN: token,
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
});
