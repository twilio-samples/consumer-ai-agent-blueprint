/**
 * Generic key/value store with per-entry TTL.
 *
 * The `KeyValueStore<T>` interface is the extension point for the cache layer:
 * anything in `src/cache` that needs to remember state between webhooks is
 * built on it. The bundled `InMemoryTtlStore` is fine for a single process; for
 * multiple instances (where the caller webhook, the AI-leg webhook and the
 * ConversationRelay WebSocket may land on different hosts) implement the same
 * interface over Redis / DynamoDB / etc. and inject it instead.
 *
 * All methods are async so a networked implementation is a drop-in swap.
 */
import { createChildLogger } from '../logger/index.js';

export interface KeyValueStore<T> {
  set(key: string, value: T): Promise<void>;
  get(key: string): Promise<T | undefined>;
  /** Apply `fn` to the current value (or `undefined`) and store the result. */
  update(key: string, fn: (current: T | undefined) => T): Promise<T>;
  delete(key: string): Promise<boolean>;
}

export interface InMemoryTtlStoreOptions {
  /** Name used in log lines, e.g. `call-context`. */
  name: string;
  /** Time-to-live per entry in ms. Refreshed on every write. */
  ttlMs: number;
  /** How often expired entries are swept, in ms. Default: 5 minutes. */
  sweepIntervalMs?: number;
}

interface Entry<T> {
  value: T;
  expiresAt: number;
}

export class InMemoryTtlStore<T> implements KeyValueStore<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly ttlMs: number;
  private readonly sweepTimer: NodeJS.Timeout;
  private readonly log;

  constructor(options: InMemoryTtlStoreOptions) {
    this.ttlMs = options.ttlMs;
    this.log = createChildLogger('cache', { store: options.name });
    this.sweepTimer = setInterval(() => this.sweep(), options.sweepIntervalMs ?? 5 * 60 * 1000);
    // Don't keep the process alive just for the sweeper.
    this.sweepTimer.unref();
  }

  async set(key: string, value: T): Promise<void> {
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    this.log.debug({ key, size: this.entries.size }, 'Cache set');
  }

  async get(key: string): Promise<T | undefined> {
    const entry = this.entries.get(key);
    if (!entry) {
      this.log.debug({ key }, 'Cache miss');
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      this.log.debug({ key }, 'Cache entry expired');
      return undefined;
    }
    this.log.debug({ key }, 'Cache hit');
    return entry.value;
  }

  async update(key: string, fn: (current: T | undefined) => T): Promise<T> {
    const next = fn(await this.get(key));
    await this.set(key, next);
    return next;
  }

  async delete(key: string): Promise<boolean> {
    const deleted = this.entries.delete(key);
    this.log.debug({ key, deleted, size: this.entries.size }, 'Cache delete');
    return deleted;
  }

  /** Stop the background sweeper (graceful shutdown / tests). */
  close(): void {
    clearInterval(this.sweepTimer);
  }

  private sweep(): void {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        removed++;
      }
    }
    if (removed > 0) {
      this.log.info({ removed, remaining: this.entries.size }, 'Swept expired cache entries');
    }
  }
}
