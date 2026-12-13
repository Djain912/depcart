// @ts-check
(function () {
  // @ts-ignore acquireVsCodeApi is injected by VS Code into webviews.
  const vscode = acquireVsCodeApi();
  const el = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

  const queryInput = /** @type {HTMLInputElement} */ (el('query'));
  const registriesEl = el('registries');
  const statusEl = el('status');
  const askAiBtn = el('ask-ai');
  const resultsEl = el('results');
  const selectedEl = el('selected');
  const emptySelectedEl = el('empty-selected');
  const countEl = el('count');
  const clearBtn = el('clear');
  const commandsEl = el('commands');

  /**
   * @typedef {{ id: string, label: string, title: string, site: string, tools: { id: string, label: string }[] }} RegistryInfo
   * @typedef {{ downloads?: number, downloadsPeriod?: 'month' | 'total', dependents?: number, released?: string, releasedVersion?: string, committed?: string, repository?: string, stars?: number, deprecated?: boolean, archived?: boolean }} Health
   * @typedef {{ registry: string, name: string, version: string, description: string, via?: string, health?: Health }} Result
   * @typedef {{ registry: string, name: string, version: string, versions: string[], prereleases?: string[], lines?: string[], latest: string, loading?: boolean, error?: string }} Item
   * @typedef {{ text: string, code?: boolean, strong?: boolean, href?: string }} Inline
   * @typedef {{ kind: 'heading', level: number, content: Inline[] } | { kind: 'paragraph' | 'quote', content: Inline[] } | { kind: 'list', items: { depth: number, content: Inline[] }[] } | { kind: 'code', text: string }} NoteBlock
   * @typedef {{ version: string, title?: string, date?: string, url?: string, guide?: string, blocks: NoteBlock[], truncated: boolean, breaking: { blocks: NoteBlock[], count: number }, prerelease: boolean, from: 'release' | 'file' }} ReleaseNote
   * @typedef {{ repository?: string, links: { releases?: string, changelog?: string }, line?: string, lineStart?: string, major?: string, releases: ReleaseNote[], more: boolean, error?: string }} Notes
   * @typedef {{ registry: string, tool: string, kind: 'command' | 'snippet', command: string, count: number, note?: string, missing?: { program: string, installName: string, alternative?: { id: string, label: string } } }} Block
   */

  const saved = vscode.getState() || {};
  let query = saved.query || '';
  /** @type {string[] | null} Registries to search; null until the user picks (then detected ones are used). */
  let chosen = Array.isArray(saved.chosen) ? saved.chosen : null;
  /** @type {Item[]} */
  let selected = saved.selected || [];

  /** @type {RegistryInfo[]} */
  let registries = [];
  /** @type {string[]} */
  let detected = [];
  /** @type {Record<string, Result[]>} */
  let resultsByRegistry = {};
  /** @type {Record<string, string>} */
  let searchErrors = {};
  /** @type {Set<string>} */
  let pending = new Set();
  /** Groups showing every result / folded away, for the current search only. */
  let expanded = new Set();
  let folded = new Set();
  let currentRequest = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let debounce;
  let aiAvailable = false;
  /** @type {Set<string>} */
  let aiPending = new Set();
  let aiMessage = '';
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let watchdog;
  /** @type {Map<string, Health | null>} Health by package for this session; null when the index has nothing. */
  const healthByKey = new Map();
  /** Packages whose health was asked for; failed lookups are asked for again on the next search. */
  const healthRequested = new Set();
  const healthFailed = new Set();
  /** @type {Map<string, Notes | 'loading'>} Release notes by package@version, for this session. */
  const notesByKey = new Map();
  /** Selected packages whose release notes panel is open, and release entries shown in full. */
  const notesOpen = new Set();
  const releasesOpen = new Set();
  /** @type {Map<string, HTMLElement>} Where each selected package's release notes go, so they update without redrawing the list. */
  const notesSlots = new Map();
  /** Packages watched for new versions (the bell), as the extension last reported them. */
  let watching = new Set();
  let watchAvailable = false;

  // The extension always answers well within these; they only guard against a host that has gone away.
  const SEARCH_WATCHDOG_MS = 25000;
  const AI_WATCHDOG_MS = 60000;
  const HEALTH_WATCHDOG_MS = 25000;
  const NOTES_WATCHDOG_MS = 40000;
  const RESULTS_PER_GROUP = 3;
  const STALE_DAYS = 730;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const compactNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  const fullNumber = new Intl.NumberFormat('en');

  const info = (/** @type {string} */ id) => registries.find((r) => r.id === id);
  const label = (/** @type {string} */ id) => info(id)?.label ?? id;
  const keyOf = (/** @type {{registry: string, name: string}} */ p) => `${p.registry}:${p.name}`;
  const isSelected = (/** @type {Result} */ r) => selected.some((s) => keyOf(s) === keyOf(r));
  const activeRegistries = () => chosen ?? (detected.length ? detected : registries.map((r) => r.id));
  const listOf = (/** @type {string[]} */ names) =>
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');

  /**
   * Builds DOM nodes; string children become text nodes, so registry data is never parsed as HTML.
   * @param {string} tag
   * @param {Record<string, any>} props
   * @param {...(Node | string | null | undefined | false)} children
   */
  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children) if (child != null && child !== false) node.append(child);
    return node;
  }

  const GLYPHS = {
    plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
    check: 'M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7z',
    chevron: 'M9.3 6.7 10.7 5.3 17.4 12l-6.7 6.7-1.4-1.4 5.3-5.3z',
    close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
    warning: 'M1 21h22L12 2zm12-3h-2v-2h2zm0-4h-2v-4h2z',
    bell: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2zm-2 1H8v-6c0-2.48 1.51-4.5 4-4.5s4 2.02 4 4.5v6z',
    bellOn: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
  };

  function svg(/** @type {string} */ path, /** @type {string} */ cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const node = document.createElementNS(ns, 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('class', cls);
    node.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', path);
    node.append(p);
    return node;
  }

  /** @type {Record<string, string>} */
  // @ts-ignore set by registryIcons.js
  const ICONS = window.DEPCART_ICONS || {};
  const registryIcon = (/** @type {string} */ id) => (ICONS[id] ? svg(ICONS[id], `icon icon-${id}`) : h('span', { class: 'icon' }));

  function persist() {
    vscode.setState({ query, chosen, selected });
  }

  function syncSelection() {
    persist();
    vscode.postMessage({
      type: 'selection',
      items: selected.filter((s) => s.version).map(({ registry, name, version }) => ({ registry, name, version })),
    });
  }

  function open(/** @type {{registry: string, name: string}} */ p) {
    vscode.postMessage({ type: 'open', registry: p.registry, name: p.name });
  }

  /** A package name that opens its page on the official registry website. */
  function packageLink(/** @type {{registry: string, name: string}} */ p) {
    return h('button', { class: 'pkg', title: `${p.name} — open on ${info(p.registry)?.site ?? 'the registry'}`, onclick: () => open(p) }, p.name);
  }

  function renderToggles() {
    const active = new Set(activeRegistries());
    const all = registries.length > 0 && active.size === registries.length;
    registriesEl.replaceChildren(
      h(
        'button',
        {
          class: 'toggle all',
          'aria-pressed': String(all),
          title: all ? 'Only the languages this project uses' : 'Search every language',
          onclick: () => {
            chosen = all ? (detected.length ? [...detected] : [registries[0].id]) : registries.map((r) => r.id);
            onRegistriesChanged();
          },
        },
        'All',
      ),
      ...registries.map((r) =>
        h(
          'button',
          {
            class: 'toggle',
            'aria-pressed': String(active.has(r.id)),
            'aria-label': r.label,
            title: `${r.label}: ${r.title}${detected.includes(r.id) ? ' (used in this project)' : ''}`,
            onclick: () => {
              const next = new Set(activeRegistries());
              if (next.has(r.id)) next.delete(r.id);
              else next.add(r.id);
              chosen = registries.map((x) => x.id).filter((id) => next.has(id));
              onRegistriesChanged();
            },
          },
          registryIcon(r.id),
        ),
      ),
    );
  }

  function onRegistriesChanged() {
    persist();
    renderToggles();
    runSearch();
  }

  function renderStatus() {
    const searched = query.trim().length >= 2;
    const active = activeRegistries();
    const hasResults = active.some((id) => (resultsByRegistry[id] ?? []).length > 0);
    let text = '';
    if (registries.length && active.length === 0) text = 'Pick at least one language above.';
    else if (pending.size) text = `Searching ${listOf([...pending].map(label))}…`;
    else if (aiPending.size) text = 'Asking AI for suggestions…';
    else if (aiMessage) text = aiMessage;
    else if (searched && !hasResults && !Object.keys(searchErrors).length) text = 'No packages found.';
    else if (!searched && registries.length) text = `Searching ${listOf(active.map(label))}`;
    statusEl.textContent = text;
    document.body.classList.toggle('busy', pending.size > 0 || aiPending.size > 0);
    askAiBtn.hidden = !aiAvailable || !searched || pending.size > 0 || aiPending.size > 0 || active.length === 0;
  }

  /** Stops showing "Searching…" if the extension host never answers (e.g. it was restarted). */
  function armWatchdog(/** @type {number} */ requestId, /** @type {number} */ ms) {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (requestId !== currentRequest) return;
      for (const id of pending) searchErrors[id] = 'timed out';
      pending.clear();
      if (aiPending.size) aiMessage = 'AI did not answer';
      aiPending.clear();
      renderStatus();
      renderResults();
    }, ms);
  }

  /** A result whose name (or last path segment, e.g. Go's ".../gin") is exactly the query. */
  function isExactMatch(/** @type {string} */ name, /** @type {string} */ q) {
    const n = name.toLowerCase();
    return n === q || n.split(/[/:]/).pop() === q;
  }

  /** Languages with results: exact name matches first, then the project's own languages, then filter order. */
  function groupOrder() {
    const q = query.trim().toLowerCase();
    return activeRegistries()
      .map((id, order) => ({ id, order, list: resultsByRegistry[id] ?? [], ours: detected.includes(id) }))
      .filter((g) => g.list.length > 0)
      .map((g) => ({ ...g, exact: g.list.slice(0, RESULTS_PER_GROUP).some((r) => isExactMatch(r.name, q)) }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(b.ours) - Number(a.ours) || a.order - b.order);
  }

  const daysSince = (/** @type {string} */ iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY_MS));
  const ago = (/** @type {number} */ days) =>
    days < 1 ? 'today' : days < 30 ? `${days}d ago` : days < 365 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`;
  const longDate = (/** @type {string} */ iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const SOURCE = 'Source: ecosyste.ms package index';

  /** Asks the extension for the health of rows about to be shown, once per package. */
  function requestHealth(/** @type {Result[]} */ rows) {
    const items = rows
      .filter((r) => !r.health && !healthByKey.has(keyOf(r)) && !healthRequested.has(keyOf(r)))
      .map(({ registry, name }) => ({ registry, name }));
    if (!items.length) return;
    for (const item of items) healthRequested.add(keyOf(item));
    vscode.postMessage({ type: 'health', items });
    // Same guard as searches: if the extension host never answers, stop showing placeholders.
    setTimeout(() => {
      const unanswered = items.map(keyOf).filter((key) => !healthByKey.has(key));
      if (!unanswered.length) return;
      for (const key of unanswered) {
        healthByKey.set(key, null);
        healthFailed.add(key);
      }
      renderResults();
    }, HEALTH_WATCHDOG_MS);
  }

  /** Downloads (or dependents), last release, last commit, and warnings for deprecated or abandoned packages. */
  function healthLine(/** @type {Result} */ r) {
    const key = keyOf(r);
    const health = r.health ?? healthByKey.get(key);
    if (health === undefined) {
      return healthRequested.has(key) ? h('div', { class: 'meta pending', 'aria-hidden': 'true' }, h('span', { class: 'skeleton' })) : null;
    }
    if (!health) return null;
    const released = health.released ? daysSince(health.released) : undefined;
    const committed = health.committed ? daysSince(health.committed) : undefined;
    const known = [released, committed].filter((d) => d !== undefined);
    const stale = known.length > 0 && Math.min(...known) > STALE_DAYS;
    const staleNote = stale ? '\nNo release or commit in over 2 years: check that it is still maintained.' : '';
    const parts = [];
    if (health.deprecated) parts.push(h('span', { class: 'flag bad', title: `Marked as deprecated on the registry.\n${SOURCE}` }, 'deprecated'));
    if (health.archived) parts.push(h('span', { class: 'flag warn', title: `Its source repository is archived (read-only).\n${SOURCE}` }, 'archived'));
    if (health.downloads !== undefined) {
      const month = health.downloadsPeriod === 'month';
      parts.push(
        h(
          'span',
          { title: `${fullNumber.format(health.downloads)} downloads ${month ? 'in the last month' : 'in total'}\n${SOURCE}` },
          `${compactNumber.format(health.downloads)}${month ? '/mo' : ' total'}`,
        ),
      );
    } else if (health.dependents !== undefined) {
      parts.push(
        h(
          'span',
          { title: `${fullNumber.format(health.dependents)} packages on ${info(r.registry)?.site ?? 'the registry'} depend on it\n${SOURCE}` },
          `${compactNumber.format(health.dependents)} dependents`,
        ),
      );
    }
    if (health.released && released !== undefined) {
      const version = health.releasedVersion ? ` ${health.releasedVersion}` : '';
      parts.push(
        h(
          'span',
          { class: stale ? 'stale' : '', title: `Latest release${version} published ${longDate(health.released)}${staleNote}\n${SOURCE}` },
          `release ${ago(released)}`,
        ),
      );
    }
    if (health.committed && committed !== undefined) {
      const stars = health.stars !== undefined ? ` · ${fullNumber.format(health.stars)} stars` : '';
      parts.push(
        h(
          'span',
          {
            class: stale ? 'stale' : '',
            title: `Last push to ${health.repository ?? 'the source repository'} on ${longDate(health.committed)}${stars}${staleNote}\n${SOURCE}`,
          },
          `commit ${ago(committed)}`,
        ),
      );
    }
    return parts.length ? h('div', { class: 'meta' }, h('div', { class: 'meta-items' }, ...parts)) : null;
  }

  function resultRow(/** @type {Result} */ r) {
    const added = isSelected(r);
    return h(
      'li',
      { class: 'result' },
      h(
        'div',
        { class: 'line' },
        packageLink(r),
        r.via === 'ai' && h('span', { class: 'tag', title: 'Suggested by AI and verified to exist on the registry. Check it is the package you expect.' }, 'AI'),
        h('span', { class: 'ver' }, r.version || ''),
        h(
          'button',
          {
            class: 'icon-button add',
            title: added ? 'Added' : 'Add to install list',
            'aria-label': added ? `${r.name} added` : `Add ${r.name}`,
            disabled: added,
            onclick: () => add(r),
          },
          svg(added ? GLYPHS.check : GLYPHS.plus, 'glyph'),
        ),
      ),
      r.description && h('div', { class: 'desc', title: r.description }, r.description),
      healthLine(r),
    );
  }

  function renderResults() {
    const groups = groupOrder();
    const single = groups.length === 1;
    const limitOf = (/** @type {string} */ id, /** @type {Result[]} */ list) => (single || expanded.has(id) ? list.length : RESULTS_PER_GROUP);
    requestHealth(groups.filter(({ id }) => !folded.has(id)).flatMap(({ id, list }) => list.slice(0, limitOf(id, list))));
    const nodes = groups.map(({ id, list }) => {
      const isOpen = !folded.has(id);
      const limit = limitOf(id, list);
      const hidden = list.length - limit;
      return h(
        'section',
        { class: 'group' },
        h(
          'button',
          {
            class: 'group-header',
            'aria-expanded': String(isOpen),
            title: info(id)?.title,
            onclick: () => {
              if (isOpen) folded.add(id);
              else folded.delete(id);
              renderResults();
            },
          },
          svg(GLYPHS.chevron, 'chevron'),
          registryIcon(id),
          h('span', { class: 'group-name' }, label(id)),
          h('span', { class: 'count' }, String(list.length)),
        ),
        isOpen && h('ul', { class: 'rows' }, ...list.slice(0, limit).map(resultRow)),
        isOpen &&
          !single &&
          (hidden > 0 || expanded.has(id)) &&
          h(
            'button',
            {
              class: 'more',
              onclick: () => {
                if (expanded.has(id)) expanded.delete(id);
                else expanded.add(id);
                renderResults();
              },
            },
            hidden > 0 ? `Show ${hidden} more` : 'Show fewer',
          ),
      );
    });
    const active = activeRegistries();
    const answered = active.filter((id) => !pending.has(id));
    const empty = answered.filter((id) => (resultsByRegistry[id] ?? []).length === 0 && !searchErrors[id] && id in resultsByRegistry);
    const failed = active.filter((id) => searchErrors[id]);
    if (empty.length || failed.length) {
      nodes.push(
        h(
          'div',
          { class: 'footer' },
          empty.length > 0 && h('div', {}, `No matches in ${listOf(empty.map(label))}`),
          ...failed.map((id) => h('div', { class: 'error' }, `${label(id)} couldn't be searched: ${searchErrors[id]}`)),
        ),
      );
    }
    resultsEl.replaceChildren(...nodes);
  }

  /** The major version line ("4", "0.5") of one of the item's versions; empty when unknown. */
  function lineAt(/** @type {Item} */ item, /** @type {string} */ version) {
    const i = item.versions.indexOf(version);
    return item.lines && item.lines.length === item.versions.length && i >= 0 ? item.lines[i] : '';
  }

  /**
   * Releases first, then pre-releases, so hundreds of canary builds don't bury stable versions.
   * Releases are grouped by major version (4.x, 3.x), so a new major, and its breaking changes, stand out.
   */
  function versionOptions(/** @type {Item} */ item) {
    if (item.loading && item.versions.length === 0) return [h('option', {}, 'loading…')];
    const option = (/** @type {string} */ v) => h('option', { value: v }, v === item.latest ? `${v} (latest)` : v);
    const pre = new Set(item.prereleases || []);
    const releases = item.versions.filter((v) => !pre.has(v));
    const prereleases = item.versions.filter((v) => pre.has(v));
    /** @type {{ line: string, versions: string[] }[]} */
    const groups = [];
    for (const v of releases) {
      const line = lineAt(item, v);
      const last = groups[groups.length - 1];
      if (last && last.line === line) last.versions.push(v);
      else groups.push({ line, versions: [v] });
    }
    const byMajor = groups.length > 1 && groups.every((g) => g.line);
    const releaseNodes = byMajor
      ? groups.map((g) => h('optgroup', { label: `${g.line}.x` }, ...g.versions.map(option)))
      : [h('optgroup', { label: 'Releases' }, ...releases.map(option))];
    if (!releases.length) return item.versions.map(option);
    if (!prereleases.length) return byMajor ? releaseNodes : releases.map(option);
    return [...releaseNodes, h('optgroup', { label: 'Pre-releases' }, ...prereleases.map(option))];
  }

  // ---------- Release notes ----------

  const notesKey = (/** @type {Item} */ item) => `${keyOf(item)}@${item.version}`;

  /** Asks the extension for the release notes of the version picked, once per version. */
  function requestNotes(/** @type {Item} */ item) {
    if (item.loading || !item.version) return;
    const key = notesKey(item);
    if (notesByKey.has(key)) return;
    notesByKey.set(key, 'loading');
    vscode.postMessage({ type: 'changelog', registry: item.registry, name: item.name, version: item.version });
    setTimeout(() => {
      if (notesByKey.get(key) !== 'loading') return;
      notesByKey.set(key, { links: {}, releases: [], more: false, error: 'no answer from the extension' });
      renderNotes(item);
    }, NOTES_WATCHDOG_MS);
  }

  function pickVersion(/** @type {Item} */ item, /** @type {string} */ version) {
    item.version = version;
    syncSelection();
    requestNotes(item);
  }

  /** The newer major version line when an older one is picked ("5" while 4.2.0 is selected). */
  function newerLine(/** @type {Item} */ item) {
    if (!item.latest || item.version === item.latest) return '';
    const latest = lineAt(item, item.latest);
    const current = lineAt(item, item.version);
    return latest && current && latest !== current && item.versions.indexOf(item.version) > item.versions.indexOf(item.latest) ? latest : '';
  }

  const openUrl = (/** @type {string} */ url) => vscode.postMessage({ type: 'openUrl', url });

  function externalLink(/** @type {string} */ text, /** @type {string} */ url, /** @type {string} */ title = url) {
    return h('button', { class: 'link-button', title, onclick: () => openUrl(url) }, `${text} ↗`);
  }

  /** Release-note text, built as DOM nodes (never HTML); links open through the extension. */
  function inlineNodes(/** @type {Inline[]} */ content) {
    return content.map((part) =>
      part.href
        ? h('button', { class: 'md-link', title: part.href, onclick: () => openUrl(/** @type {string} */ (part.href)) }, part.text)
        : part.code
          ? h('code', {}, part.text)
          : part.strong
            ? h('strong', {}, part.text)
            : part.text,
    );
  }

  function renderBlocks(/** @type {NoteBlock[]} */ blocks) {
    return blocks.map((b) => {
      switch (b.kind) {
        case 'heading':
          return h('div', { class: `md-h md-h${Math.min(b.level, 4)}` }, ...inlineNodes(b.content));
        case 'quote':
          return h('blockquote', { class: 'md-quote' }, ...inlineNodes(b.content));
        case 'code':
          return h('pre', { class: 'md-code' }, b.text);
        case 'list':
          return h('ul', { class: 'md-list' }, ...b.items.map((item) => h('li', { class: `md-d${Math.min(item.depth, 3)}` }, ...inlineNodes(item.content))));
        default:
          return h('p', { class: 'md-p' }, ...inlineNodes(b.content));
      }
    });
  }

  const shortDate = (/** @type {string} */ iso) => ago(daysSince(iso));

  /** One release in the panel's list: version, date and markers; its notes when opened. */
  function releaseEntry(/** @type {Item} */ item, /** @type {ReleaseNote} */ r, /** @type {ReleaseNote | undefined} */ major) {
    const key = `${keyOf(item)}@${r.version}`;
    const isOpen = releasesOpen.has(key);
    const empty = r.blocks.length === 0;
    return h(
      'li',
      { class: 'release' },
      h(
        'button',
        {
          class: 'release-head',
          'aria-expanded': String(isOpen),
          title: r.date ? `Published ${longDate(r.date)}` : undefined,
          onclick: () => {
            if (isOpen) releasesOpen.delete(key);
            else releasesOpen.add(key);
            renderNotes(item);
          },
        },
        svg(GLYPHS.chevron, 'chevron'),
        h('span', { class: 'release-version' }, r.version),
        r === major && h('span', { class: 'pill' }, 'major'),
        r.breaking.count > 0 && h('span', { class: 'pill warn', title: `${r.breaking.count} breaking change${r.breaking.count === 1 ? '' : 's'} in these notes` }, 'breaking'),
        r.title && h('span', { class: 'release-title' }, r.title),
        r.date && h('span', { class: 'release-date' }, shortDate(r.date)),
      ),
      isOpen &&
        h(
          'div',
          { class: 'release-body' },
          ...(empty ? [h('p', { class: 'hint' }, 'No notes for this release.')] : renderBlocks(r.blocks)),
          (r.truncated || empty) && r.url && h('div', { class: 'hint' }, externalLink(empty ? 'Open the release' : 'Read the full notes', r.url)),
        ),
    );
  }

  /** The panel under a selected package: breaking changes of its major version, then the releases up to the one picked. */
  function notesPanel(/** @type {Item} */ item, /** @type {Notes} */ notes) {
    const major = notes.releases.find((r) => r.version === notes.major);
    const nodes = [];
    if (major && major.breaking.count > 0) {
      nodes.push(
        h(
          'div',
          { class: 'breaking' },
          h(
            'div',
            { class: 'notes-title' },
            svg(GLYPHS.warning, 'glyph'),
            h('span', {}, `Breaking changes in ${major.version}`),
            major.date && h('span', { class: 'release-date' }, longDate(major.date)),
          ),
          ...renderBlocks(major.breaking.blocks),
        ),
      );
    } else if (notes.line && notes.lineStart && !major) {
      nodes.push(h('p', { class: 'hint' }, `No release notes found for ${notes.lineStart}, the first ${notes.line}.x release.`));
    } else if (major) {
      nodes.push(h('p', { class: 'hint' }, `No breaking changes are marked in the ${major.version} notes. Open them below to read what changed.`));
    }
    if (major?.guide) {
      nodes.push(h('div', { class: 'guide' }, externalLink('Migration guide', major.guide)));
    }
    if (notes.releases.length) {
      nodes.push(
        h('div', { class: 'notes-title' }, notes.line ? `Releases in ${notes.line}.x up to ${item.version}` : `Releases up to ${item.version}`),
        h('ul', { class: 'releases' }, ...notes.releases.map((r) => releaseEntry(item, r, major))),
      );
    }
    const fromFile = notes.releases.length > 0 && notes.releases.every((r) => r.from === 'file');
    nodes.push(
      h(
        'div',
        { class: 'notes-footer' },
        h('span', {}, `From ${fromFile ? 'the changelog' : 'release notes'} of ${notes.repository}`),
        notes.links.releases && externalLink(notes.more ? 'All releases' : 'Releases', notes.links.releases),
        notes.links.changelog && externalLink('Changelog', notes.links.changelog),
      ),
    );
    return h('div', { class: 'notes' }, ...nodes);
  }

  /** The line under a selected package's version picker: what changed, at a glance, and the toggle for the panel. */
  function notesSummary(/** @type {Item} */ item) {
    if (item.loading || item.error || !item.version) return [];
    const key = keyOf(item);
    const notes = notesByKey.get(notesKey(item));
    const newer = newerLine(item);
    const newerButton =
      newer &&
      h(
        'button',
        {
          class: 'link-button newer',
          title: `Pick ${item.latest}, the latest release, and see what changed`,
          onclick: () => {
            pickVersion(item, item.latest);
            renderSelected();
          },
        },
        `${newer}.x is out`,
      );
    if (notes === undefined || notes === 'loading') {
      return [h('div', { class: 'notes-line pending', 'aria-hidden': 'true' }, h('span', { class: 'skeleton' }))];
    }
    if (notes.error) {
      return [
        h(
          'div',
          { class: 'notes-line' },
          h('span', { class: 'muted', title: notes.error }, 'Release notes unavailable'),
          h(
            'button',
            {
              class: 'link-button',
              onclick: () => {
                notesByKey.delete(notesKey(item));
                requestNotes(item);
                renderNotes(item);
              },
            },
            'Retry',
          ),
          newerButton,
        ),
      ];
    }
    if (!notes.releases.length) {
      return [
        h(
          'div',
          { class: 'notes-line' },
          h(
            'span',
            {
              class: 'muted',
              title: notes.repository
                ? `Nothing about ${item.version} in the releases or changelog of ${notes.repository}`
                : 'The package names no GitHub, GitLab or Codeberg repository to read release notes from',
            },
            'No release notes found',
          ),
          notes.links.releases && externalLink('Releases', notes.links.releases),
          newerButton,
        ),
      ];
    }
    const major = notes.releases.find((r) => r.version === notes.major);
    const breaking = major && major.breaking.count > 0;
    const label = breaking
      ? `Breaking changes in ${major.version}`
      : major
        ? `What changed in ${major.version}`
        : notes.line
          ? `What's new in ${notes.line}.x`
          : 'Release notes';
    const open = notesOpen.has(key);
    const summary = h(
      'div',
      { class: 'notes-line' },
      h(
        'button',
        {
          class: `notes-toggle${breaking ? ' warn' : ''}`,
          'aria-expanded': String(open),
          title: breaking
            ? `${major.breaking.count} breaking change${major.breaking.count === 1 ? '' : 's'} marked in the ${major.version} notes`
            : `Release notes from ${notes.repository}`,
          onclick: () => {
            if (open) {
              notesOpen.delete(key);
            } else {
              notesOpen.add(key);
              // Show the notes of the version picked straight away.
              const first = notes.releases[0];
              if (first && ![...releasesOpen].some((k) => k.startsWith(`${key}@`))) releasesOpen.add(`${key}@${first.version}`);
            }
            renderNotes(item);
          },
        },
        svg(GLYPHS.chevron, 'chevron'),
        breaking && svg(GLYPHS.warning, 'glyph'),
        h('span', {}, label),
      ),
      newerButton,
    );
    return open ? [summary, notesPanel(item, notes)] : [summary];
  }

  function renderNotes(/** @type {Item} */ item) {
    notesSlots.get(keyOf(item))?.replaceChildren(...notesSummary(item));
  }

  /** The bell next to a selected package: DepCart checks watched packages for new versions in the background. */
  function watchButton(/** @type {Item} */ item) {
    if (!watchAvailable) return null;
    const on = watching.has(keyOf(item));
    return h(
      'button',
      {
        class: `icon-button watch${on ? ' on' : ''}`,
        'aria-pressed': String(on),
        'aria-label': `Watch ${item.name} for new versions`,
        title: on
          ? `Watching ${item.name}: DepCart shows a badge when a new version is out. Click to stop watching.`
          : `Watch ${item.name}: DepCart checks for new versions every few hours and shows a badge when one is out`,
        onclick: () => {
          const key = keyOf(item);
          if (watching.has(key)) {
            watching.delete(key);
            vscode.postMessage({ type: 'unwatch', registry: item.registry, name: item.name });
          } else {
            watching.add(key);
            vscode.postMessage({ type: 'watch', registry: item.registry, name: item.name, version: item.latest || undefined });
          }
          renderSelected();
        },
      },
      svg(on ? GLYPHS.bellOn : GLYPHS.bell, 'glyph'),
    );
  }

  /** Opened from the Watched packages view: the package at its new version, with its release notes open. */
  function showPackage(/** @type {{registry: string, name: string, version: string}} */ msg) {
    let item = selected.find((s) => s.registry === msg.registry && s.name === msg.name);
    if (!item) {
      item = { registry: msg.registry, name: msg.name, version: msg.version, versions: [msg.version], prereleases: [], latest: msg.version, loading: true };
      selected.push(item);
    } else {
      item.loading = true; // its version list may be old: load it again, which picks the latest version
    }
    requestVersions(item);
    const key = keyOf(item);
    notesOpen.add(key);
    releasesOpen.add(`${key}@${msg.version}`);
    refresh();
    selectedEl.querySelector(`li[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' });
  }

  function renderSelected() {
    countEl.textContent = selected.length ? String(selected.length) : '';
    clearBtn.hidden = selected.length === 0;
    emptySelectedEl.hidden = selected.length > 0;
    notesSlots.clear();
    selectedEl.replaceChildren(
      ...selected.map((item) => {
        const slot = h('div', { class: 'notes-slot' }, ...notesSummary(item));
        notesSlots.set(keyOf(item), slot);
        const picker = /** @type {HTMLSelectElement} */ (
          h(
            'select',
            {
              'aria-label': `Version of ${item.name}`,
              disabled: item.loading || item.versions.length === 0,
              onchange: (/** @type {Event} */ e) => {
                pickVersion(item, /** @type {HTMLSelectElement} */ (e.target).value);
                renderNotes(item);
              },
            },
            ...versionOptions(item),
          )
        );
        picker.value = item.version;
        return h(
          'li',
          { 'data-key': keyOf(item) },
          h(
            'div',
            { class: 'line' },
            registryIcon(item.registry),
            packageLink(item),
            picker,
            watchButton(item),
            h(
              'button',
              { class: 'icon-button remove', title: 'Remove', 'aria-label': `Remove ${item.name}`, onclick: () => remove(item) },
              svg(GLYPHS.close, 'glyph'),
            ),
          ),
          item.error && h('div', { class: 'desc error' }, `Couldn't load versions: ${item.error}`),
          slot,
        );
      }),
    );
  }

  /** Shown when the program a command runs isn't installed, so Run in terminal won't just fail. */
  function missingNotice(/** @type {Block} */ b) {
    const { program, installName, alternative } = b.missing;
    return h(
      'div',
      { class: 'missing', title: 'Installed it already? Restart VS Code so it picks up the new PATH.' },
      svg(GLYPHS.warning, 'glyph'),
      h('span', {}, `${program} isn't installed`),
      h(
        'button',
        { class: 'link-button', onclick: () => vscode.postMessage({ type: 'openInstallGuide', registry: b.registry, tool: b.tool }) },
        `Install ${installName}`,
      ),
      alternative &&
        h(
          'button',
          { class: 'link-button', onclick: () => vscode.postMessage({ type: 'setTool', registry: b.registry, tool: alternative.id }) },
          `Use ${alternative.label}`,
        ),
    );
  }

  /** @param {{ blocks: Block[], rejected: {name: string, version: string}[], folder?: string, trusted?: boolean }} msg */
  function renderCommands(msg) {
    const nodes = msg.blocks.map((b) => {
      const tools = info(b.registry)?.tools ?? [];
      const isSnippet = b.kind === 'snippet';
      return h(
        'div',
        { class: 'block' },
        h(
          'div',
          { class: 'block-title' },
          registryIcon(b.registry),
          h('span', {}, label(b.registry)),
          h('span', { class: 'count' }, `${b.count} package${b.count === 1 ? '' : 's'}`),
        ),
        tools.length > 1 &&
          h(
            'div',
            { class: 'chips', role: 'group', 'aria-label': `${label(b.registry)} install tool` },
            ...tools.map((t) =>
              h(
                'button',
                {
                  class: 'chip',
                  'aria-pressed': String(t.id === b.tool),
                  onclick: () => t.id !== b.tool && vscode.postMessage({ type: 'setTool', registry: b.registry, tool: t.id }),
                },
                t.label,
              ),
            ),
          ),
        h('pre', { class: isSnippet ? 'snippet' : '' }, b.command),
        b.missing && missingNotice(b),
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn', onclick: () => vscode.postMessage({ type: 'copy', registry: b.registry }) }, 'Copy'),
          !isSnippet &&
            h(
              'button',
              {
                class: 'btn secondary',
                disabled: !msg.folder,
                title: !msg.folder
                  ? 'Open a folder to run commands'
                  : msg.trusted === false
                    ? 'Restricted Mode: trust this folder to run commands here'
                    : `Run in a terminal at ${msg.folder}`,
                onclick: () => vscode.postMessage({ type: 'run', registry: b.registry }),
              },
              'Run in terminal',
            ),
        ),
        h(
          'div',
          { class: 'hint' },
          [
            isSnippet ? 'Paste into your build file' : null,
            b.note,
            !isSnippet && msg.folder && msg.trusted === false ? 'Restricted Mode: copy it, or trust the folder to run it' : null,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
    });
    if (msg.rejected.length) {
      const skipped = msg.rejected.map((r) => `${r.name}@${r.version}`).join(', ');
      nodes.push(h('p', { class: 'error' }, `Skipped (unsafe or invalid name/version): ${skipped}`));
    }
    if (nodes.length === 0) {
      nodes.push(h('p', { class: 'hint' }, 'One command per language appears here as you add packages.'));
    }
    commandsEl.replaceChildren(...nodes);
  }

  function refresh() {
    renderSelected();
    renderResults();
    syncSelection();
  }

  function requestVersions(/** @type {Item} */ item) {
    vscode.postMessage({ type: 'versions', registry: item.registry, name: item.name });
  }

  function add(/** @type {Result} */ r) {
    if (isSelected(r)) return;
    /** @type {Item} */
    const item = {
      registry: r.registry,
      name: r.name,
      version: r.version,
      versions: r.version ? [r.version] : [],
      prereleases: [],
      latest: r.version,
      loading: true,
    };
    selected.push(item);
    requestVersions(item);
    refresh();
  }

  function remove(/** @type {Item} */ item) {
    selected = selected.filter((s) => s !== item);
    refresh();
  }

  function runSearch() {
    clearTimeout(debounce);
    const q = query.trim();
    const requestId = ++currentRequest;
    const targets = activeRegistries();
    resultsByRegistry = {};
    searchErrors = {};
    expanded = new Set();
    folded = new Set();
    aiPending = new Set();
    aiMessage = '';
    for (const key of healthFailed) {
      healthByKey.delete(key);
      healthRequested.delete(key);
    }
    healthFailed.clear();
    pending = new Set(q.length >= 2 ? targets : []);
    if (pending.size) {
      vscode.postMessage({ type: 'search', query: q, registries: targets, requestId });
      armWatchdog(requestId, SEARCH_WATCHDOG_MS);
    }
    renderStatus();
    renderResults();
  }

  askAiBtn.addEventListener('click', () => {
    aiMessage = '';
    vscode.postMessage({ type: 'askAi', query: query.trim(), registries: activeRegistries(), requestId: currentRequest });
  });

  queryInput.addEventListener('input', () => {
    query = queryInput.value;
    persist();
    clearTimeout(debounce);
    debounce = setTimeout(runSearch, 300);
  });
  queryInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runSearch();
  });
  el('developer').addEventListener('click', () => vscode.postMessage({ type: 'openDeveloper' }));
  el('feedback').addEventListener('click', () => vscode.postMessage({ type: 'openFeedback' }));
  clearBtn.addEventListener('click', () => {
    selected = [];
    refresh();
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'init':
        registries = msg.registries;
        detected = msg.detected;
        aiAvailable = msg.ai;
        watchAvailable = !!msg.watch;
        if (chosen) chosen = chosen.filter((id) => info(id));
        renderToggles();
        renderSelected();
        renderStatus();
        selected.filter((s) => s.loading).forEach(requestVersions);
        selected.forEach(requestNotes);
        syncSelection();
        if (query.trim()) runSearch();
        break;
      case 'searchResults':
        if (msg.requestId !== currentRequest) return;
        resultsByRegistry[msg.registry] = msg.results;
        if (msg.error) searchErrors[msg.registry] = msg.error;
        else delete searchErrors[msg.registry];
        pending.delete(msg.registry);
        renderStatus();
        renderResults();
        break;
      case 'health':
        for (const [name, health] of Object.entries(msg.health)) healthByKey.set(keyOf({ registry: msg.registry, name }), health);
        for (const name of msg.failed ?? []) {
          const key = keyOf({ registry: msg.registry, name });
          healthByKey.set(key, null);
          healthFailed.add(key);
        }
        renderResults();
        break;
      case 'focusSearch':
        queryInput.focus();
        queryInput.select();
        break;
      case 'aiAvailability':
        aiAvailable = msg.available;
        renderStatus();
        break;
      case 'aiStarted':
        if (msg.requestId !== currentRequest) return;
        aiPending = new Set(msg.registries);
        aiMessage = '';
        armWatchdog(msg.requestId, AI_WATCHDOG_MS);
        renderStatus();
        break;
      case 'aiResults': {
        if (msg.requestId !== currentRequest) return;
        aiPending = new Set();
        let added = 0;
        for (const r of msg.results) {
          const list = (resultsByRegistry[r.registry] ??= []);
          if (!list.some((x) => x.name.toLowerCase() === r.name.toLowerCase())) {
            list.push(r);
            added++;
          }
        }
        if (msg.error) aiMessage = msg.requested ? `AI: ${msg.error}` : '';
        else if (msg.requested && added === 0) aiMessage = 'AI found no other matching packages';
        renderStatus();
        renderResults();
        break;
      }
      case 'versions': {
        const item = selected.find((s) => s.registry === msg.registry && s.name === msg.name);
        if (!item) return;
        item.loading = false;
        if (msg.error) {
          item.error = msg.error;
        } else {
          item.error = undefined;
          item.versions = msg.versions;
          item.prereleases = msg.prereleases;
          item.lines = Array.isArray(msg.lines) ? msg.lines : undefined;
          item.latest = msg.latest;
          item.version = msg.latest;
          requestNotes(item);
        }
        renderSelected();
        syncSelection();
        break;
      }
      case 'changelog': {
        notesByKey.set(`${msg.registry}:${msg.name}@${msg.version}`, msg);
        const item = selected.find((s) => s.registry === msg.registry && s.name === msg.name && s.version === msg.version);
        if (item) renderNotes(item);
        break;
      }
      case 'commands':
        renderCommands(msg);
        break;
      case 'watching':
        watching = new Set(msg.keys);
        renderSelected();
        break;
      case 'showPackage':
        showPackage(msg);
        break;
    }
  });

  queryInput.value = query;
  vscode.postMessage({ type: 'ready' });
})();
