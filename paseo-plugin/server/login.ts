import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AiswProvider, LoginState } from "../shared/contracts";

/** Official non-TUI sign-in commands, run by `aisw <provider> add <name> -- <args>` in a sandbox. */
export const LOGIN_ARGS: Record<AiswProvider, string[]> = {
  // Prints a Google sign-in link, then reads the authorization code (or landing URL) from stdin.
  agy: ["acp", "--login"],
  // Prints a link and a one-time code, then waits until the sign-in completes in the browser.
  codex: ["--device-auth"],
};

const MAX_OUTPUT = 64 * 1024;
const TIMEOUT_MS = 15 * 60_000;

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r/g;

/** Pulls the sign-in link, one-time code and input prompt out of the official CLI's output. */
export function parseLoginOutput(provider: AiswProvider, output: string): Pick<LoginState, "url" | "code" | "needsCode"> {
  const url = /https:\/\/\S+/.exec(output)?.[0];
  const code = provider === "codex" ? /^\s*([A-Z0-9]{4}-[A-Z0-9]{4,6})\s*$/m.exec(output)?.[1] : undefined;
  const needsCode = provider === "agy" && /paste the authorization code/i.test(output);
  return { ...(url ? { url } : {}), ...(code ? { code } : {}), needsCode };
}

interface Session {
  state: LoginState;
  child: ChildProcessWithoutNullStreams;
  timer: NodeJS.Timeout;
}

/**
 * Runs one sign-in at a time through aisw, which keeps it in an isolated home: the live login is
 * never touched, and the new account is saved only if the official CLI wrote credentials.
 */
export class LoginManager {
  private session: Session | null = null;

  constructor(
    private readonly resolvePath: () => Promise<string>,
    private readonly onSuccess: (provider: AiswProvider, name: string) => void,
  ) {}

  async start(provider: AiswProvider, name: string): Promise<LoginState> {
    if (this.session?.state.status === "running") throw new Error("Another sign-in is in progress");
    const bin = await this.resolvePath();
    const child = spawn(bin, [provider, "add", name, "--", ...LOGIN_ARGS[provider]], {
      stdio: "pipe",
      windowsHide: true,
      env: { ...process.env, NO_COLOR: "1", BROWSER: process.platform === "win32" ? "" : "true" },
    });
    const state: LoginState = { id: randomUUID(), provider, name, status: "running", output: "", needsCode: false };
    const append = (chunk: Buffer) => {
      state.output = (state.output + chunk.toString("utf8").replace(ANSI, "")).slice(-MAX_OUTPUT);
      Object.assign(state, parseLoginOutput(provider, state.output));
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      state.error = "Sign-in timed out";
      child.kill();
    }, TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      state.status = "failed";
      state.error = (e as NodeJS.ErrnoException).code === "ENOENT" ? `aisw not found ("${bin}")` : e.message;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (state.status !== "running") return;
      state.needsCode = false;
      if (code === 0 && /\badded\b/.test(state.output)) {
        state.status = "succeeded";
        this.onSuccess(provider, name);
      } else {
        state.status = state.error === "Cancelled" ? "cancelled" : "failed";
        state.error ??= /aisw: (.+)/.exec(state.output)?.[1]?.trim() ?? `aisw exited with code ${code}`;
      }
    });
    this.session = { state, child, timer };
    return { ...state };
  }

  status(id: string): LoginState {
    const s = this.find(id);
    return { ...s.state };
  }

  /** Sends the authorization code (or landing URL) to the official CLI's prompt. */
  input(id: string, text: string): LoginState {
    const s = this.find(id);
    if (s.state.status !== "running") throw new Error("Sign-in is not running");
    const line = text.replace(/[\r\n]+/g, " ").trim();
    if (!line) throw new Error("Empty code");
    s.child.stdin.write(`${line}\n`);
    s.state.needsCode = false;
    s.state.output += "\n[code submitted, waiting for the CLI…]\n";
    return { ...s.state };
  }

  cancel(id: string): LoginState {
    const s = this.find(id);
    if (s.state.status === "running") {
      s.state.error = "Cancelled";
      s.state.status = "cancelled";
      s.child.kill();
    }
    return { ...s.state };
  }

  dispose() {
    if (this.session?.state.status === "running") this.session.child.kill();
    if (this.session) clearTimeout(this.session.timer);
  }

  private find(id: string): Session {
    if (!this.session || this.session.state.id !== id) throw new Error("Unknown sign-in session");
    return this.session;
  }
}
