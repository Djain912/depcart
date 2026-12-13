// Watched packages: checks them for new versions every few hours, shows a badge on the DepCart icon
// when one is out, and lists them in DepCart's "Watched packages" view with what's new.
import * as vscode from 'vscode';
import { registryFor } from '../registries';
import { keyOf, WATCHED_KEY, WatchList, type FetchVersions, type Watched } from './watchList';

export { keyOf, WatchList, type Watched } from './watchList';

export const WATCH_VIEW_ID = 'depcart.watched';
const DEFAULT_INTERVAL_HOURS = 6;
const HOUR_MS = 60 * 60 * 1000;
/** How often to look whether a check is due, and for changes made in other windows. */
const TICK_MS = 10 * 60 * 1000;
/** When every package failed (offline, say), try again this soon instead of waiting a full interval. */
const RETRY_MS = 30 * 60 * 1000;
const CHECK_TIMEOUT_MS = 2 * 60 * 1000;

type OpenPackage = (registry: string, name: string, version: string) => Promise<void>;

function intervalMs(): number {
  const hours = vscode.workspace.getConfiguration('depcart').get<number>('watch.checkIntervalHours', DEFAULT_INTERVAL_HOURS);
  return Math.min(168, Math.max(1, Number.isFinite(hours) ? hours : DEFAULT_INTERVAL_HOURS)) * HOUR_MS;
}

