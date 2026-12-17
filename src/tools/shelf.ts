/** User and shelf tools (SPEC §6). */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { NeoDBClient } from "../client.ts";
import { absoluteUrl, jsonResult, visibilityName } from "../format.ts";

interface ApiUser {
  username: string;
  display_name?: string | null;
  url?: string | null;
}

interface ApiPreference {
  default_visibility?: number | null;
  default_crosspost?: boolean | null;
}

export function registerShelfTools(server: McpServer, client: NeoDBClient): void {
  server.registerTool(
    "neodb_get_me",
    {
      title: "Get my NeoDB profile",
      description:
        "Get the NeoDB user this server acts as, the instance URL, and the user's preferences " +
        "(default_visibility for new marks: public, followers_only or private). " +
        "Use it to check which account is connected or that the token works.",
      inputSchema: z.strictObject({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (_args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const [me, pref] = await Promise.all([
        client.get<ApiUser>("/api/me", { signal }),
        client.get<ApiPreference>("/api/me/preference", { signal }),
      ]);
      // Only whitelisted fields: /api/me also returns external accounts incl. the user's email.
      return jsonResult({
        username: me.username,
        display_name: me.display_name || me.username,
        url: absoluteUrl(client.baseUrl, me.url),
        instance: client.baseUrl,
        preferences: {
          default_visibility: visibilityName(pref.default_visibility),
          default_crosspost: pref.default_crosspost ?? false,
        },
      });
    },
  );
}
