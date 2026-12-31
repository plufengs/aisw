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
     * Use aisw instead of Paseo's built-in usage: turns the daemon's "Check usage" off once (and
     * back on when this is turned off). The AI accounts summary then takes its place in the sidebar.
     */
    replaceNativeUsage: z.boolean().default(true),
    /** Check live accounts automatically when their reading is older than 10 minutes. */
    autoCheckLive: z.boolean().default(true),
    /** Show quota as used (like Paseo's usage panel) or remaining. */
    display: z.enum(["used", "remaining"]).default("used"),
    /**
     * Also list saved (non-live) accounts in Paseo's built-in usage panel. Off by default: the
     * AI accounts panel is the full view.
     */
    showInUsagePanel: z.boolean().default(false),
  }),
});
export type AiswSettingsValues = z.output<typeof aiswSettings.schema>;
export const DEFAULT_SETTINGS: AiswSettingsValues = aiswSettings.schema.parse({});

/**
 * Per-device display and onboarding choices (kept by each Paseo client, like Paseo's own usage pins).
 * - `pins` lists "<provider>:<window short label>" (e.g. "agy:G5h", "codex:credits") shown in the
 *   sidebar summary; null means "not chosen yet": every window is shown.
 * - `switchRiskAck` records whether the user has acknowledged the first-time account-switch safety
 *   reminder (stop running agents before switching, then reload or fork conversations).
 */
export const aiswDeviceSettings = defineSettings({
  id: "device",
  scope: "device",
  version: 1,
  schema: z.object({
    pins: z.array(z.string()).nullable().default(null),
    switchRiskAck: z.boolean().default(false),
  }),
});
export type AiswDeviceSettingsValues = z.output<typeof aiswDeviceSettings.schema>;
export const DEFAULT_DEVICE_SETTINGS: AiswDeviceSettingsValues = aiswDeviceSettings.schema.parse({});
