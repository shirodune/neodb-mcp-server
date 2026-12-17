/** Tag tools (SPEC §6 M4). Tags are added to items with neodb_mark_item. */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { type NeoDBClient, NeoDBError } from "../client.ts";
import {
  type ApiItem,
  type ApiPage,
  type ApiTag,
  compactItem,
  compactTag,
  jsonResult,
  pageResult,
  visibilityValue,
} from "../format.ts";
import { DESTRUCTIVE, page, pageSize, READ_ONLY, WRITE } from "./common.ts";

const tagTitle = z.string().trim().min(1).max(100).describe("Tag title, e.g. 'scifi'");

export function registerTagTools(
  server: McpServer,
  client: NeoDBClient,
  options: { readOnly: boolean },
): void {
  /** Finds one of the user's tags by title. */
  const findTag = async (title: string, signal: AbortSignal) => {
    const data = await client.get<ApiPage<ApiTag>>("/api/me/tag/", { query: { title }, signal });
    const tag = data.data[0];
    if (!tag) {
      throw new NeoDBError(
        404,
        `The user has no tag "${title}". Use neodb_list_tags to see the tags.`,
      );
    }
    return tag;
  };

  server.registerTool(
    "neodb_list_tags",
    {
      title: "List my tags",
      description:
        "List the tags the user has created, recently used first, with their visibility " +
        "(public or private). Tags are added to or removed from items with neodb_mark_item.",
      inputSchema: z.strictObject({ page, page_size: pageSize }),
      annotations: READ_ONLY,
    },
    async ({ page, page_size }, ctx) => {
      const data = await client.get<ApiPage<ApiTag>>("/api/me/tag/", {
        query: { sort: "recent", page, page_size },
        signal: ctx.mcpReq.signal,
      });
      return jsonResult(pageResult(page, data, compactTag));
    },
  );

  server.registerTool(
    "neodb_list_tag_items",
    {
      title: "List items with a tag",
      description:
        "List the items the user has tagged with one tag (compact items). " +
        "Use neodb_get_mark for the user's mark on one of them.",
      inputSchema: z.strictObject({ tag: tagTitle, page, page_size: pageSize }),
      annotations: READ_ONLY,
    },
    async ({ tag, page, page_size }, ctx) => {
      const signal = ctx.mcpReq.signal;
      const found = await findTag(tag, signal);
      const data = await client.get<ApiPage<{ item: ApiItem }>>(`/api/me/tag/${found.uuid}/item/`, {
        query: { page, page_size },
        signal,
      });
      return jsonResult(pageResult(page, data, (row) => compactItem(client.baseUrl, row.item)));
    },
  );

  if (options.readOnly) return;

  server.registerTool(
    "neodb_update_tag",
    {
      title: "Rename a tag or change its visibility",
      description:
        "Rename one of the user's tags (on every item that has it) and/or make it public or private.",
      inputSchema: z.strictObject({
        tag: tagTitle,
        new_title: tagTitle.optional().describe("New title"),
        visibility: z.enum(["public", "private"]).optional(),
      }),
      annotations: WRITE,
    },
    async ({ tag, new_title, visibility }, ctx) => {
      if (new_title === undefined && visibility === undefined) {
        throw new Error("Pass new_title and/or visibility.");
      }
      const signal = ctx.mcpReq.signal;
      const found = await findTag(tag, signal);
      try {
        const saved = await client.request<ApiTag>("PUT", `/api/me/tag/${found.uuid}`, {
          body: {
            title: new_title ?? found.title,
            visibility: visibility ? visibilityValue(visibility) : found.visibility,
          },
          signal,
        });
        return jsonResult(compactTag(saved));
      } catch (error) {
        if (error instanceof NeoDBError && error.status === 409) {
          throw new NeoDBError(
            409,
            `The user already has a tag "${new_title}". Pick another title.`,
          );
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "neodb_delete_tag",
    {
      title: "Delete a tag",
      description:
        "Delete one of the user's tags, removing it from every item that has it. The marks " +
        "themselves stay. Cannot be undone.",
      inputSchema: z.strictObject({ tag: tagTitle }),
      annotations: DESTRUCTIVE,
    },
    async ({ tag }, ctx) => {
      const signal = ctx.mcpReq.signal;
      const found = await findTag(tag, signal);
      await client.request("DELETE", `/api/me/tag/${found.uuid}`, { signal });
      return jsonResult({ tag: found.title, deleted: true });
    },
  );
}
