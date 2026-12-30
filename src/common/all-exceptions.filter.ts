import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';

/** The one error shape every endpoint returns. */
export interface ErrorBody {
  statusCode: number;
  /** Stable machine-readable code; clients branch on this, not on message. */
  code: string;
  error: string;
  message: string;
  details?: unknown;
  /** The X-Request-ID of the failed request, to find it in the logs. */
  requestId?: string;
  path: string;
  timestamp: string;
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'unprocessable',
  429: 'rate_limited',
  500: 'internal_error',
  503: 'service_unavailable',
};

/** Connection-level database failures (server down, unreachable, pool gone). */
const DB_DOWN =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|Connection terminated|connection timeout|Can't reach database|server closed the connection|the database system is (starting up|shutting down)/i;

export function isDatabaseUnavailable(exception: unknown): boolean {
  if (exception instanceof Prisma.PrismaClientInitializationError) return true;
  if (
    exception instanceof Prisma.PrismaClientKnownRequestError &&
    ['P1001', 'P1002', 'P1008', 'P1017'].includes(exception.code)
  ) {
    return true;
  }
  // Driver-adapter errors carry the pg error as message or cause.
  let current: unknown = exception;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && DB_DOWN.test(code)) return true;
    if (DB_DOWN.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

/**
 * Maps every thrown error to ErrorBody. Known Prisma errors become the HTTP
 * status they mean (unique violation -> 409, missing row -> 404), so services
 * can let the database enforce invariants. Anything unexpected is logged with
 * its stack and returned as a generic 500 that leaks no internals.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const { statusCode, message, details, code } = this.describe(exception);
    if (code === 'database_unavailable') {
      this.logger.error(
        `${request.method} ${request.originalUrl} -> 503 database unavailable: ${
          exception instanceof Error ? exception.message : String(exception)
        }`,
      );
    } else if (statusCode >= 500) {
      this.logger.error(
        `${request.method} ${request.originalUrl} -> ${statusCode}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const requestId = (request as Request & { id?: string }).id;
    const body: ErrorBody = {
      statusCode,
      code: code ?? CODE_BY_STATUS[statusCode] ?? 'error',
      error: HttpStatus[statusCode] ?? 'ERROR',
      message,
      ...(details === undefined ? {} : { details }),
      ...(requestId ? { requestId } : {}),
      path: request.originalUrl,
      timestamp: new Date().toISOString(),
    };
    if (statusCode === 503) response.setHeader('Retry-After', '5');
    response.status(statusCode).json(body);
  }

  describe(exception: unknown): {
    statusCode: number;
    message: string;
    details?: unknown;
    code?: string;
  } {
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const payload = exception.getResponse();
      if (typeof payload === 'string') return { statusCode, message: payload };
      const { message, details } = payload as {
        message?: unknown;
        details?: unknown;
      };
      return {
        statusCode,
        ...(message === 'Validation failed' && { code: 'validation_failed' }),
        message: Array.isArray(message)
          ? message.join('; ')
          : typeof message === 'string'
            ? message
            : exception.message,
        details,
      };
    }

    if (isDatabaseUnavailable(exception)) {
      return {
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: 'Database unavailable, try again shortly',
        code: 'database_unavailable',
      };
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      switch (exception.code) {
        case 'P2002':
          return {
            statusCode: HttpStatus.CONFLICT,
            message: 'Resource already exists',
            details: exception.meta?.target,
          };
        case 'P2025':
          return {
            statusCode: HttpStatus.NOT_FOUND,
            message: 'Resource not found',
          };
        case 'P2003':
          return {
            statusCode: HttpStatus.BAD_REQUEST,
            message: 'Referenced resource does not exist',
          };
      }
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
    };
  }
}
