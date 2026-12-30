import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const aiswSettings = defineSettings({
  id: "aisw",
  scope: "host",
  version: 1,
  schema: z.object({
    /** aisw executable on the daemon host; a bare name is resolved on the daemon's PATH. */
    aiswPath: z.string().default("aisw"),
  }),
});
