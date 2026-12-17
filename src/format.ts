/** Mapping of raw NeoDB API shapes to the compact shapes returned to the model (SPEC §6). */

import type { CallToolResult } from "@modelcontextprotocol/server";

export const VISIBILITY = ["public", "followers_only", "private"] as const;
export type Visibility = (typeof VISIBILITY)[number];

export function visibilityName(value: number | null | undefined): Visibility | undefined {
  return value === undefined || value === null ? undefined : VISIBILITY[value];
}

/** Turns a relative NeoDB path (e.g. "/users/alice/") into an absolute URL. */
export function absoluteUrl(baseUrl: string, path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  return new URL(path, baseUrl).href;
}

/** A tool result carrying compact JSON (SPEC D7). */
export function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}
