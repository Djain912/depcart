// Runs inside a real VS Code extension host (see scripts/test-host.js): real network stack, real
// workspace, terminal, clipboard and language-model APIs. It plays the webview's side of the message
// protocol against the real provider and records every check in a JSON report.
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { DepCartApi } from '../extension';
import { PickerViewProvider } from '../pickerViewProvider';
import { registries, registryFor } from '../registries';
import { isOnPath } from '../toolCheck';
import { isValidVersion } from '../validation';
import { WATCHED_KEY } from '../watch/watchList';

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  ms?: number;
}

type Message = Record<string, any>;

const checks: Check[] = [];

async function check(name: string, body: () => Promise<string | void>): Promise<void> {
  const started = Date.now();
  try {
    const detail = await body();
    checks.push({ name, ok: true, detail: detail || undefined, ms: Date.now() - started });
  } catch (e) {
    checks.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e), ms: Date.now() - started });
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/** A stand-in for the webview: records what the provider posts and lets the test send messages. */
function fakeWebviewView() {
  const received: Message[] = [];
  const waiters: { from: number; match: (m: Message) => boolean; resolve: (m: Message) => void }[] = [];
  let handler: (msg: Message) => unknown = () => undefined;
  const webview = {
    options: {},
    html: '',
    cspSource: 'vscode-webview:',
    asWebviewUri: (uri: vscode.Uri) => uri,
    onDidReceiveMessage: (cb: (msg: Message) => unknown) => {
      handler = cb;
      return { dispose() {} };
    },
    postMessage: async (msg: Message) => {
      received.push(msg);
      for (const w of [...waiters]) {
        if (w.match(msg)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
      return true;
    },
  };
  return {
    view: { webview } as unknown as vscode.WebviewView,
    mark: () => received.length,
    send: (msg: Message) => handler(msg),
    /** The first message at or after `from` that matches, waiting up to `ms`. */
    waitFor(from: number, match: (m: Message) => boolean, ms: number, what: string): Promise<Message> {
      const already = received.slice(from).find(match);
      if (already) {
        return Promise.resolve(already);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${what} within ${ms / 1000}s`)), ms);
        waiters.push({ from, match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
      });
    },
  };
}

function memento(): vscode.Memento {
  const store = new Map<string, unknown>();
  return {
    keys: () => [...store.keys()],
    get: <T>(key: string, fallback?: T) => (store.has(key) ? (store.get(key) as T) : fallback) as T,
    update: async (key: string, value: unknown) => void store.set(key, value),
  } as vscode.Memento;
}

const SEARCHES: [registry: string, query: string, expected: string][] = [
  ['npm', 'zod', 'zod'],
  ['npm', 'react', 'react'],
  ['pypi', 'requests', 'requests'],
  ['pypi', 'fastapi', 'fastapi'],
  ['go', 'gin', 'github.com/gin-gonic/gin'],
  ['go', 'cobra', 'github.com/spf13/cobra'],
  ['crates', 'serde', 'serde'],
  ['crates', 'tokio', 'tokio'],
  ['maven', 'guava', 'com.google.guava:guava'],
  ['maven', 'jackson-databind', 'com.fasterxml.jackson.core:jackson-databind'],
  ['nuget', 'newtonsoft', 'Newtonsoft.Json'],
  ['nuget', 'serilog', 'Serilog'],
  ['rubygems', 'rails', 'rails'],
  ['rubygems', 'devise', 'devise'],
  ['packagist', 'monolog', 'monolog/monolog'],
  ['packagist', 'guzzle', 'guzzlehttp/guzzle'],
  ['pub', 'http', 'http'],
  ['pub', 'provider', 'provider'],
  ['hex', 'phoenix', 'phoenix'],
  ['hex', 'jason', 'jason'],
];

/** One package per registry to watch. */
const WATCH_ONE_PER_REGISTRY: [registry: string, name: string][] = [
  ['npm', 'zod'],
  ['pypi', 'requests'],
  ['go', 'github.com/gin-gonic/gin'],
  ['crates', 'serde'],
  ['maven', 'com.google.guava:guava'],
  ['nuget', 'Newtonsoft.Json'],
  ['rubygems', 'rails'],
  ['packagist', 'monolog/monolog'],
  ['pub', 'http'],
  ['hex', 'jason'],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One package per registry; the major release expected to start its line, where it's stable. */
const RELEASE_NOTES: [registry: string, name: string, version: string, major?: string][] = [
  ['npm', 'next', '15.5.4', '15.0.0'],
  ['npm', '@tanstack/react-query', '5.108.6', '5.0.0'], // monorepo: per-package tags, repository-wide major
  ['npm', 'zod', '4.1.12', '4.0.0-beta'], // no 4.0.0 release: its beta stands in
  ['pypi', 'pydantic', '2.12.5', '2.0'],
  ['go', 'github.com/gin-gonic/gin', 'v1.10.0'],
  ['crates', 'clap', '4.5.48', '4.0.0'], // 4.0.0 is only in CHANGELOG.md
  ['maven', 'com.google.guava:guava', '33.4.0-jre', '33.0.0'],
  ['nuget', 'Newtonsoft.Json', '13.0.3'],
  ['rubygems', 'rails', '8.0.2', '8.0.0'],
  ['packagist', 'monolog/monolog', '3.9.0', '3.0.0'],
  ['pub', 'provider', '6.1.5', '6.0.0'], // changelog in packages/provider/
  ['hex', 'phoenix', '1.7.21'],
];

const EXPECTED_TOOLS: Record<string, string> = {
  npm: 'npm',
  pypi: 'poetry',
  go: 'go',
  crates: 'cargo',
  maven: 'maven',
  nuget: 'dotnet',
  rubygems: 'bundler',
  packagist: 'composer',
  pub: 'flutter',
  hex: 'mix',
};

/**
 * Watched packages, through the running extension's own watch service: the bell in the sidebar, the
 * background check, the badge on the DepCart icon, the Watched packages view and its buttons.
 */
async function watchChecks(ext: vscode.Extension<DepCartApi> | undefined, full: boolean): Promise<void> {
  const api = ext?.exports;
  const watch = api?.watch;
  const host = fakeWebviewView();
  if (ext && watch) {
    new PickerViewProvider(ext.extensionUri, memento(), watch).resolveWebviewView(host.view);
    // Start from nothing: the test profile may remember packages from an earlier run.
    for (const w of watch.list.all()) {
      await watch.unwatch(w.registry, w.name);
    }
  }

  await check('watching: the bell is offered and the sidebar learns what is watched', async () => {
    assert(watch, 'the extension does not expose its watch service');
    const from = host.mark();
    host.send({ type: 'ready' });
    const init = await host.waitFor(from, (m) => m.type === 'init', 10000, 'init message');
    assert(init.watch === true, 'the sidebar was not told it can watch packages');
    const watching = await host.waitFor(from, (m) => m.type === 'watching', 5000, 'watching message');
    assert(Array.isArray(watching.keys) && watching.keys.length === 0, `expected nothing watched, got ${JSON.stringify(watching.keys)}`);
  });

  let latest = '';
  await check('the bell: watching zod starts from its latest version, not the one the sidebar had', async () => {
    assert(watch, 'no watch service');
    const from = host.mark();
    host.send({ type: 'watch', registry: 'npm', name: 'zod', version: '3.0.0' });
    const msg = await host.waitFor(from, (m) => m.type === 'watching' && m.keys.includes('npm:zod'), 30000, 'zod in the watched list');
    const zod = watch.list.all().find((w) => w.name === 'zod');
    assert(zod && zod.seen !== '3.0.0' && /^\d+\.\d+\.\d+$/.test(zod.seen), `started from ${zod?.seen}`);
    latest = zod.seen;
    assert(!watch.badge, 'a badge appeared although nothing is new');
    return `watching ${msg.keys.join(', ')} from ${zod.seen}`;
  });

  await check('a new version: badge on the DepCart icon and a message in the Watched packages view', async () => {
    assert(watch && latest, 'zod is not watched');
    // As if zod 3.22.0 had been the latest when the bell was clicked (saved as a newer revision, the
    // way another window's save would arrive).
    const stored = watch.list.store.get<{ rev?: number } | undefined>(WATCHED_KEY, undefined);
    await watch.list.store.update(WATCHED_KEY, { rev: (stored?.rev ?? 0) + 1000, list: [{ registry: 'npm', name: 'zod', seen: '3.22.0' }] });
    await vscode.commands.executeCommand('depcart.watch.check');
    const [update] = watch.list.updates();
    assert(update && update.latest === latest, `expected an update to ${latest}, got ${JSON.stringify(update)}`);
    assert(update.major, '3.22.0 → 4.x is not flagged as a new major version');
    assert(watch.badge?.value === 1, `badge is ${JSON.stringify(watch.badge)}`);
    assert(watch.message?.includes(`zod ${latest} is out, a new major version`), `message is "${watch.message}"`);
    return `badge ${watch.badge.value} (${watch.badge.tooltip}); "${watch.message}"`;
  });

  if (full) {
    await check('opening the update shows zod at its new version with its release notes, and clears the badge', async () => {
      assert(watch, 'no watch service');
      // The real sidebar: the command opens it on zod.
      await vscode.commands.executeCommand('depcart.watch.open', { registry: 'npm', name: 'zod' });
      assert(!watch.badge, `badge still shows ${JSON.stringify(watch.badge)}`);
      const zod = watch.list.all().find((w) => w.name === 'zod');
      assert(zod?.seen === latest && !zod.latest, `zod is ${JSON.stringify(zod)}`);
      // What the sidebar page gets asked to show.
      const provider = new PickerViewProvider(ext!.extensionUri, memento(), watch);
      const page = fakeWebviewView();
      provider.resolveWebviewView(page.view);
      const from = page.mark();
      const shown = provider.showPackage('npm', 'zod', latest);
      page.send({ type: 'ready' }); // the page loads after the sidebar opens
      await shown;
      const msg = await page.waitFor(from, (m) => m.type === 'showPackage', 10000, 'showPackage message');
      assert(msg.name === 'zod' && msg.version === latest, JSON.stringify(msg));
      return `seen ${zod.seen}; the sidebar is asked to show zod ${msg.version}`;
    });

    await check('unsafe names are never watched', async () => {
      assert(watch, 'no watch service');
      const from = host.mark();
      host.send({ type: 'watch', registry: 'npm', name: '--global evil' });
      const msg = await host.waitFor(from, (m) => m.type === 'watching', 10000, 'watching message');
      assert(!msg.keys.some((k: string) => k.includes('evil')), 'the unsafe name was watched');
      assert(!watch.list.all().some((w) => w.name.includes('evil')), 'the unsafe name was saved');
      return `still watching ${msg.keys.join(', ')}`;
    });
  }

  if (full) {
    await check('the automatic check: waits for the interval, then runs by itself and shows the badge', async () => {
      assert(watch, 'no watch service');
      const config = vscode.workspace.getConfiguration('depcart');
      const rewind = async () => {
        const stored = watch.list.store.get<{ rev?: number } | undefined>(WATCHED_KEY, undefined);
        await watch.list.store.update(WATCHED_KEY, { rev: (stored?.rev ?? 0) + 1000, list: [{ registry: 'npm', name: 'zod', seen: '3.22.0' }] });
      };
      try {
        // Checked a minute ago, every 5 hours: not due. Changing the setting makes DepCart look whether a check is due.
        await rewind();
        await watch.list.setLastCheck(Date.now() - 60_000);
        await config.update('watch.checkIntervalHours', 5, vscode.ConfigurationTarget.Global);
        await sleep(4000);
        assert(watch.list.updates().length === 0, 'it checked before the interval had passed');
        // Last checked 6 hours ago, every 4 hours: due, so it checks on its own.
        await watch.list.setLastCheck(Date.now() - 6 * 60 * 60 * 1000);
        const started = Date.now();
        await config.update('watch.checkIntervalHours', 4, vscode.ConfigurationTarget.Global);
        for (let i = 0; i < 60 && !watch.list.updates().length; i++) {
          await sleep(500);
        }
        const [update] = watch.list.updates();
        assert(update?.name === 'zod' && update.major, `no update found by the automatic check: ${JSON.stringify(watch.list.all())}`);
        assert(watch.badge?.value === 1, `badge is ${JSON.stringify(watch.badge)}`);
        assert(watch.list.lastCheck() >= started, 'the check time was not recorded');
        return `not checked while not due; checked by itself when due: zod 3.22.0 → ${update.latest}, badge ${watch.badge.value}`;
      } finally {
        await config.update('watch.checkIntervalHours', undefined, vscode.ConfigurationTarget.Global);
      }
    });
  }

  await check('stop watching, from the view and from the bell', async () => {
    assert(watch, 'no watch service');
    await vscode.commands.executeCommand('depcart.watch.remove', { registry: 'npm', name: 'zod' });
    assert(watch.list.all().length === 0, 'zod is still watched after Stop Watching');
    assert(!watch.badge, 'a badge is left');
    let from = host.mark();
    host.send({ type: 'watch', registry: 'npm', name: 'zod' });
    await host.waitFor(from, (m) => m.type === 'watching' && m.keys.includes('npm:zod'), 30000, 'zod watched again');
    from = host.mark();
    host.send({ type: 'unwatch', registry: 'npm', name: 'zod' });
    const msg = await host.waitFor(from, (m) => m.type === 'watching', 10000, 'watching message');
    assert(msg.keys.length === 0 && watch.list.all().length === 0, `still watching ${JSON.stringify(msg.keys)}`);
  });

  if (full) {
    await check('watching works on all ten registries: each one finds the latest version and checks it', async () => {
      assert(watch, 'no watch service');
      try {
        await Promise.all(WATCH_ONE_PER_REGISTRY.map(([registry, name]) => watch.watch(registry, name)));
        const all = watch.list.all();
        const missing = WATCH_ONE_PER_REGISTRY.filter(([r, n]) => !all.some((w) => w.registry === r && w.name === n));
        assert(missing.length === 0, `not watched: ${missing.map(([r, n]) => `${r} ${n}`).join(', ')}`);
        const odd = all.filter((w) => !isValidVersion(registryFor(w.registry), w.seen));
        assert(odd.length === 0, `not a valid version: ${odd.map((w) => `${w.name} "${w.seen}"`).join(', ')}`);
        await vscode.commands.executeCommand('depcart.watch.check');
        const after = watch.list.all();
        const failed = after.filter((w) => w.error);
        assert(failed.length === 0, `check failed for ${failed.map((w) => `${w.name}: ${w.error}`).join('; ')}`);
        assert(after.every((w) => w.checked), 'not every package was checked');
        assert(watch.list.updates().length === 0 && !watch.badge, 'something just watched shows as new');
        return after.map((w) => `${w.registry} ${w.name} ${w.seen}`).join(', ');
      } finally {
        for (const [registry, name] of WATCH_ONE_PER_REGISTRY) {
          await watch.unwatch(registry, name);
        }
      }
    });
  }
}

/** Everything, end to end, in a trusted folder. */
async function trustedChecks(): Promise<void> {
  const workspace = process.env.DEPCART_TEST_WORKSPACE ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const ext = vscode.extensions.getExtension<DepCartApi>('djain912.depcart');

  await check('extension is installed and activates in the host', async () => {
    assert(ext, 'extension djain912.depcart not found');
    await ext.activate();
    assert(ext.isActive, 'extension did not activate');
  });

  await check('DepCart sidebar opens (activity bar view container)', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.depcart');
  });

  const host = fakeWebviewView();
  const extensionUri = ext?.extensionUri ?? vscode.Uri.file(path.resolve(__dirname, '..', '..'));
  new PickerViewProvider(extensionUri, memento()).resolveWebviewView(host.view);
  let requestId = 1000;

  let aiAvailable = false;
  await check('webview handshake: registries, detected ecosystems, AI availability', async () => {
    const from = host.mark();
    host.send({ type: 'ready' });
    const init = await host.waitFor(from, (m) => m.type === 'init', 10000, 'init message');
    assert(init.registries.length === registries.length, `expected ${registries.length} registries, got ${init.registries.length}`);
    const missing = registries.map((r) => r.id).filter((id) => !init.detected.includes(id));
    assert(missing.length === 0, `not detected from the test project: ${missing.join(', ')}`);
    aiAvailable = init.ai;
    return `detected all ${init.detected.length} ecosystems; AI model available: ${init.ai}`;
  });

  await check('feedback is one click away: sidebar link and toolbar command', async () => {
    const html = host.view.webview.html;
    assert(html.includes('id="feedback"'), 'no Feedback link in the sidebar credit bar');
    const commands = await vscode.commands.getCommands(true);
    assert(commands.includes('depcart.feedback'), 'depcart.feedback command is not registered');
    const menus = ext?.packageJSON?.contributes?.menus?.['view/title'] ?? [];
    assert(menus.some((m: Message) => m.command === 'depcart.feedback'), 'no Feedback button in the view title bar');
    return 'Feedback link in the credit bar, "DepCart: Send Feedback or Request a Feature" command, toolbar button';
  });

  const top: Record<string, string> = {};
  for (const [registry, query, expected] of SEARCHES) {
    await check(`search ${registryFor(registry)?.label} for "${query}" finds ${expected}`, async () => {
      const id = ++requestId;
      const from = host.mark();
      host.send({ type: 'search', query, registries: [registry], requestId: id });
      const msg = await host.waitFor(from, (m) => m.type === 'searchResults' && m.requestId === id && m.registry === registry, 30000, 'search results');
      assert(!msg.error, `error: ${msg.error}`);
      const names: string[] = msg.results.map((r: Message) => r.name);
      const rank = names.findIndex((n) => n.toLowerCase() === expected.toLowerCase());
      assert(rank !== -1 && rank < 5, `"${expected}" not in the top 5: ${names.slice(0, 5).join(', ') || '(no results)'}`);
      top[registry] ??= names[rank];
      const via = [...new Set(msg.results.map((r: Message) => r.via ?? 'registry'))].join('+');
      return `#${rank + 1} of ${names.length} via ${via}; top 3: ${names.slice(0, 3).join(', ')}`;
    });
  }

  await check('"zod" across all ten registries at once: every registry answers', async () => {
    const id = ++requestId;
    const from = host.mark();
    host.send({ type: 'search', query: 'zod', registries: registries.map((r) => r.id), requestId: id });
    const answers = await Promise.all(
      registries.map((r) =>
        host.waitFor(from, (m) => m.type === 'searchResults' && m.requestId === id && m.registry === r.id, 30000, `${r.label} answer`),
      ),
    );
    const errors = answers.filter((a) => a.error).map((a) => `${a.registry}: ${a.error}`);
    assert(errors.length === 0, errors.join('; '));
    return answers.map((a) => `${registryFor(a.registry)?.label} ${a.results.length}`).join(', ');
  });

  const latest: Record<string, string> = {};
  for (const registry of registries) {
    const name = top[registry.id];
    if (!name) {
      continue;
    }
    await check(`versions for ${registry.label} ${name}`, async () => {
      const from = host.mark();
      host.send({ type: 'versions', registry: registry.id, name });
      const msg = await host.waitFor(from, (m) => m.type === 'versions' && m.registry === registry.id && m.name === name, 30000, 'versions');
      assert(!msg.error, `error: ${msg.error}`);
      assert(msg.versions.length > 0, 'no versions');
      assert(isValidVersion(registry, msg.latest), `latest "${msg.latest}" is not a valid ${registry.label} version`);
      latest[registry.id] = msg.latest;
      return `${msg.versions.length} versions (${msg.prereleases.length} pre-release), latest ${msg.latest}`;
    });
  }

  const selection = registries.filter((r) => latest[r.id]).map((r) => ({ registry: r.id, name: top[r.id], version: latest[r.id] }));
  let npmCommand = '';
  let commandBlocks: Message[] = [];
  await check('one command block per language, tools detected from project files', async () => {
    const from = host.mark();
    host.send({ type: 'selection', items: selection });
    const msg = await host.waitFor(from, (m) => m.type === 'commands', 10000, 'commands');
    assert(msg.rejected.length === 0, `rejected: ${JSON.stringify(msg.rejected)}`);
    assert(msg.blocks.length === selection.length, `expected ${selection.length} blocks, got ${msg.blocks.length}`);
    const wrongTools = msg.blocks.filter((b: Message) => b.tool !== EXPECTED_TOOLS[b.registry]).map((b: Message) => `${b.registry}=${b.tool}`);
    assert(wrongTools.length === 0, `unexpected tools: ${wrongTools.join(', ')}`);
    npmCommand = msg.blocks.find((b: Message) => b.registry === 'npm')?.command ?? '';
    commandBlocks = msg.blocks;
    return msg.blocks.map((b: Message) => `${b.tool}: ${b.command.split('\n')[0]}`).join(' | ');
  });

  await check('tools that are not installed are flagged, with an install guide, before Run in terminal', async () => {
    const report: string[] = [];
    for (const b of commandBlocks.filter((x: Message) => x.kind === 'command')) {
      const needs = registryFor(b.registry)?.tools.find((t) => t.id === b.tool)?.needs;
      assert(needs, `${b.tool} has no program to check`);
      const program = b.command.split(' ')[0];
      const onPath = await isOnPath(program);
      assert(onPath === !b.missing, `${program}: on PATH=${onPath} but flagged missing=${!!b.missing}`);
      if (b.missing) {
        assert(b.missing.program === needs.program && b.missing.installName === needs.installName, `bad notice for ${b.tool}`);
        assert(!b.missing.alternative, `${b.tool} comes from the project's files, so no other tool should be offered`);
      }
      report.push(`${program} ${onPath ? 'found' : 'missing, install guide shown'}`);
    }
    assert(!commandBlocks.find((b: Message) => b.registry === 'npm')?.missing, 'npm is flagged although the tests run on Node');
    return report.join(', ');
  });

  await check('switching the npm tool to pnpm rewrites the command', async () => {
    const from = host.mark();
    host.send({ type: 'setTool', registry: 'npm', tool: 'pnpm' });
    const msg = await host.waitFor(from, (m) => m.type === 'commands', 10000, 'commands');
    const block = msg.blocks.find((b: Message) => b.registry === 'npm');
    assert(block?.command.startsWith('pnpm add '), `got: ${block?.command}`);
    const back = host.mark();
    host.send({ type: 'setTool', registry: 'npm', tool: 'npm' });
    await host.waitFor(back, (m) => m.type === 'commands', 10000, 'commands');
    return `${block.command} (${block.note})`;
  });

  await check('Copy puts the command on the system clipboard', async () => {
    const saved = await vscode.env.clipboard.readText();
    try {
      host.send({ type: 'copy', registry: 'npm' });
      const deadline = Date.now() + 5000;
      let text = '';
      while (Date.now() < deadline && text !== npmCommand) {
        await new Promise((r) => setTimeout(r, 100));
        text = await vscode.env.clipboard.readText();
      }
      assert(text === npmCommand, `clipboard has "${text}"`);
      return text;
    } finally {
      await vscode.env.clipboard.writeText(saved);
    }
  });

  await check('Run in terminal really installs the package (npm, in the throwaway test project)', async () => {
    const version = latest.npm;
    assert(version, 'no npm version to install');
    const from = host.mark();
    host.send({ type: 'selection', items: [{ registry: 'npm', name: 'zod', version }] });
    await host.waitFor(from, (m) => m.type === 'commands', 10000, 'commands');
    host.send({ type: 'run', registry: 'npm' });
    // npm unpacks node_modules first and saves package.json last, so wait for the saved dependency.
    const installed = path.join(workspace, 'node_modules', 'zod', 'package.json');
    const manifestPath = path.join(workspace, 'package.json');
    const savedDependency = async () => JSON.parse(await fs.readFile(manifestPath, 'utf8')).dependencies?.zod as string | undefined;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline && !(existsSync(installed) && (await savedDependency()))) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    const terminal = vscode.window.terminals.find((t) => t.name.startsWith('DepCart:'));
    assert(terminal, 'no DepCart terminal was opened');
    assert(existsSync(installed), 'node_modules/zod was not installed within 120s');
    const pkg = JSON.parse(await fs.readFile(installed, 'utf8'));
    const dependency = await savedDependency();
    terminal.dispose();
    assert(pkg.version === version, `installed zod ${pkg.version}, expected ${version}`);
    assert(dependency, 'package.json was not updated with the dependency');
    return `terminal "${terminal.name}" ran npm install; node_modules/zod is ${pkg.version}; package.json now has "zod": "${dependency}"`;
  });

  await check('AI fallback wiring', async () => {
    if (!aiAvailable) {
      return 'no language model in this isolated test profile (needs GitHub Copilot Chat signed in), so AI suggestions are off, as designed';
    }
    const id = ++requestId;
    const from = host.mark();
    host.send({ type: 'askAi', query: 'schema validation', registries: ['npm'], requestId: id });
    const msg = await host.waitFor(from, (m) => m.type === 'aiResults' && m.requestId === id, 60000, 'AI results');
    assert(!msg.error, `error: ${msg.error}`);
    return `verified AI suggestions: ${msg.results.map((r: Message) => r.name).join(', ') || '(none)'}`;
  });

  await check('package health for every registry: downloads or dependents, last release, last commit', async () => {
    const items = registries.filter((r) => top[r.id]).map((r) => ({ registry: r.id, name: top[r.id] }));
    assert(items.length === registries.length, `only ${items.length} registries had a search result to look up`);
    const from = host.mark();
    host.send({ type: 'health', items });
    const answers = await Promise.all(
      items.map((item) => host.waitFor(from, (m) => m.type === 'health' && m.registry === item.registry, 30000, `${item.registry} health`)),
    );
    const report: string[] = [];
    const problems: string[] = [];
    for (const [i, answer] of answers.entries()) {
      const { registry, name } = items[i];
      const health = answer.health[name];
      if (answer.failed.length || !health) {
        problems.push(`${registry} ${name}: ${answer.failed.length ? 'lookup failed' : 'no data'}`);
        continue;
      }
      const popularity = health.downloads ?? health.dependents;
      if (!(popularity > 0)) {
        problems.push(`${registry} ${name}: no downloads or dependents`);
      }
      for (const field of ['released', 'committed'] as const) {
        if (health[field] !== undefined && Number.isNaN(Date.parse(health[field]))) {
          problems.push(`${registry} ${name}: ${field} "${health[field]}" is not a date`);
        }
      }
      if (registry === 'maven' && health.released) {
        problems.push('maven shows the index release date, which is stale');
      }
      const lag = health.releasedVersion && latest[registry] && health.releasedVersion !== latest[registry] ? ` (registry latest ${latest[registry]})` : '';
      report.push(
        `${registryFor(registry)?.label} ${name}: ${popularity} ${health.downloads !== undefined ? `downloads/${health.downloadsPeriod}` : 'dependents'}` +
          `${health.released ? `, ${health.releasedVersion} on ${health.released.slice(0, 10)}${lag}` : ''}` +
          `${health.committed ? `, push ${health.committed.slice(0, 10)}` : ''}${health.deprecated ? ', DEPRECATED' : ''}${health.archived ? ', ARCHIVED' : ''}`,
      );
    }
    assert(problems.length === 0, problems.join('; '));
    return report.join(' | ');
  });

  await check('health for a deprecated, archived package is flagged (npm request)', async () => {
    const from = host.mark();
    host.send({ type: 'health', items: [{ registry: 'npm', name: 'request' }] });
    const msg = await host.waitFor(from, (m) => m.type === 'health' && m.registry === 'npm' && 'request' in m.health, 30000, 'health');
    const health = msg.health.request;
    assert(health?.deprecated === true, `request is deprecated on npm, got ${JSON.stringify(health)}`);
    return `deprecated: ${health.deprecated}, last release ${health.released?.slice(0, 10)}`;
  });

  await check('unsafe names in a health request are answered, never looked up', async () => {
    const from = host.mark();
    host.send({ type: 'health', items: [{ registry: 'npm', name: '--version; rm -rf /' }, { registry: 'nope', name: 'x' }] });
    const msg = await host.waitFor(from, (m) => m.type === 'health' && m.registry === 'npm', 10000, 'health');
    assert(msg.health['--version; rm -rf /'] === null, 'the unsafe name did not get a null answer');
    return 'unsafe name answered with null; unknown registry ignored';
  });

  await check('version lists say which major version each version belongs to', async () => {
    const from = host.mark();
    host.send({ type: 'versions', registry: 'npm', name: 'zod' });
    const msg = await host.waitFor(from, (m) => m.type === 'versions' && m.name === 'zod', 30000, 'versions');
    assert(Array.isArray(msg.lines) && msg.lines.length === msg.versions.length, 'no major line per version');
    const majors = [...new Set(msg.lines.filter(Boolean))];
    assert(majors.includes('4') && majors.includes('3'), `zod majors: ${majors.join(', ')}`);
    return `zod: ${majors.length} major lines (${majors.slice(0, 6).join(', ')}…)`;
  });

  for (const [registry, name, version, expectedMajor] of RELEASE_NOTES) {
    await check(`release notes: ${registryFor(registry)?.label} ${name} ${version}${expectedMajor ? `, major ${expectedMajor}` : ''}`, async () => {
      const from = host.mark();
      host.send({ type: 'changelog', registry, name, version });
      const msg = await host.waitFor(from, (m) => m.type === 'changelog' && m.name === name && m.version === version, 45000, 'release notes');
      assert(!msg.error, `error: ${msg.error}`);
      assert(msg.repository, 'no source repository found');
      assert(msg.releases.length > 0, `no release notes found in ${msg.repository}`);
      const major = msg.releases.find((r: Message) => r.version === msg.major);
      if (expectedMajor) {
        assert(msg.major === expectedMajor, `major is ${msg.major}, expected ${expectedMajor}`);
      }
      if (name === 'next') {
        assert(major?.breaking.count > 0, 'no breaking changes found in the Next.js 15.0.0 notes');
      }
      return (
        `${msg.repository}: ${msg.releases.length} releases (${msg.releases[0].version}…${msg.releases[msg.releases.length - 1].version})` +
        `${major ? `, major ${major.version} from ${major.from} with ${major.breaking.count} breaking` : ''}${major?.guide ? `, guide ${major.guide}` : ''}`
      );
    });
  }

  await check('unsafe names and versions in a release-notes request are refused, never looked up', async () => {
    const from = host.mark();
    host.send({ type: 'changelog', registry: 'npm', name: 'zod', version: '1.0.0; rm -rf /' });
    const msg = await host.waitFor(from, (m) => m.type === 'changelog' && m.name === 'zod' && m.version === '1.0.0; rm -rf /', 10000, 'release notes');
    assert(msg.error && !msg.releases, `expected a refusal, got ${JSON.stringify(msg).slice(0, 200)}`);
    return `refused: ${msg.error}`;
  });

  await check('manifest: the Watched packages view, its buttons, the check interval, and a background start', async () => {
    const pkg = ext?.packageJSON;
    assert(pkg?.contributes?.views?.depcart?.some((v: Message) => v.id === 'depcart.watched'), 'no Watched packages view');
    assert(pkg.activationEvents?.includes('onStartupFinished'), "DepCart doesn't start with VS Code, so nothing would check in the background");
    const commands = await vscode.commands.getCommands(true);
    for (const id of ['depcart.watch.check', 'depcart.watch.open', 'depcart.watch.markSeen', 'depcart.watch.markAllSeen', 'depcart.watch.remove']) {
      assert(commands.includes(id), `${id} is not registered`);
    }
    const hours = vscode.workspace.getConfiguration('depcart').get<number>('watch.checkIntervalHours');
    assert(hours === 6, `depcart.watch.checkIntervalHours is ${hours}`);
    return 'view, 5 commands, checks every 6 hours by default';
  });

  await watchChecks(ext, true);

  await check('"DepCart: Search Packages" opens the sidebar', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert(commands.includes('depcart.search'), 'depcart.search command is not registered');
    await vscode.commands.executeCommand('depcart.search');
    return 'command registered and runs';
  });

  await check('manifest: DepCart runs in Restricted Mode (limited), so its activity bar icon always shows', async () => {
    const trust = ext?.packageJSON?.capabilities?.untrustedWorkspaces;
    assert(trust?.supported === 'limited', `untrustedWorkspaces.supported is ${JSON.stringify(trust?.supported)}`);
    assert(trust.restrictedConfigurations?.includes('depcart.aiFallback'), 'depcart.aiFallback is not a restricted setting');
    return trust.description;
  });
}

