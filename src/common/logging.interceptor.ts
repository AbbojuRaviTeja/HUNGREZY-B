import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Observable, tap } from 'rxjs';
import { AllExceptionsFilter } from './all-exceptions.filter.js';
import type { AuthUser } from './decorators.js';

// The filter decides the status a failed request is answered with (a lost
// database is 503, a unique violation 409), so the log records that same one.
const errors = new AllExceptionsFilter();

export interface AccessLogEntry {
  requestId: string | undefined;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  userId?: string;
}

/**
 * One structured access-log entry per request. It records the route template
 * (/restaurants/:id), not the concrete URL, so query strings, emails and other
 * values never reach the logs; the user is identified only by internal id.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<
      Request & { id?: string; user?: AuthUser; route?: { path?: string } }
    >();
    const started = performance.now();
    const entry = (status: number): AccessLogEntry => ({
      requestId: req.id,
      method: req.method,
      route: `${req.baseUrl ?? ''}${req.route?.path ?? ''}` || 'unmatched',
      status,
      durationMs: Math.round(performance.now() - started),
      ...(req.user && { userId: req.user.id }),
    });
    return next.handle().pipe(
      tap({
        next: () =>
          this.logger.log(entry(http.getResponse<Response>().statusCode)),
        error: (error: unknown) => {
          const { statusCode: status } = errors.describe(error);
          if (status >= 500) this.logger.error(entry(status));
          else this.logger.warn(entry(status));
        },
      }),
    );
  }
}
