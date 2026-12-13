import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { aiAvailable, suggestPackages } from './ai';
import { ChangelogLookup } from './changelog';
import { safeHref } from './changelog/markdown';
import { lineOf } from './changelog/versions';
import { buildCommands, type CommandBlock, type Selection } from './commandBuilder';
import { detectEcosystems, detectTool, listProjectFiles } from './detect';
import { HealthLookup } from './health';
import { registries, registryFor } from './registries';
import type { PackageHealth, Registry } from './registries/types';
import { searchRegistry, verifySuggestions } from './search';
import { checkPrograms, pathFinder, type ToolSource } from './toolCheck';
import { isValidName, isValidVersion } from './validation';
import type { WatchService } from './watch';

const DEVELOPER_URL = 'https://linkedin.com/in/darshanjain912';
export const FEEDBACK_URL = 'https://github.com/Djain912/depcart/issues/new/choose';
const TIMEOUT_MS = 15_000;
/** Release notes can take several requests (package, repository, release pages, changelog file). */
const CHANGELOG_TIMEOUT_MS = 30_000;
const AI_TIMEOUT_MS = 45_000;
const AI_MIN_QUERY = 3;
const TOOL_CHOICES_KEY = 'depcart.toolChoices';
/** The webview asks for the rows it shows: three per language, or up to 20 plus AI picks for one. */
const MAX_HEALTH_ITEMS = 60;

