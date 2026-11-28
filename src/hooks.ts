import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request hooks for hosted deployments (Cloudflare Worker). After a successful login the worker
 * can hand the user a personal connection URL/key; login tools include it in their result.
 */
export interface RequestHooks {
  /** Extra fields to add to a successful login result (e.g. the personal MCP URL). */
  loginExtras?: () => Record<string, unknown>;
}

const store = new AsyncLocalStorage<RequestHooks>();

export const requestHooks = (): RequestHooks => store.getStore() ?? {};

export function withHooks<T>(hooks: RequestHooks, fn: () => Promise<T>): Promise<T> {
  return store.run(hooks, fn);
}
