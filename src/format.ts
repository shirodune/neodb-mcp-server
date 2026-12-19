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

export const PROGRESS_TYPES = [
  "page",
  "chapter",
  "part",
  "episode",
  "track",
  "cycle",
  "timestamp",
  "percentage",
] as const;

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
  parent_uuid?: string | null;
  season_uuids?: string[] | null;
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

export interface ApiProgress {
  type: string | null;
  value: string | null;
}

export interface ApiMarkLog {
  shelf_type: Shelf | null;
  timestamp: string;
  comment_text?: string | null;
  rating_grade?: number | null;
  progress_type?: string | null;
  progress_value?: string | null;
}

export interface ApiReview {
  url?: string;
  visibility: number;
  item: ApiItem;
  created_time?: string | null;
  title: string;
  content?: string | null;
  body?: string | null;
}

export interface ApiNote {
  uuid: string;
  item: ApiItem;
  title?: string | null;
  content: string;
  sensitive?: boolean;
  progress_type?: string | null;
  progress_value?: string | null;
  visibility: number;
  created_time: string;
}

export interface ApiTag {
  uuid: string;
  title: string;
  visibility: number;
}

export interface ApiCollection {
  uuid: string;
  url?: string;
  visibility: number;
  title: string;
  description?: string | null;
  brief?: string | null;
  is_dynamic?: boolean;
  query?: string | null;
  item_count_by_category?: Record<string, number> | null;
  created_time?: string;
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
    // Community score, named apart from the user's own `rating` on marks.
    neodb_rating: item.rating ?? undefined,
    neodb_rating_count: item.rating_count ?? undefined,
    url: item.id ?? absoluteUrl(baseUrl, item.url),
  });
}

export function itemDetail(baseUrl: string, item: ApiItem) {
  const details: Record<string, unknown> = {};
  for (const field of DETAIL_FIELDS) details[field] = item[field];
  if (details.publisher === undefined) details.publisher = item.pub_house;
  // Show ↔ season links (SPEC §6 M14); a book edition's parent is a work, which no tool takes.
  details.season_uuids = item.season_uuids;
  if (item.type === "TVSeason") details.show_uuid = item.parent_uuid;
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

/** `{type, value}`, or undefined when no progress is set. */
export function compactProgress(type: string | null | undefined, value: string | null | undefined) {
  return value ? { type: type ?? null, value } : undefined;
}

export function compactMarkLog(log: ApiMarkLog) {
  return dropEmpty({
    time: log.timestamp,
    shelf: log.shelf_type ?? "removed",
    rating: log.rating_grade || undefined,
    comment: log.comment_text,
    progress: compactProgress(log.progress_type, log.progress_value),
  });
}

/** A review without its text (lists, write results). */
export function compactReview(baseUrl: string, review: ApiReview) {
  return {
    item: compactItem(baseUrl, review.item),
    title: review.title,
    visibility: visibilityName(review.visibility),
    created_time: review.created_time ?? null,
    url: absoluteUrl(baseUrl, review.url) ?? null,
  };
}

export function compactNote(note: ApiNote) {
  return dropEmpty({
    note_uuid: note.uuid,
    title: note.title,
    content: note.content,
    progress: compactProgress(note.progress_type, note.progress_value),
    sensitive: note.sensitive ?? false,
    visibility: visibilityName(note.visibility),
    created_time: note.created_time,
  });
}

export function compactTag(tag: ApiTag) {
  return { title: tag.title, visibility: visibilityName(tag.visibility) };
}

export function compactCollection(baseUrl: string, c: ApiCollection) {
  return dropEmpty({
    collection_uuid: c.uuid,
    title: c.title,
    visibility: visibilityName(c.visibility),
    is_dynamic: c.is_dynamic ?? false,
    // Dynamic collections have no stored items; their count is not meaningful.
    item_count: c.is_dynamic
      ? undefined
      : Object.values(c.item_count_by_category ?? {}).reduce((a, b) => a + b, 0),
    url: absoluteUrl(baseUrl, c.url),
  });
}

/** The list shape shared by search, shelf and review tools: `{items, page, pages, total, has_more}`. */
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
export function dropEmpty<T extends Record<string, unknown>>(obj: T): Partial<T> {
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