type FromWebview =
  | { type: 'ready' }
  | { type: 'search'; query: string; registries: string[]; requestId: number }
  | { type: 'askAi'; query: string; registries: string[]; requestId: number }
  | { type: 'versions'; registry: string; name: string }
  | { type: 'health'; items: { registry: string; name: string }[] }
  | { type: 'changelog'; registry: string; name: string; version: string }
  | { type: 'watch'; registry: string; name: string; version?: string }
  | { type: 'unwatch'; registry: string; name: string }
  | { type: 'openUrl'; url: string }
  | { type: 'selection'; items: Selection[] }
  | { type: 'setTool'; registry: string; tool: string }
  | { type: 'copy'; registry: string }
  | { type: 'run'; registry: string }
  | { type: 'open'; registry: string; name: string }
  | { type: 'openInstallGuide'; registry: string; tool: string }
  | { type: 'openDeveloper' }
  | { type: 'openFeedback' };

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function targetFolder(): vscode.WorkspaceFolder | undefined {
  const active = vscode.window.activeTextEditor?.document.uri;
  return (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
}

export class PickerViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'depcart.picker';

  private view?: vscode.WebviewView;
  private selections: Selection[] = [];
  private blocks: CommandBlock[] = [];
  private toolSources: Record<string, ToolSource> = {};
  private folder?: vscode.WorkspaceFolder;
  private searchAbort?: AbortController;
  private refreshSeq = 0;
  private readonly health = new HealthLookup();
  private readonly changelog = new ChangelogLookup();
  /** The webview's script has loaded and said hello; messages posted before that are lost. */
  private ready = false;
  /** A package to show once the webview is ready (opened from the Watched packages view). */
  private pendingShow?: { registry: string; name: string; version: string };

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly workspaceState: vscode.Memento,
    private readonly watch?: WatchService,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    // A hidden view's page is unloaded; it says hello again when it's shown.
    view.onDidChangeVisibility?.(() => {
      if (!view.visible) {
        this.ready = false;
      }
    });
    view.onDidDispose?.(() => {
      if (this.view === view) {
        this.view = undefined;
        this.ready = false;
      }
    });
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg: FromWebview) =>
      this.onMessage(msg).catch((e) => console.error('DepCart: failed to handle a view message', e)),
    );
  }

  /**
   * VS Code asks "Do you want Code to open the external website?" before opening. Cancelling that
   * resolves false, and windows under automated test refuse the dialog and reject: neither is an error.
   */
  private async openLink(url: string): Promise<void> {
    await vscode.env.openExternal(vscode.Uri.parse(url)).then(
      () => undefined,
      () => undefined,
    );
  }

  private async onMessage(msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case 'ready':
        return this.init();
      case 'search':
        return this.search(msg.query, Array.isArray(msg.registries) ? msg.registries : [], msg.requestId);
      case 'askAi':
        return this.askAi(
          msg.query,
          registries.filter((r) => Array.isArray(msg.registries) && msg.registries.includes(r.id)),
          msg.requestId,
          this.searchAbort?.signal ?? new AbortController().signal,
          true,
        );
      case 'versions':
        return this.versions(msg.registry, msg.name);
      case 'health':
        return this.lookupHealth(Array.isArray(msg.items) ? msg.items : []);
      case 'changelog':
        return this.releaseNotes(msg.registry, msg.name, msg.version);
      case 'watch':
        return this.startWatching(msg.registry, msg.name, typeof msg.version === 'string' ? msg.version : undefined);
      case 'unwatch':
        if (typeof msg.registry === 'string' && typeof msg.name === 'string') {
          await this.watch?.unwatch(msg.registry, msg.name);
        }
        return this.postWatching();
      case 'openUrl': {
        // Links in release notes: only absolute http(s) URLs, and VS Code asks before opening them.
        const url = typeof msg.url === 'string' ? safeHref(msg.url) : undefined;
        if (url) {
          await this.openLink(url);
        }
        return;
      }
      case 'selection':
        this.selections = Array.isArray(msg.items) ? msg.items : [];
        return this.refreshCommands();
      case 'setTool':
        return this.setTool(msg.registry, msg.tool);
      case 'copy': {
        const block = this.blocks.find((b) => b.registry === msg.registry);
        if (block) {
          await vscode.env.clipboard.writeText(block.command);
          vscode.window.setStatusBarMessage(`DepCart: ${block.kind === 'snippet' ? 'snippet' : 'install command'} copied`, 2500);
        }
        return;
      }
      case 'run':
        return this.run(msg.registry);
      case 'open': {
        // The URL is always built here from a validated name, never taken from the webview.
        const registry = registryFor(msg.registry);
        if (registry && isValidName(registry, msg.name)) {
          await this.openLink(registry.pageUrl(msg.name));
        }
        return;
      }
      case 'openInstallGuide':
        return this.openInstallGuide(msg.registry, msg.tool);
      case 'openDeveloper':
        return this.openLink(DEVELOPER_URL);
      case 'openFeedback':
        return this.openLink(FEEDBACK_URL);
    }
  }

  private async init(): Promise<void> {
    const folder = targetFolder();
    const dir = folder?.uri.fsPath;
    const detected = dir ? await detectEcosystems(dir, await listProjectFiles(dir), registries) : [];
    this.post({
      type: 'init',
      registries: registries.map((r) => ({
        id: r.id,
        label: r.label,
        title: r.title,
        site: new URL(r.pageUrl(r.example.split(',')[0].trim())).hostname.replace(/^www\./, ''),
        tools: r.tools.map((t) => ({ id: t.id, label: t.label })),
      })),
      detected,
      ai: await this.aiReady(),
      watch: !!this.watch,
    });
    this.ready = true;
    this.postWatching();
    this.flushShow();
  }

  /** Which packages have their bell on. */
  postWatching(): void {
    if (this.watch) {
      this.post({ type: 'watching', keys: this.watch.list.keys() });
    }
  }

  private async startWatching(registryId: string, name: string, known: string | undefined): Promise<void> {
    if (!this.watch) {
      return;
    }
    try {
      await this.watch.watch(registryId, name, known);
    } catch (e) {
      void vscode.window.showWarningMessage(`DepCart couldn't watch ${name}: ${errorMessage(e)}`);
    }
    this.postWatching();
  }

  /**
   * Opens the sidebar on a package at the given version, with its release notes open. If the page
   * isn't loaded yet, it's shown as soon as the page says it's ready.
   */
  async showPackage(registry: string, name: string, version: string): Promise<void> {
    this.pendingShow = { registry, name, version };
    this.flushShow();
    await vscode.commands.executeCommand(`${PickerViewProvider.viewId}.focus`);
    this.flushShow();
  }

  private flushShow(): void {
    if (this.pendingShow && this.ready && this.view?.visible !== false) {
      this.post({ type: 'showPackage', ...this.pendingShow });
      this.pendingShow = undefined;
    }
  }

  private async aiReady(): Promise<boolean> {
    if (!vscode.workspace.getConfiguration('depcart').get<boolean>('aiFallback', true)) {
      return false;
    }
    return aiAvailable().catch(() => false);
  }

  async refreshAiAvailability(): Promise<void> {
    this.post({ type: 'aiAvailability', available: await this.aiReady() });
  }

  /**
   * Each registry's results are posted as soon as they arrive, so one slow registry doesn't hold up
   * the rest. Registries that find nothing then get one batched AI request, when a model is available.
   */
  private async search(query: string, ids: string[], requestId: number): Promise<void> {
    this.searchAbort?.abort();
    const controller = new AbortController();
    this.searchAbort = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const targets = registries.filter((r) => ids.includes(r.id));
    const limit = targets.length === 1 ? 20 : 10;
    const empty = await Promise.all(
      targets.map(async (registry) => {
        try {
          const results = await searchRegistry(registry, query, limit, signal);
          if (!controller.signal.aborted) {
            this.post({ type: 'searchResults', requestId, registry: registry.id, results });
          }
          return results.length ? [] : [registry];
        } catch (e) {
          if (!controller.signal.aborted) {
            this.post({ type: 'searchResults', requestId, registry: registry.id, results: [], error: errorMessage(e) });
          }
          return [registry];
        }
      }),
    );
    const nothingFound = empty.flat();
    if (!controller.signal.aborted && nothingFound.length && query.trim().length >= AI_MIN_QUERY && (await this.aiReady())) {
      await this.askAi(query, nothingFound, requestId, controller.signal, false);
    }
  }

  /** Asks the editor's AI model for package names, then keeps only names that exist on the registry. */
  private async askAi(query: string, targets: Registry[], requestId: number, searchSignal: AbortSignal, requested: boolean): Promise<void> {
    if (!targets.length || !query.trim()) {
      return;
    }
    const signal = AbortSignal.any([searchSignal, AbortSignal.timeout(AI_TIMEOUT_MS)]);
    this.post({ type: 'aiStarted', requestId, registries: targets.map((r) => r.id) });
    try {
      const suggestions = await suggestPackages(targets, query.trim(), signal);
      const results = await verifySuggestions(targets, suggestions, signal);
      if (!searchSignal.aborted) {
        this.post({ type: 'aiResults', requestId, results, requested });
      }
    } catch (e) {
      if (!searchSignal.aborted) {
        this.post({ type: 'aiResults', requestId, results: [], requested, error: errorMessage(e) });
      }
    }
  }

  /**
   * Downloads, last release and last commit for the results on screen. Every name gets an answer, so
   * no row waits forever: null when there's nothing to show, `failed` when the webview should try
   * again on its next search.
   */
  private async lookupHealth(items: { registry: string; name: string }[]): Promise<void> {
    const byRegistry = new Map<Registry, { names: string[]; skipped: string[] }>();
    items.forEach((item, i) => {
      const registry = registryFor(String(item?.registry));
      if (!registry || typeof item.name !== 'string') {
        return;
      }
      const entry = byRegistry.get(registry) ?? { names: [], skipped: [] };
      (i < MAX_HEALTH_ITEMS && isValidName(registry, item.name) ? entry.names : entry.skipped).push(item.name);
      byRegistry.set(registry, entry);
    });
    await Promise.all(
      [...byRegistry].map(async ([registry, { names, skipped }]) => {
        const health: Record<string, PackageHealth | null> = Object.create(null); // see HealthLookup.get
        for (const name of skipped) {
          health[name] = null;
        }
        let failed: string[] = [];
        if (names.length) {
          try {
            Object.assign(health, await this.health.get(registry, names, AbortSignal.timeout(TIMEOUT_MS)));
          } catch {
            failed = names;
          }
        }
        this.post({ type: 'health', registry: registry.id, health, failed });
      }),
    );
  }

  /** Opens the sidebar with the cursor in the search box. */
  async focusSearch(): Promise<void> {
    await vscode.commands.executeCommand(`${PickerViewProvider.viewId}.focus`);
    this.post({ type: 'focusSearch' });
  }

  private async versions(registryId: string, name: string): Promise<void> {
    const registry = registryFor(registryId);
    if (!registry || !isValidName(registry, name)) {
      this.post({ type: 'versions', registry: registryId, name, error: 'Invalid package name' });
      return;
    }
    try {
      const list = await registry.versions(name, AbortSignal.timeout(TIMEOUT_MS));
      this.post(
        list.versions.length
          ? { type: 'versions', registry: registryId, name, ...list, lines: list.versions.map((v) => lineOf(v) ?? '') }
          : { type: 'versions', registry: registryId, name, error: 'no installable versions published' },
      );
    } catch (e) {
      this.post({ type: 'versions', registry: registryId, name, error: errorMessage(e) });
    }
  }

  /** Release notes for the version picked and the major version it belongs to. */
  private async releaseNotes(registryId: string, name: string, version: string): Promise<void> {
    const registry = registryFor(registryId);
    if (!registry || !isValidName(registry, name) || !isValidVersion(registry, version)) {
      this.post({ type: 'changelog', registry: registryId, name, version, error: 'invalid package name or version' });
      return;
    }
    try {
      const notes = await this.changelog.get(registry, name, version, AbortSignal.timeout(CHANGELOG_TIMEOUT_MS));
      this.post({ type: 'changelog', registry: registryId, name, version, ...notes });
    } catch (e) {
      this.post({ type: 'changelog', registry: registryId, name, version, error: errorMessage(e) });
    }
  }

  private async setTool(registryId: string, toolId: string): Promise<void> {
    if (!registryFor(registryId)?.tools.some((t) => t.id === toolId)) {
      return;
    }
    const saved = this.workspaceState.get<Record<string, string>>(TOOL_CHOICES_KEY, {});
    await this.workspaceState.update(TOOL_CHOICES_KEY, { ...saved, [registryId]: toolId });
    await this.refreshCommands();
  }

  /** A tool the user picked for this workspace wins; otherwise the project's files decide. */
  async refreshCommands(): Promise<void> {
    const seq = ++this.refreshSeq;
    const folder = targetFolder();
    const dir = folder?.uri.fsPath;
    const files = dir ? await listProjectFiles(dir) : [];
    const saved = this.workspaceState.get<Record<string, string>>(TOOL_CHOICES_KEY, {});
    const used = new Set(this.selections.map((s) => s.registry));
    const toolIds: Record<string, string | undefined> = {};
    const sources: Record<string, ToolSource> = {};
    const notes: Record<string, string> = {};
    for (const registry of registries.filter((r) => used.has(r.id))) {
      const detected = dir ? await detectTool(dir, files, registry) : undefined;
      const chosen = registry.tools.find((t) => t.id === saved[registry.id]);
      toolIds[registry.id] = chosen?.id ?? detected?.tool.id;
      sources[registry.id] = chosen ? 'chosen' : detected ? 'detected' : 'default';
      if (chosen && chosen !== detected?.tool) {
        notes[registry.id] = detected ? `your choice · project uses ${detected.tool.label} (${detected.file})` : 'your choice';
      } else if (detected) {
        notes[registry.id] = `detected from ${detected.file}`;
      }
    }
    const built = buildCommands(this.selections, toolIds);
    const blocks = await checkPrograms(built.blocks, sources, pathFinder());
    if (seq !== this.refreshSeq) {
      return;
    }
    const { rejected } = built;
    this.blocks = blocks;
    this.toolSources = sources;
    this.folder = folder;
    this.post({
      type: 'commands',
      blocks: blocks.map((b) => ({ ...b, note: notes[b.registry] })),
      rejected,
      folder: folder?.name,
      trusted: vscode.workspace.isTrusted,
    });
  }

  /**
   * Checks the program again right before running (it may have been installed since the block was shown).
   * If it's still missing, the user decides: install it, switch tools, or run the command anyway.
   */
  private async run(registryId: string): Promise<void> {
    const shown = this.blocks.find((b) => b.registry === registryId);
    const folder = this.folder;
    if (!shown || shown.kind !== 'command' || !folder) {
      return;
    }
    // Installing runs project scripts and config (lifecycle scripts, .npmrc, ...), so Restricted Mode only copies.
    if (!vscode.workspace.isTrusted) {
      const manage = 'Manage Workspace Trust';
      const choice = await vscode.window.showWarningMessage(
        `${folder.name} is open in Restricted Mode, so DepCart won't run commands there. Copy the command instead, or trust the folder to run it.`,
        manage,
      );
      if (choice === manage) {
        await vscode.commands.executeCommand('workbench.trust.manage');
      }
      return;
    }
    const [block] = await checkPrograms([shown], this.toolSources, pathFinder(true));
    if (block.missing) {
      const { program, installName, alternative } = block.missing;
      const install = `Install ${installName}`;
      const switchTo = alternative && `Use ${alternative.label}`;
      const choice = await vscode.window.showWarningMessage(
        `${program} isn't installed, or VS Code can't find it on your PATH. Install ${installName} and restart VS Code, ` +
          `${alternative ? `use ${alternative.label} instead, ` : ''}or run the command anyway.`,
        ...[install, switchTo, 'Run anyway'].filter((c): c is string => !!c),
      );
      if (choice === install) {
        return this.openInstallGuide(registryId, block.tool);
      }
      if (alternative && choice === switchTo) {
        await this.setTool(registryId, alternative.id);
        return this.run(registryId);
      }
      if (choice !== 'Run anyway') {
        return;
      }
    } else if (shown.missing) {
      void this.refreshCommands(); // installed since it was shown: drop the warning
    }
    const name = `DepCart: ${folder.name}`;
    const terminal =
      vscode.window.terminals.find((t) => t.name === name && t.exitStatus === undefined) ??
      vscode.window.createTerminal({ name, cwd: folder.uri });
    terminal.show();
    terminal.sendText(block.command);
  }

  /** The URL comes from the tool's definition, never from the webview. */
  private async openInstallGuide(registryId: string, toolId: string): Promise<void> {
    const url = registryFor(registryId)?.tools.find((t) => t.id === toolId)?.needs?.installUrl;
    if (url) {
      await this.openLink(url);
    }
  }

  private post(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('hex');
    const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', file));
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${media('main.css')}" rel="stylesheet">
</head>
<body>
  <input id="query" type="search" placeholder="Search packages" aria-label="Search packages" autofocus>
  <div class="progress" aria-hidden="true"></div>
  <div id="registries" class="toggles" role="group" aria-label="Languages to search"></div>
  <div class="status-row">
    <div id="status" class="status" role="status"></div>
    <button id="ask-ai" class="link" hidden title="Ask the editor's AI model (e.g. GitHub Copilot) for matching packages; only names that exist on the registry are shown">Ask AI</button>
  </div>
  <div id="results" class="results"></div>

  <section class="panel">
    <div class="section-header">
      <h3>Selected <span id="count" class="count"></span></h3>
      <button id="clear" class="link" hidden>Clear all</button>
    </div>
    <ul id="selected" class="selected"></ul>
    <p id="empty-selected" class="hint">Nothing yet. Press + on a search result to add it.</p>
  </section>

  <section class="panel">
    <h3>Install</h3>
    <div id="commands"></div>
  </section>

  <footer class="credit"><button id="feedback" class="credit-link" title="Report a bug or suggest a feature on GitHub">Feedback</button> · Developed by <button id="developer" class="credit-link" title="Open Darshan Jain's LinkedIn profile">Darshan Jain</button></footer>

  <script nonce="${nonce}" src="${media('registryIcons.js')}"></script>
  <script nonce="${nonce}" src="${media('main.js')}"></script>
</body>
</html>`;
  }
}
