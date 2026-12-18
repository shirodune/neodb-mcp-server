/** Pieces shared by the tool modules. */

import * as z from "zod/v4";
import { type NeoDBClient, NeoDBError } from "../client.ts";

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const DESTRUCTIVE = { ...WRITE, destructiveHint: true } as const;

/** Writes that create a new record on every call (notes, collections). */
export const CREATE = { ...WRITE, idempotentHint: false } as const;

/** A NeoDB uuid (items, notes, collections): base62, 22 characters. */
export const uuid22 = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{22}$/, `Expected a 22-character NeoDB ${what} uuid`)
    .describe(`NeoDB ${what} uuid`);

export const itemUuid = z
  .string()
  .trim()
  .regex(
    /^[0-9A-Za-z]{22}$/,
    "Expected a 22-character NeoDB item uuid such as 2rFzXaThldylZrWVMG0TcS",
  )
  .describe("NeoDB item uuid (from neodb_search_catalog or neodb_get_item)");

export const page = z.number().int().min(1).default(1).describe("Page, starting at 1");
export const pageSize = z.number().int().min(1).max(50).default(20).describe("Entries per page");

export const postToFediverse = z
  .boolean()
  .default(false)
  .describe(
    "Also share to the user's linked Mastodon/Misskey accounts (and Threads/Bluesky if public)",
  );

/** Resolves to undefined when NeoDB answers 404. */
export async function orUndefined<T>(request: Promise<T>): Promise<T | undefined> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof NeoDBError && error.status === 404) return undefined;
    throw error;
  }
}

interface ApiPreference {
  default_visibility?: number | null;
  default_crosspost?: boolean | null;
}

export type GetPreference = (signal: AbortSignal) => Promise<ApiPreference>;

/** The user's preferences, fetched once per server instance (SPEC D12); failures are not cached. */
export function preferenceCache(client: NeoDBClient): GetPreference {
  let preference: Promise<ApiPreference> | undefined;
  return (signal) => {
    preference ??= client.get<ApiPreference>("/api/me/preference", { signal }).catch((e) => {
      preference = undefined;
      throw e;
    });
    return preference;
  };
}

/** Visibility for a new record: the user's default, else private — never public by accident. */
export async function defaultVisibility(
  getPreference: GetPreference,
  signal: AbortSignal,
): Promise<number> {
  return (await getPreference(signal)).default_visibility ?? 2;
}

/** Like `Promise.all(items.map(fn))`, but with at most `limit` calls running at once. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
