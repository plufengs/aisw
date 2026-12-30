import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The part of Paseo's official config API this plugin uses (`paseo.config`). */
export interface ConfigApi {
  get(): Promise<{ config: { usage?: { enabled: boolean } } }>;
  patch(config: { usage: { enabled: boolean } }): Promise<unknown>;
}

export interface TakeoverState {
  replaced: boolean;
  error?: string;
}

/**
 * Hands Paseo's built-in usage over to aisw and back, through the official daemon config API.
 * A marker file remembers that aisw turned "Check usage" off, so it is switched only on
 * transitions of the setting: re-enabling Check usage in Paseo is respected until the setting
 * is toggled again, and turning the setting off restores the previous value.
 */
export class NativeUsageTakeover {
  private busy: Promise<TakeoverState> | null = null;
  private last: TakeoverState = { replaced: false };

  constructor(private readonly markerPath: string) {}

  get state(): TakeoverState {
    return this.last;
  }

  sync(config: ConfigApi, replace: boolean): Promise<TakeoverState> {
    if (!this.busy) {
      this.busy = this.run(config, replace).finally(() => {
        this.busy = null;
      });
    }
    return this.busy;
  }

  private async run(config: ConfigApi, replace: boolean): Promise<TakeoverState> {
    const applied = existsSync(this.markerPath);
    try {
      if (replace && !applied) {
        const current = await config.get();
        const previous = current.config.usage?.enabled ?? true;
        if (previous) await config.patch({ usage: { enabled: false } });
        mkdirSync(dirname(this.markerPath), { recursive: true, mode: 0o700 });
        writeFileSync(this.markerPath, JSON.stringify({ previousEnabled: previous, at: new Date().toISOString() }), { mode: 0o600 });
      } else if (!replace && applied) {
        let previous = true;
        try {
          previous = JSON.parse(readFileSync(this.markerPath, "utf8")).previousEnabled !== false;
        } catch {
          // default: turn it back on
        }
        await config.patch({ usage: { enabled: previous } });
        rmSync(this.markerPath, { force: true });
      }
      this.last = { replaced: replace };
    } catch (e) {
      this.last = { replaced: applied, error: (e as Error).message };
    }
    return this.last;
  }
}
