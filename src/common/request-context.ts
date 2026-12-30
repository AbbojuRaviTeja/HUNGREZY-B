import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context that follows the async call chain, so code far from the
 * controller (the ML client) can read the request id without it being passed
 * through every signature.
 */
export const requestContext = new AsyncLocalStorage<{ requestId: string }>();

export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}