function clock(time: number): string {
  const date = new Date(time);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Tree item arguments arrive from VS Code menus: keep only the two fields, and only when they're strings. */
function target(arg: unknown): { registry: string; name: string } | undefined {
  const a = arg as Partial<Watched> | undefined;
  return typeof a?.registry === 'string' && typeof a.name === 'string' ? { registry: a.registry, name: a.name } : undefined;
}

export class WatchService implements vscode.TreeDataProvider<Watched>, vscode.Disposable {
  readonly list: WatchList;
  private readonly treeChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.treeChanged.event;
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires when the watched packages or what's known about them change (the sidebar's bells follow it). */
  readonly onDidChange = this.changed.event;
  private readonly view: vscode.TreeView<Watched>;
  private readonly disposables: vscode.Disposable[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private snapshot = '';

  constructor(
    globalState: vscode.Memento & { setKeysForSync?(keys: readonly string[]): void },
    private readonly openPackage: OpenPackage,
    fetchVersions?: FetchVersions,
  ) {
    // Settings Sync carries the list to your other machines; when each one last checked stays local.
    globalState.setKeysForSync?.([WATCHED_KEY]);
    this.list = new WatchList(globalState, fetchVersions);
    this.view = vscode.window.createTreeView(WATCH_VIEW_ID, { treeDataProvider: this });
    this.disposables.push(
      this.view,
      this.treeChanged,
      this.changed,
      vscode.commands.registerCommand('depcart.watch.check', () => this.check(true)),
      vscode.commands.registerCommand('depcart.watch.open', (arg) => this.open(arg)),
      vscode.commands.registerCommand('depcart.watch.markSeen', async (arg) => {
        const t = target(arg);
        if (t) {
          await this.list.markSeen(t.registry, t.name);
          this.refresh();
        }
      }),
      vscode.commands.registerCommand('depcart.watch.markAllSeen', async () => {
        await this.list.markAllSeen();
        this.refresh();
      }),
      vscode.commands.registerCommand('depcart.watch.remove', async (arg) => {
        const t = target(arg);
        if (t) {
          await this.unwatch(t.registry, t.name);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('depcart.watch.checkIntervalHours')) {
          void this.tick();
        }
      }),
    );
    this.refresh();
  }

  /** Checks now if a check is due, then keeps looking every few minutes. */
  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  /** What the DepCart icon's badge shows (for tests). */
  get badge(): vscode.ViewBadge | undefined {
    return this.view.badge;
  }

  get message(): string | undefined {
    return this.view.message;
  }

  async watch(registry: string, name: string, known?: string): Promise<void> {
    try {
      await this.list.watch(registry, name, known, AbortSignal.timeout(CHECK_TIMEOUT_MS));
    } finally {
      this.refresh();
    }
  }

  async unwatch(registry: string, name: string): Promise<void> {
    await this.list.unwatch(registry, name);
    this.refresh();
  }

  /** Checks every watched package now (manual), or when the interval has passed (background). */
  check(manual: boolean): Promise<void> {
    if (this.running) {
      return this.running;
    }
    const run = async () => {
      if (!this.list.all().length) {
        return;
      }
      const started = Date.now();
      // Claimed before checking, so other VS Code windows don't check the same packages at the same time.
      await this.list.setLastCheck(started);
      const task = () => this.list.check(AbortSignal.timeout(CHECK_TIMEOUT_MS));
      const result = manual
        ? await vscode.window.withProgress({ location: { viewId: WATCH_VIEW_ID } }, task)
        : await task();
      if (result.checked === 0 && result.failed > 0) {
        await this.list.setLastCheck(started - intervalMs() + RETRY_MS);
      }
      this.refresh();
    };
    this.running = run()
      .catch((e) => console.error('DepCart: checking watched packages failed', e))
      .finally(() => (this.running = undefined));
    return this.running;
  }

  /** Opens the package in the DepCart sidebar at its new version, with its release notes, and marks the update seen. */
  private async open(arg: unknown): Promise<void> {
    const t = target(arg);
    const w = t && this.list.all().find((x) => x.registry === t.registry && x.name === t.name);
    if (!w) {
      return;
    }
    await this.openPackage(w.registry, w.name, w.latest ?? w.seen);
    if (w.latest) {
      await this.list.markSeen(w.registry, w.name);
      this.refresh();
    }
  }

  private async tick(): Promise<void> {
    this.refresh(true);
    if (this.list.all().length && Date.now() - this.list.lastCheck() >= intervalMs()) {
      await this.check(false);
    }
  }

  /** Updates the view, its badge and message, and the context keys its menus use. */
  refresh(onlyIfChanged = false): void {
    const all = this.list.all();
    const snapshot = JSON.stringify([all, this.list.lastCheck()]);
    if (onlyIfChanged && snapshot === this.snapshot) {
      return;
    }
    this.snapshot = snapshot;
    const updates = this.list.updates();
    const n = updates.length;
    this.view.badge = n
      ? { value: n, tooltip: `${n} watched package${n === 1 ? ' has a new version' : 's have new versions'}` }
      : undefined;
    // Watching a package looks it up too, so that counts as a check of it.
    const last = Math.max(this.list.lastCheck(), ...all.map((w) => w.checked ?? 0));
    if (n) {
      const majors = updates.filter((u) => u.major).length;
      this.view.message =
        n === 1
          ? `${updates[0].name} ${updates[0].latest} is out${majors ? ', a new major version' : ''}. Click it to see what changed.`
          : `${n} packages have new versions${majors ? `, ${majors} of them a new major` : ''}. Click one to see what changed.`;
    } else if (all.length) {
      const failing = all.filter((w) => w.error).length;
      this.view.message =
        failing === all.length
          ? "Couldn't reach the registries to check for new versions. DepCart will try again soon."
          : `No new versions${failing ? ` (${failing} couldn't be checked: hover for why)` : ''}. Last checked at ${clock(last)}.`;
    } else {
      this.view.message = undefined;
    }
    void vscode.commands.executeCommand('setContext', 'depcart.watching', all.length > 0);
    void vscode.commands.executeCommand('setContext', 'depcart.watchUpdates', n > 0);
    this.treeChanged.fire();
    this.changed.fire();
  }

  getChildren(element?: Watched): Watched[] {
    if (element) {
      return [];
    }
    const updates = this.list.updates();
    const rest = this.list
      .all()
      .filter((w) => !w.latest)
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...updates, ...rest];
  }

  getTreeItem(w: Watched): vscode.TreeItem {
    const item = new vscode.TreeItem(w.name);
    item.id = keyOf(w);
    const registry = registryFor(w.registry)?.label ?? w.registry;
    const tooltip = new vscode.MarkdownString();
    if (w.latest) {
      const major = this.list.updates().find((u) => keyOf(u) === keyOf(w))?.major ?? false;
      item.description = `${w.seen} → ${w.latest}${major ? ' · new major' : ''} · ${registry}`;
      item.iconPath = new vscode.ThemeIcon(
        major ? 'warning' : 'arrow-circle-up',
        new vscode.ThemeColor(major ? 'list.warningForeground' : 'charts.blue'),
      );
      item.contextValue = 'depcart.update';
      tooltip.appendMarkdown('**').appendText(`${w.name} ${w.latest}`).appendMarkdown('**').appendText(` is out on ${registry}`);
      tooltip.appendText(major ? ', a new major version: check what breaks before you update.' : '.');
      tooltip.appendMarkdown('\n\n').appendText(`You last saw ${w.seen}. Click to see what changed.`);
    } else {
      item.description = `${w.seen} · ${registry}`;
      item.iconPath = new vscode.ThemeIcon('bell');
      item.contextValue = 'depcart.watched';
      tooltip.appendMarkdown('**').appendText(w.name).appendMarkdown('**').appendText(` on ${registry}: no version newer than ${w.seen} yet.`);
    }
    if (w.error) {
      tooltip.appendMarkdown('\n\n').appendText(`The last check failed: ${w.error}`);
    } else if (w.checked) {
      tooltip.appendMarkdown('\n\n').appendText(`Checked at ${clock(w.checked)}.`);
    }
    item.tooltip = tooltip;
    item.command = { command: 'depcart.watch.open', title: 'Show What Changed', arguments: [{ registry: w.registry, name: w.name }] };
    return item;
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
