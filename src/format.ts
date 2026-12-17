/** Mapping of raw NeoDB API shapes to the compact shapes returned to the model (SPEC §6). */

import type { CallToolResult } from "@modelcontextprotocol/server";

// ---- Enums ----

export const VISIBILITY = ["public", "followers_only", "private"] as const;
export type Visibility = (typeof VISIBILITY)[number];

export function visibilityName(value: number | null | undefined): Visibility | undefined {
  return value === undefined || value === null ? undefined : VISIBILITY[value];
}

export function visibilityValue(name: Visibility): number {
  return VISIBILITY.indexOf(name);
}

export const SHELVES = ["wishlist", "progress", "complete", "dropped"] as const;
export type Shelf = (typeof SHELVES)[number];

export const CATEGORIES = [
  "book",
  "movie",
  "tv",
  "music",
  "game",
  "podcast",
  "performance",
] as const;

// ---- Raw API shapes (only the fields we read) ----

export interface ApiItem {
  id?: string;
  uuid: string;
  url?: string;
  type?: string;
  category?: string;
  display_title?: string;
  title?: string;
  orig_title?: string | null;
  year?: number | null;
  pub_year?: number | null;
  release_year?: number | null;
  release_date?: string | null;
  credits?: Array<{ role?: string; name?: string }>;
  rating?: number | null;
  rating_count?: number | null;
  description?: string | null;
  brief?: string | null;
  genre?: string[] | null;
  tags?: string[] | null;
  external_resources?: Array<{ url?: string }> | null;
  [key: string]: unknown;
}

export interface ApiMark {
  shelf_type: Shelf;
  visibility: number;
  item: ApiItem;
  created_time?: string | null;
  comment_text?: string | null;
  rating_grade?: number | null;
  tags?: string[] | null;
}

export interface ApiPage<T> {
  data: T[];
  pages: number;
  count: number;
}

// ---- Compact shapes ----

const PRIMARY_ROLES = new Set(["author", "director", "artist", "developer", "host"]);
const DETAIL_FIELDS = [
  "isbn",
  "pages",
  "publisher",
  "developer",
  "platform",
  "release_date",
  "duration",
  "imdb",
  "language",
  "origin_country",
  "album_type",
  "season_number",
  "episode_count",
] as const;
const DESCRIPTION_LIMIT = 500;

export function compactItem(baseUrl: string, item: ApiItem) {
  const title = item.display_title || item.title || "";
  const creators = [
    ...new Set(
      (item.credits ?? [])
        .filter((c) => c.role && PRIMARY_ROLES.has(c.role) && c.name)
        .map((c) => c.name as string),
    ),
  ].slice(0, 3);
  return dropEmpty({
    uuid: item.uuid,
    category: item.category,
    type: item.type,
    title,
    original_title: item.orig_title && item.orig_title !== title ? item.orig_title : undefined,
    year: itemYear(item),
    creators,
    rating: item.rating ?? undefined,
    rating_count: item.rating_count ?? undefined,
    url: item.id ?? absoluteUrl(baseUrl, item.url),
  });
}

export function itemDetail(baseUrl: string, item: ApiItem) {
  const details: Record<string, unknown> = {};
  for (const field of DETAIL_FIELDS) details[field] = item[field];
  if (details.publisher === undefined) details.publisher = item.pub_house;
  return dropEmpty({
    ...compactItem(baseUrl, item),
    description: truncate(item.description || item.brief, DESCRIPTION_LIMIT),
    genre: item.genre ?? undefined,
    tags: item.tags?.slice(0, 10),
    external_urls: (item.external_resources ?? []).map((r) => r.url).filter(Boolean),
    details: dropEmpty(details),
  });
}

export function compactMark(baseUrl: string, mark: ApiMark) {
  return {
    item: compactItem(baseUrl, mark.item),
    shelf: mark.shelf_type,
    rating: mark.rating_grade || null,
    comment: mark.comment_text || null,
    tags: mark.tags ?? [],
    visibility: visibilityName(mark.visibility),
    created_time: mark.created_time ?? null,
  };
}

/** The list shape shared by search and shelf tools: `{items, page, pages, total, has_more}`. */
export function pageResult<T, U>(page: number, data: ApiPage<T>, map: (row: T) => U) {
  return {
    items: data.data.map(map),
    page,
    pages: data.pages,
    total: data.count,
    has_more: page < data.pages,
  };
}

// ---- Helpers ----

function itemYear(item: ApiItem): number | undefined {
  const year = item.year ?? item.pub_year ?? item.release_year;
  if (typeof year === "number") return year;
  const fromDate = Number.parseInt(item.release_date?.slice(0, 4) ?? "", 10);
  return Number.isNaN(fromDate) ? undefined : fromDate;
}

function truncate(text: string | null | undefined, limit: number): string | undefined {
  if (!text) return undefined;
  const clean = text.trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/** Removes undefined, null, empty strings and empty arrays/objects. */
function dropEmpty<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
      continue;
    out[key] = value;
  }
  return out as Partial<T>;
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
