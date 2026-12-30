import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { requestContext } from './request-context.js';

const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export type RequestWithId = Request & { id: string };

/**
 * Gives every request an id: the caller's X-Request-ID when it is a safe token
 * (so a gateway's id flows through), otherwise a new UUID. The id is echoed in
 * the response header, appears in every log line for the request, and is
 * forwarded to the ML service (request-context.ts).
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('x-request-id');
    const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    (req as RequestWithId).id = id;
    res.setHeader('X-Request-ID', id);
    requestContext.run({ requestId: id }, next);
  }
}
