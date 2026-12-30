import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Logger, NotFoundException } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { LoggingInterceptor } from './logging.interceptor.js';

function context(statusCode = 200): ExecutionContext {
  const req = {
    id: 'req-1',
    method: 'GET',
    baseUrl: '',
    originalUrl: '/api/v1/restaurants/abc?q=secret@example.com',
    route: { path: '/api/v1/restaurants/:id' },
    user: { id: 'u1', email: 'secret@example.com', role: 'USER' },
  };
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ statusCode }),
    }),
  } as unknown as ExecutionContext;
}

describe('LoggingInterceptor', () => {
  it('logs the route template, status and request id, never the URL or email', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(new LoggingInterceptor().intercept(context(), next));
    const entry = log.mock.calls[0][0] as Record<string, unknown>;
    expect(entry).toMatchObject({
      requestId: 'req-1',
      method: 'GET',
      route: '/api/v1/restaurants/:id',
      status: 200,
      userId: 'u1',
    });
    expect(JSON.stringify(entry)).not.toContain('secret');
    log.mockRestore();
  });

  it('logs the HTTP status of a thrown error', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const next: CallHandler = {
      handle: () => throwError(() => new NotFoundException()),
    };
    await expect(
      lastValueFrom(new LoggingInterceptor().intercept(context(), next)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(warn.mock.calls[0][0]).toMatchObject({ status: 404 });
    warn.mockRestore();
  });

  it('logs server errors at error level', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const next: CallHandler = {
      handle: () => throwError(() => new Error('boom')),
    };
    await expect(
      lastValueFrom(new LoggingInterceptor().intercept(context(), next)),
    ).rejects.toThrow('boom');
    expect(error.mock.calls[0][0]).toMatchObject({ status: 500 });
    error.mockRestore();
  });
});
