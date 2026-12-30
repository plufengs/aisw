// Real sign-in smoke test: start, read the link/code, then cancel. Never completes a login.
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { LoginManager } from "../server/login";

async function main() {
  const lm = new LoginManager(async () => process.env.AISW_BIN || "aisw", async (p, n) => {
    console.log("UNEXPECTED success", p, n);
    return { name: n };
  });
  for (const [provider, method] of [["agy", "agy-google"], ["codex", "codex-device"], ["codex", "codex-chatgpt"]] as const) {
    const s = await lm.start(method);
    const t0 = Date.now();
    let st = lm.status(s.id);
    while (st.status === "running" && !(st.needsCode || st.code || st.needsCallback) && Date.now() - t0 < 30000) {
      await new Promise((r) => setTimeout(r, 200));
      st = lm.status(s.id);
    }
    console.log(method, "url:", st.url?.slice(0, 45) + "…", "code:", st.code ? "<shown>" : "-", "needsCode:", st.needsCode, "needsCallback:", st.needsCallback, `(${Date.now() - t0} ms)`);
    lm.cancel(s.id);
    const t1 = Date.now();
    while (lm.status(s.id).status === "running" && Date.now() - t1 < 15000) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 1500));
    console.log(method, "after cancel:", lm.status(s.id).status, "| leftover sandboxes:", readdirSync(tmpdir()).filter((f) => f.startsWith(`aisw-${provider}-`)).length);
  }
  lm.dispose();
}
main();
