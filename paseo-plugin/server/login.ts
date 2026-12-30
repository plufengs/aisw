import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AiswProvider, LoginMethod, LoginState } from "../shared/contracts";

/**
 * Official sign-in options of each CLI, run by `aisw <provider> add <name> -- <args>` in an
 * isolated home. Options aisw cannot save as a switchable login are not runnable here.
 */
export const LOGIN_ARGS: Record<LoginMethod, string[] | null> = {
  // agy: prints a Google sign-in link, then reads the authorization code (or landing URL) from stdin.
  "agy-google": ["acp", "--login"],
  // agy reads these from the environment / gcloud; nothing is saved to agy's login files.
  "agy-api-key": null,
  "agy-agent-platform": null,
  // codex: browser sign-in with a local callback server on the daemon host (127.0.0.1:1455).
  "codex-chatgpt": [],
  // codex: link + one-time code, completes when the user signs in anywhere.
  "codex-device": ["--device-auth"],
  // codex: reads the API key from stdin.
  "codex-api-key": ["--with-api-key"],
};

export function providerOf(method: LoginMethod): AiswProvider {
  return method.startsWith("agy-") ? "agy" : "codex";
}

const MAX_OUTPUT = 64 * 1024;
const TIMEOUT_MS = 15 * 60_000;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r/g;

/** Pulls the sign-in link, one-time code and prompts out of the official CLI's output. */
export function parseLoginOutput(method: LoginMethod, output: string): Pick<LoginState, "url" | "code" | "needsCode" | "needsCallback"> {
  const url = /https:\/\/\S+/.exec(output)?.[0];
  const code = method === "codex-device" ? /^\s*([A-Z0-9]{4}-[A-Z0-9]{4,6})\s*$/m.exec(output)?.[1] : undefined;
  return {
    ...(url ? { url } : {}),
    ...(code ? { code } : {}),
    needsCode: method === "agy-google" && /paste the authorization code/i.test(output),
    needsCallback: method === "codex-chatgpt" && /local login server/i.test(output),
  };
}

/**
 * The page codex's browser sign-in redirects to. Only codex's own callback server on this host is
 * accepted; fetching it locally does what a browser on this machine would do.
 */
export function callbackUrl(text: string): URL | null {
  try {
    const u = new URL(text.trim());
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    return u.protocol === "http:" && local && u.port === "1455" && u.pathname.startsWith("/auth/callback") ? u : null;
  } catch {
    return null;
  }
}

export interface SavedLogin {
  name: string;
  duplicateOf?: string;
}

interface Session {
  state: LoginState;
  child: ChildProcessWithoutNullStreams;
  timer: NodeJS.Timeout;
}

/**
 * Runs one sign-in at a time through aisw, which keeps it in an isolated home: the live login is
 * never touched, and an account is saved only if the official CLI wrote credentials. The account is
 * saved under a temporary name, then named automatically (onSaved); the user can rename it later.
 */
export class LoginManager {
  private session: Session | null = null;

  constructor(
    private readonly resolvePath: () => Promise<string>,
    private readonly onSaved: (provider: AiswProvider, tempName: string) => Promise<SavedLogin>,
    private readonly fetchLocal: (url: URL) => Promise<number> = async (url) => (await fetch(url, { redirect: "manual" })).status,
  ) {}

  async start(method: LoginMethod): Promise<LoginState> {
    if (this.session?.state.status === "running") throw new Error("Another sign-in is in progress");
    const args = LOGIN_ARGS[method];
    if (!args) throw new Error("This sign-in option is not saved by the official CLI, so aisw cannot manage it");
    const provider = providerOf(method);
    const tempName = `new-${randomBytes(3).toString("hex")}`;
    const bin = await this.resolvePath();
    const child = spawn(bin, [provider, "add", tempName, "--", ...args], {
      stdio: "pipe",
      windowsHide: true,
      env: { ...process.env, NO_COLOR: "1", BROWSER: process.platform === "win32" ? "" : "true" },
    });
    const state: LoginState = {
      id: randomUUID(),
      provider,
      method,
      name: tempName,
      status: "running",
      output: "",
      needsCode: false,
      needsCallback: false,
      needsSecret: method === "codex-api-key",
    };
    const append = (chunk: Buffer) => {
      state.output = (state.output + chunk.toString("utf8").replace(ANSI, "")).slice(-MAX_OUTPUT);
      Object.assign(state, parseLoginOutput(method, state.output));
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
      Object.assign(state, { needsCode: false, needsCallback: false, needsSecret: false });
      if (code === 0 && /\badded\b/.test(state.output)) {
        state.status = "saving";
        this.onSaved(provider, tempName)
          .then((saved) => Object.assign(state, saved, { status: "succeeded" }))
          .catch((e) => Object.assign(state, { status: "succeeded", error: `Saved as ${tempName}; naming failed: ${(e as Error).message}` }));
      } else {
        state.status = state.error === "Cancelled" ? "cancelled" : "failed";
        state.error ??= /aisw: (.+)/.exec(state.output)?.[1]?.trim() ?? `aisw exited with code ${code}`;
      }
    });
    this.session = { state, child, timer };
    return { ...state };
  }

  status(id: string): LoginState {
    return { ...this.find(id).state };
  }

  /**
   * The user's answer to the official CLI: the agy authorization code, the codex API key (sent to
   * `codex login --with-api-key` and never kept), or the codex callback page URL.
   */
  async input(id: string, text: string): Promise<LoginState> {
    const s = this.find(id);
    const st = s.state;
    if (st.status !== "running") throw new Error("Sign-in is not running");
    const value = text.replace(/[\r\n]+/g, " ").trim();
    if (!value) throw new Error("Empty input");
    if (st.method === "codex-api-key") {
      s.child.stdin.end(`${value}\n`);
      st.needsSecret = false;
      st.output += "\n[API key sent to codex]\n";
    } else if (st.method === "codex-chatgpt") {
      const url = callbackUrl(value);
      if (!url) throw new Error("Paste the address of the page you landed on (http://localhost:1455/auth/callback?...)");
      const status = await this.fetchLocal(url);
      st.output += `\n[callback delivered to codex: HTTP ${status}]\n`;
    } else {
      s.child.stdin.write(`${value}\n`);
      st.needsCode = false;
      st.output += "\n[code submitted, waiting for the CLI…]\n";
    }
    return { ...st };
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

  /** Keeps the session's displayed name in sync after a rename. */
  renamed(provider: AiswProvider, from: string, to: string) {
    const st = this.session?.state;
    if (st && st.provider === provider && st.name === from) {
      st.name = to;
      st.duplicateOf = undefined;
    }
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

/** Default account name from the login's email ("zobboat@gmail.com" -> "zobboat"), made unique. */
export function suggestName(email: string | undefined, kind: string | undefined, taken: ReadonlySet<string>): string {
  const local = (email?.split("@")[0] ?? "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "");
  const base = (local || (kind === "apikey" ? "apikey" : "account")).slice(0, 56);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}
