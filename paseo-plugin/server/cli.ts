import { execFile } from "node:child_process";
import type { Account, Target, UsageResult } from "../shared/contracts";
import { accountSchema, usageResultSchema } from "../shared/contracts";
import { z } from "zod";

/**
 * Runs the aisw CLI with --json. aisw itself only drives the official CLIs
 * (agy, codex); this plugin never touches credentials or vendor APIs.
 */
export class AiswCli {
  constructor(private readonly resolvePath: () => Promise<string>) {}

  async run(args: string[], timeoutMs = 60_000): Promise<unknown> {
    const bin = await this.resolvePath();
    return new Promise((resolve, reject) => {
      execFile(
        bin,
        ["--json", ...args],
        { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(stdout);
          } catch {
            parsed = undefined;
          }
          const cliError =
            parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
              ? (parsed as { error: string }).error
              : undefined;
          if (cliError) return reject(new Error(cliError));
          if (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === "ENOENT")
              return reject(new Error(`aisw not found ("${bin}"). Install aisw or set its path in the plugin settings.`));
            if ((err as { killed?: boolean }).killed) return reject(new Error(`aisw ${args.join(" ")} timed out`));
            return reject(new Error(String(stderr).trim() || err.message));
          }
          if (parsed === undefined) return reject(new Error("aisw returned invalid JSON"));
          resolve(parsed);
        },
      );
    });
  }

  async list(): Promise<Account[]> {
    const out = z.object({ accounts: z.array(accountSchema) }).parse(await this.run(["list"]));
    return out.accounts;
  }

  async doctor() {
    return z
      .object({ checks: z.array(z.object({ provider: z.string(), binary: z.string(), warnings: z.array(z.string()) })) })
      .parse(await this.run(["doctor"])).checks;
  }

  /** One account, through the official CLI. agy needs ~10 s per account. */
  async usage(t: Target): Promise<UsageResult> {
    const out = z
      .object({ results: z.array(usageResultSchema) })
      .parse(await this.run(["usage", `${t.provider}/${t.name}`], 180_000));
    const r = out.results[0];
    if (!r) throw new Error(`aisw returned no usage for ${t.provider}/${t.name}`);
    return r;
  }

  async rename(provider: Target["provider"], from: string, to: string): Promise<void> {
    await this.run([provider, "rename", from, to]);
  }

  async remove(t: Target): Promise<void> {
    await this.run([t.provider, "remove", t.name]);
  }

  async use(t: Target): Promise<Account> {
    const out = z.object({ account: accountSchema }).parse(await this.run([t.provider, "use", t.name]));
    return out.account;
  }
}
