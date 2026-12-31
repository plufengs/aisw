import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { Account, CachedUsage, Snapshot, Target, UsageResult } from "../shared/contracts";
import { cachedUsageSchema, targetKey } from "../shared/contracts";
import type { AiswCli } from "./cli";

const LIST_TTL_MS = 5_000;
/** A quota reading this recent is reused instead of asking the vendor again. */
const FRESH_MS = 60_000;

interface Waiter {
  resolve(v: CachedUsage): void;
  reject(e: Error): void;
}

/**
 * In-memory plugin state. All quota checks go through one FIFO queue, so the
 * official CLIs are never run in parallel bursts, whoever asks (the accounts
 * screen or Paseo's usage panel).
 */
export class AiswState {
  readonly usage = new Map<string, CachedUsage>();
  private queue: Target[] = [];
  private refreshing: string | null = null;
  private waiters = new Map<string, Waiter[]>();
  private pumping = false;
  private disposed = false;
  private accounts: { at: number; value: Account[] } | null = null;
  private listing: Promise<Account[]> | null = null;

  constructor(
    private readonly cli: AiswCli,
    /** Optional JSON file keeping the last readings across daemon restarts (quota data only, no credentials). */
    private readonly persistPath?: string,
  ) {
    if (!persistPath) return;
    try {
      const saved = z.record(z.string(), cachedUsageSchema).parse(JSON.parse(readFileSync(persistPath, "utf8")));
      for (const [k, v] of Object.entries(saved)) this.usage.set(k, v);
    } catch {
      // missing or unreadable: start empty
    }
  }

  private persist() {
    if (!this.persistPath) return;
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true, mode: 0o700 });
      const tmp = `${this.persistPath}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.usage)), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.persistPath);
    } catch {
      // best effort
    }
  }

  /** Drop readings of accounts that no longer exist. */
  private prune(accounts: Account[]) {
    const keep = new Set(accounts.map(targetKey));
    let changed = false;
    for (const k of [...this.usage.keys()]) {
      if (!keep.has(k) && this.refreshing !== k) {
        this.usage.delete(k);
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /** Saved accounts (single-flight, briefly cached; served from cache while a check runs). */
  async listAccounts(): Promise<Account[]> {
    const cached = this.accounts;
    if (cached && (Date.now() - cached.at < LIST_TTL_MS || this.refreshing)) return cached.value;
    if (!this.listing) {
      this.listing = this.cli
        .list()
        .then((value) => {
          this.accounts = { at: Date.now(), value };
          this.prune(value);
          return value;
        })
        .finally(() => {
          this.listing = null;
        });
    }
    return this.listing;
  }

  async snapshot(): Promise<Snapshot> {
    const base = {
      usage: Object.fromEntries(this.usage),
      refreshing: this.refreshing,
      refreshQueue: this.queue.map(targetKey),
    };
    try {
      const [accounts, checks] = await Promise.all([this.listAccounts(), this.cli.doctor()]);
      return { ...base, accounts, checks };
    } catch (e) {
      return { ...base, accounts: this.accounts?.value ?? [], checks: [], error: (e as Error).message };
    }
  }

  /**
   * Queue live accounts whose reading is missing or older than maxAgeMs (failures included, so a
   * failing account is retried at the same slow pace). Like the official CLIs' own periodic quota
   * refresh, this only ever touches the accounts in use.
   */
  autoRefreshLive(accounts: Account[], maxAgeMs: number): string[] {
    const queued: string[] = [];
    for (const a of accounts) {
      if (!a.active) continue;
      const hit = this.usage.get(targetKey(a));
      if (hit && Date.now() - Date.parse(hit.fetchedAt) < maxAgeMs) continue;
      if (this.enqueue({ provider: a.provider, name: a.name })) queued.push(targetKey(a));
    }
    return queued;
  }

  /** Queue checks for targets (default: every saved account). Returns the queued keys. */
  async refresh(targets?: Target[]): Promise<string[]> {
    const list = targets ?? (await this.listAccounts()).map((a) => ({ provider: a.provider, name: a.name }));
    const queued: string[] = [];
    for (const t of list) {
      if (this.enqueue(t)) queued.push(targetKey(t));
    }
    return queued;
  }

  /** One account's quota for Paseo's usage panel; reuses a fresh reading. */
  fetchNow(t: Target): Promise<CachedUsage> {
    const key = targetKey(t);
    const hit = this.usage.get(key);
    if (hit && !hit.result.error && Date.now() - Date.parse(hit.fetchedAt) < FRESH_MS) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const list = this.waiters.get(key) ?? [];
      list.push({ resolve, reject });
      this.waiters.set(key, list);
      this.enqueue(t);
    });
  }

  /** Moves (or with to=null drops) an account's cached reading after rename/remove. */
  moveReading(provider: string, from: string, to: string | null) {
    const k = `${provider}/${from}`;
    const hit = this.usage.get(k);
    if (!hit) return;
    this.usage.delete(k);
    if (to) this.usage.set(`${provider}/${to}`, { ...hit, result: { ...hit.result, name: to } });
    this.persist();
  }

  /** Forget the cached account list (an account was added outside `use`). */
  invalidateAccounts() {
    this.accounts = null;
  }

  async use(t: Target): Promise<Account> {
    const account = await this.cli.use(t);
    this.accounts = null; // active flags changed
    return account;
  }

  dispose() {
    this.disposed = true;
    this.queue = [];
    for (const [, ws] of this.waiters) for (const w of ws) w.reject(new Error("aisw plugin stopped"));
    this.waiters.clear();
  }

  private enqueue(t: Target): boolean {
    const key = targetKey(t);
    if (this.refreshing === key || this.queue.some((q) => targetKey(q) === key)) return false;
    this.queue.push(t);
    void this.pump();
    return true;
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.disposed) {
        const t = this.queue.shift()!;
        const key = targetKey(t);
        this.refreshing = key;
        let entry: CachedUsage;
        try {
          entry = { result: await this.cli.usage(t), fetchedAt: new Date().toISOString() };
        } catch (e) {
          const result: UsageResult = { provider: t.provider, name: t.name, active: false, error: (e as Error).message };
          entry = { result, fetchedAt: new Date().toISOString() };
        }
        if (this.disposed) break;
        this.usage.set(key, entry);
        if (entry.result.plan && this.accounts) {
          const prev = this.accounts.value.find((a) => targetKey(a) === key);
          if (prev && prev.plan !== entry.result.plan) this.accounts = null;
        }
        this.persist();
        for (const w of this.waiters.get(key) ?? []) w.resolve(entry);
        this.waiters.delete(key);
      }
    } finally {
      this.refreshing = null;
      this.pumping = false;
    }
  }
}