/** In Restricted Mode DepCart must still show up and search, but never run anything in the folder. */
async function restrictedChecks(): Promise<void> {
  const workspace = process.env.DEPCART_TEST_WORKSPACE ?? '';
  const ext = vscode.extensions.getExtension<DepCartApi>('djain912.depcart');

  await check('the test window really is in Restricted Mode', async () => {
    assert(!vscode.workspace.isTrusted, 'the workspace is trusted, so this run proves nothing');
    return `workspace.isTrusted = ${vscode.workspace.isTrusted}`;
  });

  await check('DepCart, installed from the .vsix, is enabled and activates in Restricted Mode', async () => {
    assert(ext, 'djain912.depcart is not available: VS Code disabled it in Restricted Mode, so its activity bar icon is gone');
    const installedIn = process.env.DEPCART_TEST_EXTENSIONS_DIR;
    assert(installedIn && path.resolve(ext.extensionPath).startsWith(path.resolve(installedIn)), `not the installed copy: ${ext.extensionPath}`);
    await ext.activate();
    assert(ext.isActive, 'extension did not activate');
    return `installed ${ext.packageJSON.version} at ${path.basename(ext.extensionPath)}`;
  });

  await check('its sidebar opens from the activity bar in Restricted Mode', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.depcart');
    await vscode.commands.executeCommand('depcart.search');
  });

  await check('the workspace value of depcart.aiFallback is ignored in Restricted Mode', async () => {
    const value = vscode.workspace.getConfiguration('depcart').get<boolean>('aiFallback');
    assert(value === true, `got ${value}: the untrusted folder's .vscode/settings.json was applied`);
    return 'folder sets false, DepCart reads the user value (true)';
  });

  const host = fakeWebviewView();
  new PickerViewProvider(ext?.extensionUri ?? vscode.Uri.file(path.resolve(__dirname, '..', '..')), memento()).resolveWebviewView(host.view);

  await check('search works in Restricted Mode', async () => {
    const from = host.mark();
    host.send({ type: 'search', query: 'zod', registries: ['npm'], requestId: 1 });
    const msg = await host.waitFor(from, (m) => m.type === 'searchResults' && m.requestId === 1, 30000, 'search results');
    assert(!msg.error, `error: ${msg.error}`);
    assert(msg.results.some((r: Message) => r.name === 'zod'), 'zod not found');
    return `${msg.results.length} results`;
  });

  await check('release notes work in Restricted Mode', async () => {
    const from = host.mark();
    host.send({ type: 'changelog', registry: 'npm', name: 'next', version: '15.5.4' });
    const msg = await host.waitFor(from, (m) => m.type === 'changelog' && m.name === 'next', 45000, 'release notes');
    assert(!msg.error, `error: ${msg.error}`);
    assert(msg.major === '15.0.0', `major is ${msg.major}`);
    return `${msg.releases.length} releases, major ${msg.major}`;
  });

  let command = '';
  await check('install commands are built (and marked Restricted Mode)', async () => {
    const from = host.mark();
    host.send({ type: 'selection', items: [{ registry: 'npm', name: 'zod', version: '3.23.8' }] });
    const msg = await host.waitFor(from, (m) => m.type === 'commands', 10000, 'commands');
    command = msg.blocks[0]?.command ?? '';
    assert(command === 'npm install zod@3.23.8', `got: ${command}`);
    assert(msg.trusted === false, `trusted flag is ${msg.trusted}`);
    return command;
  });

  await check('Copy works in Restricted Mode', async () => {
    const saved = await vscode.env.clipboard.readText();
    try {
      host.send({ type: 'copy', registry: 'npm' });
      const deadline = Date.now() + 5000;
      let text = '';
      while (Date.now() < deadline && text !== command) {
        await new Promise((r) => setTimeout(r, 100));
        text = await vscode.env.clipboard.readText();
      }
      assert(text === command, `clipboard has "${text}"`);
      return text;
    } finally {
      await vscode.env.clipboard.writeText(saved);
    }
  });

  await watchChecks(ext, false);

  await check('Run in terminal runs nothing in Restricted Mode', async () => {
    const before = vscode.window.terminals.length;
    host.send({ type: 'run', registry: 'npm' });
    await new Promise((r) => setTimeout(r, 4000));
    assert(!vscode.window.terminals.some((t) => t.name.startsWith('DepCart:')), 'a DepCart terminal was opened');
    assert(vscode.window.terminals.length === before, 'a terminal was opened');
    assert(!existsSync(path.join(workspace, 'node_modules')), 'node_modules appeared: something was installed');
    return 'no terminal opened, nothing installed; the user is offered "Manage Workspace Trust" instead';
  });
}

export async function run(): Promise<void> {
  await (process.env.DEPCART_TEST_MODE === 'restricted' ? restrictedChecks() : trustedChecks());
  const report = process.env.DEPCART_TEST_REPORT;
  if (report) {
    await fs.writeFile(
      report,
      JSON.stringify({ environment: { vscode: vscode.version, node: process.version, platform: process.platform }, checks }, null, 2),
    );
  }
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    throw new Error(`${failed.length} host check(s) failed: ${failed.map((c) => c.name).join('; ')}`);
  }
}
