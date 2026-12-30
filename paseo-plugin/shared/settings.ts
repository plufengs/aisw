import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const aiswSettings = defineSettings({
  id: "aisw",
  scope: "host",
  version: 1,
  schema: z.object({
    /** aisw executable on the daemon host; a bare name is resolved on the daemon's PATH. */
    aiswPath: z.string().default("aisw"),
    /**
     * Also list saved (non-live) accounts in Paseo's built-in usage panel. Off by default: the
     * AI accounts panel is the full view, and Paseo's own sources already show the live logins.
     */
    showInUsagePanel: z.boolean().default(false),
  }),
});
