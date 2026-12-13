import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VersionList } from '../registries/types';
import { isMajorUpdate, isNewer, LAST_CHECK_KEY, MAX_WATCHED, WATCHED_KEY, WatchList, type Store } from '../watch/watchList';

const signal = new AbortController().signal;

function store(initial: Record<string, unknown> = {}): Store & { data: Map<string, unknown> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: <T>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => void data.set(key, value),
  };
}

const list = (latest: string, ...older: string[]): VersionList => ({ versions: [latest, ...older], prereleases: [], latest });

/** A registry stand-in: latest version per package; a missing package fails like a network error. */
function registry(latest: Record<string, string>) {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (reg: string, name: string) => {
      calls.push(`${reg}:${name}`);
      const v = latest[`${reg}:${name}`];
      if (!v) {
        throw new Error('fetch failed');
      }
      return list(v);
    },
  };
}

test('newer and major: compared as versions, 0.x minors count as major', () => {
  assert.equal(isNewer('4.2.0', '4.1.9'), true);
  assert.equal(isNewer('4.1.9', '4.2.0'), false);
  assert.equal(isNewer('4.1.0', '4.1.0'), false);
  assert.equal(isNewer('v1.11.0', 'v1.10.0'), true);
  assert.equal(isNewer('33.5.0-jre', '33.4.0-jre'), true);
  assert.equal(isNewer('weird-b', 'weird-a'), true, 'versions that cannot be compared count as new when they differ');
  assert.equal(isMajorUpdate('18.3.1', '19.0.0'), true);
  assert.equal(isMajorUpdate('4.1.0', '4.3.0'), false);
  assert.equal(isMajorUpdate('0.4.2', '0.5.0'), true);
  assert.equal(isMajorUpdate('2024.1', '2025.1'), false, 'calendar versions have no major version');
});

test('watching starts from the latest version now, so only later releases count', async () => {
  const r = registry({ 'npm:zod': '4.1.12' });
  const watched = new WatchList(store(), r.fetch, () => 1000);
  const entry = await watched.watch('npm', 'zod', '3.0.0', signal);
  assert.equal(entry.seen, '4.1.12', 'the registry answer wins over the version the sidebar had');
  assert.deepEqual(watched.keys(), ['npm:zod']);
  assert.equal(watched.has('npm', 'zod'), true);
  assert.deepEqual(watched.updates(), []);
  // Watching again changes nothing.
  await watched.watch('npm', 'zod', undefined, signal);
  assert.equal(watched.all().length, 1);
});

