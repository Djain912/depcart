// The packages the developer chose to watch, and what the last check found. No VS Code API here, so
// it's unit tested directly; the extension keeps it in globalState (shared by every window).
import { compareLoose, lineOf, versionShape } from '../changelog/versions';
import { registryFor } from '../registries';
import type { VersionList } from '../registries/types';
import { isValidName, isValidVersion } from '../validation';

export const WATCHED_KEY = 'depcart.watched';
export const LAST_CHECK_KEY = 'depcart.watchLastCheck';
export const MAX_WATCHED = 100;
const CONCURRENCY = 4;
const FETCH_TIMEOUT_MS = 15_000;

/** The part of vscode.Memento this needs. */
export interface Store {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

export interface Watched {
  registry: string;
  name: string;
  /** The newest version you've seen: the latest when you started watching, moved up when you open or dismiss an update. */
  seen: string;
  /** Set when the last check found a newer version than `seen`. */
  latest?: string;
  /** When the last check of this package succeeded (ms since epoch). */
  checked?: number;
  /** Why the last check of this package failed, if it did. */
  error?: string;
}

export interface Update extends Watched {
  latest: string;
  /** The new version starts a new major version (or 0.x minor), where breaking changes are expected. */
  major: boolean;
}

export type FetchVersions = (registry: string, name: string, signal: AbortSignal) => Promise<VersionList>;

export const keyOf = (p: { registry: string; name: string }): string => `${p.registry}:${p.name}`;

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** True when `latest` is a release after `seen`. Versions that can't be compared count as new when they differ. */
export function isNewer(latest: string, seen: string): boolean {
  if (latest === seen) {
    return false;
  }
  return versionShape(latest) && versionShape(seen) ? compareLoose(latest, seen) > 0 : true;
}

/** Going from `seen` to `latest` crosses a major version (4.x → 5.0.0, or 0.4.x → 0.5.0). */
export function isMajorUpdate(seen: string, latest: string): boolean {
  const from = lineOf(seen);
  const to = lineOf(latest);
  return !!from && !!to && from !== to;
}

const defaultFetch: FetchVersions = (registry, name, signal) => {
  const r = registryFor(registry);
  if (!r) {
    return Promise.reject(new Error(`unknown registry ${registry}`));
  }
  return r.versions(name, signal);
};

/**
 * What's stored: the list and a revision number that goes up with every save. VS Code can briefly hand
 * back an older copy of an extension's state after a newer one was saved (its cross-window sync echoes
 * earlier writes late), so a copy older than the last one this window saved is ignored. Another window's
 * save has a higher revision, so it still shows up here.
 */
export interface Stored {
  rev: number;
  list: Watched[];
}

function parseStored(value: unknown): Stored {
  if (Array.isArray(value)) {
    return { rev: 0, list: sanitize(value) };
  }
  const v = value as Partial<Stored> | null | undefined;
  return { rev: typeof v?.rev === 'number' && Number.isFinite(v.rev) ? v.rev : 0, list: sanitize(v?.list) };
}

/** Keeps only well-formed entries: the stored list may come from an older DepCart or another machine. */
function sanitize(value: unknown): Watched[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: Watched[] = [];
  for (const raw of value) {
    const w = raw as Partial<Watched> | null;
    const registry = registryFor(String(w?.registry));
    if (!w || !registry || !isValidName(registry, w.name) || typeof w.seen !== 'string' || !w.seen) {
      continue;
    }
    const key = keyOf({ registry: registry.id, name: w.name as string });
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push({
      registry: registry.id,
      name: w.name as string,
      seen: w.seen,
      latest: typeof w.latest === 'string' && isNewer(w.latest, w.seen) ? w.latest : undefined,
      checked: typeof w.checked === 'number' ? w.checked : undefined,
      error: typeof w.error === 'string' ? w.error : undefined,
    });
  }
  return out;
}

export class WatchList {
  /** The last list this window saved (or read), with its revision. */
  private local?: Stored;

  constructor(
    readonly store: Store,
    private readonly fetchVersions: FetchVersions = defaultFetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** Read from the store every time, so a change made in another VS Code window shows up here too. */
  all(): Watched[] {
    return this.read().list.map((w) => ({ ...w }));
  }

  private read(): Stored {
    const stored = parseStored(this.store.get<unknown>(WATCHED_KEY, []));
    if (this.local && this.local.rev > stored.rev) {
      return this.local; // an older copy echoed back: keep what was saved last
    }
    this.local = stored;
    return stored;
  }

  has(registry: string, name: string): boolean {
    return this.all().some((w) => w.registry === registry && w.name === name);
  }

  keys(): string[] {
    return this.all().map(keyOf);
  }

  /** Watched packages with a version newer than the one you've seen, major updates first. */
  updates(): Update[] {
    return this.all()
      .filter((w): w is Watched & { latest: string } => !!w.latest)
      .map((w) => ({ ...w, major: isMajorUpdate(w.seen, w.latest) }))
      .sort((a, b) => Number(b.major) - Number(a.major) || a.name.localeCompare(b.name));
  }

  lastCheck(): number {
    const value = this.store.get<unknown>(LAST_CHECK_KEY, 0);
    return typeof value === 'number' ? value : 0;
  }

  async setLastCheck(time: number): Promise<void> {
    await this.store.update(LAST_CHECK_KEY, time);
  }

  /**
   * Starts watching a package from its latest version now, so only releases after today count as new.
   * `known` (the latest version the sidebar already has) is used when the registry can't be reached.
   */
  async watch(registry: string, name: string, known: string | undefined, signal: AbortSignal): Promise<Watched> {
    const r = registryFor(registry);
    if (!r || !isValidName(r, name)) {
      throw new Error('invalid package name');
    }
    const existing = this.all().find((w) => w.registry === registry && w.name === name);
    if (existing) {
      return existing;
    }
    if (this.all().length >= MAX_WATCHED) {
      throw new Error(`You can watch up to ${MAX_WATCHED} packages. Stop watching one to add ${name}.`);
    }
    let seen: string;
    try {
      seen = (await this.fetchVersions(r.id, name, AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]))).latest;
    } catch (e) {
      if (!known || !isValidVersion(r, known)) {
        throw new Error(`couldn't read the versions of ${name}: ${errorMessage(e)}`);
      }
      seen = known;
    }
    if (!seen) {
      throw new Error(`${name} has no published versions`);
    }
    const entry: Watched = { registry: r.id, name, seen, checked: this.now() };
    await this.save([...this.all(), entry]);
    return entry;
  }

  async unwatch(registry: string, name: string): Promise<void> {
    await this.save(this.all().filter((w) => !(w.registry === registry && w.name === name)));
  }

  /** The update was looked at: its version becomes the one you've seen. */
  async markSeen(registry: string, name: string): Promise<void> {
    await this.save(
      this.all().map((w) => (w.registry === registry && w.name === name && w.latest ? { ...w, seen: w.latest, latest: undefined } : w)),
    );
  }

  async markAllSeen(): Promise<void> {
    await this.save(this.all().map((w) => (w.latest ? { ...w, seen: w.latest, latest: undefined } : w)));
  }

  /**
   * Asks each registry for the latest version of every watched package, a few at a time. A package
   * that fails keeps what the previous check found. The answers are merged into the list as it is
   * when they arrive, so packages watched or removed meanwhile are left as they are.
   */
  async check(signal: AbortSignal): Promise<{ checked: number; failed: number; updates: number }> {
    const targets = this.all();
    const found = new Map<string, { latest?: string; error?: string }>();
    let next = 0;
    const worker = async () => {
      while (next < targets.length && !signal.aborted) {
        const w = targets[next++];
        try {
          const list = await this.fetchVersions(w.registry, w.name, AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]));
          found.set(keyOf(w), { latest: list.latest });
        } catch (e) {
          found.set(keyOf(w), { error: errorMessage(e) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
    const time = this.now();
    const merged = this.all().map((w) => {
      const result = found.get(keyOf(w));
      if (!result) {
        return w;
      }
      if (result.error !== undefined) {
        return { ...w, error: result.error };
      }
      const latest = result.latest && isNewer(result.latest, w.seen) ? result.latest : undefined;
      return { ...w, latest, checked: time, error: undefined };
    });
    await this.save(merged);
    const failed = [...found.values()].filter((r) => r.error !== undefined).length;
    return { checked: found.size - failed, failed, updates: merged.filter((w) => w.latest).length };
  }

  private async save(list: Watched[]): Promise<void> {
    // Drop undefined fields so the stored JSON stays small and stable.
    const value: Stored = { rev: this.read().rev + 1, list: JSON.parse(JSON.stringify(list)) };
    this.local = { rev: value.rev, list: sanitize(value.list) };
    await this.store.update(WATCHED_KEY, value);
  }
}