test('offline: the version the sidebar already has is used, and nothing else', async () => {
  const watched = new WatchList(store(), registry({}).fetch);
  const entry = await watched.watch('npm', 'zod', '4.1.12', signal);
  assert.equal(entry.seen, '4.1.12');
  await assert.rejects(() => watched.watch('npm', 'react', undefined, signal), /couldn't read the versions of react/);
  await assert.rejects(() => watched.watch('npm', 'react', '1.0.0; rm -rf /', signal), /couldn't read the versions/);
  assert.deepEqual(watched.keys(), ['npm:zod']);
});

test('unsafe names and unknown registries are never watched', async () => {
  const r = registry({ 'npm:zod': '1.0.0' });
  const watched = new WatchList(store(), r.fetch);
  await assert.rejects(() => watched.watch('npm', '--global evil', '1.0.0', signal), /invalid package name/);
  await assert.rejects(() => watched.watch('nope', 'zod', '1.0.0', signal), /invalid package name/);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(watched.all(), []);
});

test('a check finds new versions; major updates come first', async () => {
  const s = store({
    [WATCHED_KEY]: [
      { registry: 'npm', name: 'zod', seen: '4.1.0' },
      { registry: 'npm', name: 'react', seen: '18.3.1' },
      { registry: 'pypi', name: 'requests', seen: '2.32.3' },
    ],
  });
  const r = registry({ 'npm:zod': '4.3.0', 'npm:react': '19.0.0', 'pypi:requests': '2.32.3' });
  const watched = new WatchList(s, r.fetch, () => 5000);
  const result = await watched.check(signal);
  assert.deepEqual(result, { checked: 3, failed: 0, updates: 2 });
  assert.deepEqual(
    watched.updates().map((u) => [u.name, u.seen, u.latest, u.major]),
    [
      ['react', '18.3.1', '19.0.0', true],
      ['zod', '4.1.0', '4.3.0', false],
    ],
  );
  assert.equal(watched.all().find((w) => w.name === 'requests')?.checked, 5000);
  assert.equal(watched.all().find((w) => w.name === 'requests')?.latest, undefined);
});

test('seen: one update or all of them; the next check only reports newer releases', async () => {
  const s = store({
    [WATCHED_KEY]: [
      { registry: 'npm', name: 'zod', seen: '4.1.0', latest: '4.3.0' },
      { registry: 'npm', name: 'react', seen: '18.3.1', latest: '19.0.0' },
    ],
  });
  const r = registry({ 'npm:zod': '4.3.0', 'npm:react': '19.0.0' });
  const watched = new WatchList(s, r.fetch);
  await watched.markSeen('npm', 'zod');
  assert.deepEqual(watched.updates().map((u) => u.name), ['react']);
  assert.equal(watched.all().find((w) => w.name === 'zod')?.seen, '4.3.0');
  await watched.markAllSeen();
  assert.deepEqual(watched.updates(), []);
  await watched.check(signal);
  assert.deepEqual(watched.updates(), [], 'versions already seen are not new again');
});

test('a failed check keeps what was found before and says why', async () => {
  const s = store({ [WATCHED_KEY]: [{ registry: 'npm', name: 'zod', seen: '4.1.0', latest: '4.3.0', checked: 1 }] });
  const watched = new WatchList(s, registry({}).fetch, () => 9);
  const result = await watched.check(signal);
  assert.deepEqual(result, { checked: 0, failed: 1, updates: 1 });
  const [zod] = watched.all();
  assert.equal(zod.latest, '4.3.0');
  assert.equal(zod.checked, 1);
  assert.equal(zod.error, 'fetch failed');
});

test('packages removed or added while a check runs are left as they are', async () => {
  const s = store({
    [WATCHED_KEY]: [
      { registry: 'npm', name: 'zod', seen: '4.1.0' },
      { registry: 'npm', name: 'react', seen: '18.3.1' },
    ],
  });
  let watched: WatchList;
  const fetch = async (reg: string, name: string) => {
    if (name === 'zod') {
      // Meanwhile, in the sidebar: react is no longer watched and next is.
      await watched.unwatch('npm', 'react');
      await watched.watch('npm', 'next', undefined, signal);
    }
    return list(name === 'zod' ? '4.2.0' : name === 'next' ? '15.0.0' : '19.0.0');
  };
  watched = new WatchList(s, fetch);
  await watched.check(signal);
  assert.deepEqual(
    watched.all().map((w) => [w.name, w.latest]),
    [
      ['zod', '4.2.0'],
      ['next', undefined],
    ],
  );
});

test('an older copy of the list handed back late is ignored; a newer one from another window is not', async () => {
  const s = store();
  const watched = new WatchList(s, registry({ 'npm:zod': '4.1.0', 'npm:react': '19.0.0' }).fetch);
  await watched.watch('npm', 'zod', undefined, signal);
  const old = s.data.get(WATCHED_KEY);
  await watched.watch('npm', 'react', undefined, signal);
  await watched.unwatch('npm', 'zod');
  s.data.set(WATCHED_KEY, old); // VS Code echoes an earlier save
  assert.deepEqual(watched.keys(), ['npm:react']);
  // Another window saves after this one: its revision is higher, so it wins.
  const other = new WatchList(s, registry({ 'npm:hono': '4.0.0' }).fetch);
  s.data.set(WATCHED_KEY, { rev: 10, list: [{ registry: 'npm', name: 'hono', seen: '4.0.0' }] });
  assert.deepEqual(other.keys(), ['npm:hono']);
  assert.deepEqual(watched.keys(), ['npm:hono']);
  await watched.watch('npm', 'zod', undefined, signal);
  assert.deepEqual((s.data.get(WATCHED_KEY) as { rev: number }).rev, 11);
});

test('a registry that goes back (an unpublished release) is not an update', async () => {
  const s = store({ [WATCHED_KEY]: [{ registry: 'npm', name: 'zod', seen: '4.3.0' }] });
  const watched = new WatchList(s, registry({ 'npm:zod': '4.2.0' }).fetch);
  await watched.check(signal);
  assert.deepEqual(watched.updates(), []);
});

test('the stored list is read defensively (older DepCart, other machine, hand edits)', () => {
  const s = store({
    [WATCHED_KEY]: [
      { registry: 'npm', name: 'zod', seen: '4.1.0', latest: '4.0.0' }, // "latest" older than seen: dropped
      { registry: 'npm', name: 'zod', seen: '9.9.9' }, // duplicate
      { registry: 'npm', name: '$(rm -rf)', seen: '1.0.0' },
      { registry: 'mystery', name: 'x', seen: '1.0.0' },
      { registry: 'pypi', name: 'requests' }, // no version
      null,
      'zod',
    ],
    [LAST_CHECK_KEY]: 'yesterday',
  });
  const watched = new WatchList(s);
  assert.deepEqual(watched.all(), [{ registry: 'npm', name: 'zod', seen: '4.1.0', latest: undefined, checked: undefined, error: undefined }]);
  assert.equal(watched.lastCheck(), 0);
  assert.deepEqual(new WatchList(store({ [WATCHED_KEY]: { not: 'a list' } })).all(), []);
});

test(`at most ${MAX_WATCHED} packages`, async () => {
  const many = Array.from({ length: MAX_WATCHED }, (_, i) => ({ registry: 'npm', name: `pkg${i}`, seen: '1.0.0' }));
  const watched = new WatchList(store({ [WATCHED_KEY]: many }), registry({ 'npm:zod': '4.1.0' }).fetch);
  await assert.rejects(() => watched.watch('npm', 'zod', undefined, signal), /up to 100 packages/);
  assert.equal(watched.all().length, MAX_WATCHED);
});

test('checks run a few at a time and stop when cancelled', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ registry: 'npm', name: `pkg${i}`, seen: '1.0.0' }));
  let running = 0;
  let peak = 0;
  const controller = new AbortController();
  let calls = 0;
  const fetch = async () => {
    calls++;
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (calls === 6) {
      controller.abort();
    }
    return list('2.0.0');
  };
  const watched = new WatchList(store({ [WATCHED_KEY]: many }), fetch);
  await watched.check(controller.signal);
  assert.ok(peak <= 4, `at most 4 at once, saw ${peak}`);
  assert.ok(calls < 12, `stopped after cancelling, made ${calls} calls`);
});
