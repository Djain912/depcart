import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangelogLookup, migrationGuide, type ChangelogFetch } from '../changelog';
import { breakingChanges, parseMarkdown, plainText, safeHref, type Block } from '../changelog/markdown';
import { goModuleRepository, headingVersion, matchTag, parseRepository, rawFileUrl, splitChangelog, tagNames, type RepoRef } from '../changelog/sources';
import { compareLoose, lineOf, startsLine, versionId, versionShape } from '../changelog/versions';
import { registryFor } from '../registries';

const npm = registryFor('npm')!;
const go = registryFor('go')!;
const signal = new AbortController().signal;

// ---------- Versions ----------

test('every spelling of a version gets the same id', () => {
  assert.equal(versionId('v2.0'), versionId('2.0.0'));
  assert.equal(versionId('4.0.0+build.5'), versionId('4.0.0'));
  assert.equal(versionId('4.0.0-beta.1'), versionId('4.0.0b1'));
  assert.equal(versionId('1.0.0-RC.2'), versionId('1.0.0rc2'));
  assert.equal(versionId('1.0.0.Final'), versionId('1.0.0'));
  assert.notEqual(versionId('4.0.1'), versionId('4.0.0'));
  assert.equal(versionId('not a version'), undefined);
});

test('the major line: the major number, 0.minor for 0.x, nothing for calendar versions', () => {
  assert.equal(lineOf('4.1.12'), '4');
  assert.equal(lineOf('v1.10.0'), '1');
  assert.equal(lineOf('0.9.2'), '0.9');
  assert.equal(lineOf('33.4.0-jre'), '33');
  assert.equal(lineOf('2025.8.3'), undefined);
  assert.ok(startsLine('4.0.0', '4') && startsLine('v4.0', '4') && startsLine('4.0.0-rc.1', '4'));
  assert.ok(startsLine('0.9.0', '0.9') && !startsLine('0.9.1', '0.9') && !startsLine('4.0.1', '4'));
});

test('pre-releases are recognized across registries, release suffixes are not', () => {
  for (const v of ['4.0.0-beta', '1.0.0-rc.1', '2.0.0b1', '1.0.dev3', '8.0.0.beta1', '1.0.0-M1', 'v0.0.0-20240101120000-abcdef123456']) {
    assert.equal(versionShape(v)?.prerelease, true, v);
  }
  for (const v of ['33.3.1-jre', '1.0.post1', '7.2.1.1', '1.0.0.Final']) {
    assert.equal(versionShape(v)?.prerelease, false, v);
  }
});

test('versions order by number, pre-releases before their release', () => {
  const sorted = ['4.0.0', '4.0.0-rc.1', '3.25.76', '4.0.0-beta', '4.1.0', '4.0.10', '4.0.9'].sort(compareLoose);
  assert.deepEqual(sorted, ['3.25.76', '4.0.0-beta', '4.0.0-rc.1', '4.0.0', '4.0.9', '4.0.10', '4.1.0']);
});

// ---------- Repositories and tags ----------

test('repository URLs in every common form', () => {
  const zod = { host: 'github.com', owner: 'colinhacks', repo: 'zod' };
  assert.deepEqual(parseRepository('https://github.com/colinhacks/zod'), zod);
  assert.deepEqual(parseRepository('git+https://github.com/colinhacks/zod.git'), zod);
  assert.deepEqual(parseRepository('git@github.com:colinhacks/zod.git'), zod);
  assert.deepEqual(parseRepository('git://github.com/colinhacks/zod.git'), zod);
  assert.deepEqual(parseRepository('https://www.github.com/colinhacks/zod/'), zod);
  assert.deepEqual(parseRepository('https://github.com/TanStack/query.git', 'packages/react-query'), {
    host: 'github.com',
    owner: 'TanStack',
    repo: 'query',
    directory: 'packages/react-query',
  });
  assert.equal(parseRepository('https://github.com/o/r/tree/main/packages/x')?.directory, 'packages/x');
  assert.equal(parseRepository('https://gitlab.com/o/r/-/tree/main/sub')?.directory, 'sub');
});

test('repository URLs that are unknown hosts or unsafe are refused', () => {
  assert.equal(parseRepository('https://example.com/o/r'), undefined);
  assert.equal(parseRepository('javascript:alert(1)'), undefined);
  assert.equal(parseRepository('https://github.com/o'), undefined);
  assert.equal(parseRepository('https://github.com/o/r', '../../etc')?.directory, undefined);
  assert.equal(parseRepository(42), undefined);
});

test('Go modules name their repository and sub-module folder, without the /vN suffix', () => {
  assert.deepEqual(goModuleRepository('github.com/gin-gonic/gin'), { host: 'github.com', owner: 'gin-gonic', repo: 'gin' });
  assert.deepEqual(goModuleRepository('github.com/go-chi/chi/v5'), { host: 'github.com', owner: 'go-chi', repo: 'chi' });
  assert.equal(goModuleRepository('github.com/aws/aws-sdk-go-v2/service/s3')?.directory, 'service/s3');
  assert.equal(goModuleRepository('golang.org/x/sync'), undefined);
});

test('release tags: plain, generic and named ones; other packages of a monorepo are left out', () => {
  const ref: RepoRef = { host: 'github.com', owner: 'TanStack', repo: 'query', directory: 'packages/react-query' };
  const names = tagNames(npm, '@tanstack/react-query', ref);
  assert.deepEqual(matchTag('v4.0.0', names), { version: '4.0.0', named: false, template: 'v' });
  assert.deepEqual(matchTag('4.0.0-beta.1', names), { version: '4.0.0-beta.1', named: false, template: '' });
  assert.equal(matchTag('release-2.1.0', names)?.version, '2.1.0');
  assert.deepEqual(matchTag('@tanstack/react-query@5.90.2', names), { version: '5.90.2', named: true, template: '@tanstack/react-query@' });
  assert.equal(matchTag('react-query-v5.1.0', names)?.named, true);
  assert.equal(matchTag('@tanstack/query-core@5.90.2', names), undefined);
  assert.equal(matchTag('release-2026-12-06-1028', names), undefined);
  assert.equal(matchTag('nightly', names), undefined);
  const s3 = goModuleRepository('github.com/aws/aws-sdk-go-v2/service/s3');
  assert.equal(matchTag('service/s3/v1.60.0', tagNames(go, 'github.com/aws/aws-sdk-go-v2/service/s3', s3))?.named, true);
});

test('raw changelog URLs per host, with each path segment encoded', () => {
  const r: RepoRef = { host: 'github.com', owner: 'o', repo: 'r' };
  assert.equal(rawFileUrl(r, 'main', 'docs/CHANGELOG.md'), 'https://raw.githubusercontent.com/o/r/main/docs/CHANGELOG.md');
  assert.equal(rawFileUrl({ ...r, host: 'gitlab.com' }, 'main', 'CHANGELOG.md'), 'https://gitlab.com/o/r/-/raw/main/CHANGELOG.md');
  assert.equal(rawFileUrl({ ...r, host: 'codeberg.org' }, 'main', 'CHANGES.md'), 'https://codeberg.org/o/r/raw/branch/main/CHANGES.md');
});

// ---------- Changelog files ----------

test('changelog headings: Keep a Changelog, pydantic, changesets, named; not "Python 3.8 support"', () => {
  assert.equal(headingVersion('[4.6.10] - 2026-11-24'), '4.6.10');
  assert.equal(headingVersion('[4.0.0](https://github.com/o/r/compare/v3.0.0...v4.0.0) (2025-01-01)'), '4.0.0');
  assert.equal(headingVersion('v2.14.4 (2026-11-19)'), '2.14.4');
  assert.equal(headingVersion('5.0.0'), '5.0.0');
  assert.equal(headingVersion('Version 3.0.0'), '3.0.0');
  assert.equal(headingVersion('zod 4.0.0'), '4.0.0');
  assert.equal(headingVersion('@tanstack/react-query@5.0.0'), '5.0.0');
  assert.equal(headingVersion('1.2.0b1 (2024-02-02)'), '1.2.0b1');
  assert.equal(headingVersion('Python 3.8 support dropped'), undefined);
  assert.equal(headingVersion('Unreleased'), undefined);
  assert.equal(headingVersion('2025-01-01'), undefined);
});

test('a Markdown changelog splits into one section per version; "Unreleased" ends the one before', () => {
  const sections = splitChangelog(
    [
      '# Change Log',
      '',
      '## [Unreleased] - ReleaseDate',
      '',
      '- not out yet',
      '',
      '## [4.0.0] - 2022-09-28',
      '',
      '### Breaking Changes',
      '',
      '- Removed `Arg::takes_value`',
      '',
      '```',
      '## 9.9.9 inside a code block',
      '```',
      '',
      '## [3.2.0] - 2022-06-13',
      '',
      '### Features',
      '- Something new',
    ].join('\n'),
  );
  assert.deepEqual(
    sections.map((s) => [s.version, s.date]),
    [
      ['4.0.0', '2022-09-28'],
      ['3.2.0', '2022-06-13'],
    ],
  );
  assert.match(sections[0].body, /### Breaking Changes/);
  assert.match(sections[0].body, /## 9\.9\.9 inside a code block/);
  assert.doesNotMatch(sections[0].body, /Something new/);
});

test('a reStructuredText changelog splits too', () => {
  const sections = splitChangelog(['Changelog', '=========', '', '3.0.0 (2023-09-30)', '------------------', '', '- Drop Python 3.7.', '', '2.3.3', '-----', '', '- Fix.'].join('\n'));
  assert.deepEqual(
    sections.map((s) => [s.version, s.body]),
    [
      ['3.0.0', '- Drop Python 3.7.'],
      ['2.3.3', '- Fix.'],
    ],
  );
});

// ---------- Markdown ----------

test('release notes become plain-text blocks: headings, nested lists, code, links', () => {
  const { blocks } = parseMarkdown(
    ['## What\'s Changed', '', '* Add `z.codec()` by @colinhacks in https://github.com/colinhacks/zod/pull/1', '  * nested **detail**', '', '```ts', 'const a = 1;', '```', '', 'See [the docs](https://zod.dev).'].join('\n'),
  );
  assert.deepEqual(blocks[0], { kind: 'heading', level: 2, content: [{ text: "What's Changed" }] });
  assert.equal(blocks[1].kind, 'list');
  const list = blocks[1] as Extract<Block, { kind: 'list' }>;
  assert.deepEqual(list.items[0].content, [
    { text: 'Add ' },
    { text: 'z.codec()', code: true },
    { text: ' by @colinhacks in ' },
    { text: 'https://github.com/colinhacks/zod/pull/1', href: 'https://github.com/colinhacks/zod/pull/1' },
  ]);
  assert.deepEqual(list.items[1], { depth: 1, content: [{ text: 'nested ' }, { text: 'detail', strong: true }] });
  assert.deepEqual(blocks[2], { kind: 'code', text: 'const a = 1;' });
  assert.deepEqual(blocks[3], { kind: 'paragraph', content: [{ text: 'See ' }, { text: 'the docs', href: 'https://zod.dev/' }, { text: '.' }] });
});

test('HTML in release notes is reduced to its text; only http(s) links survive', () => {
  const { blocks } = parseMarkdown(
    [
      '<details><summary>Details</summary>',
      '<script>alert(1)</script> <img src=x onerror=alert(1)> hello<br>world',
      '[click](javascript:alert(1)) [data](data:text/html,hi) ![logo](https://x/y.png)',
      '<!-- hidden -->',
    ].join('\n'),
  );
  const text = blocks.map((b) => (b.kind === 'paragraph' ? plainText(b.content) : '')).join(' ');
  assert.doesNotMatch(text, /<|onerror/);
  assert.match(text, /hello world/);
  const parts = blocks.flatMap((b) => (b.kind === 'paragraph' ? b.content : []));
  assert.ok(parts.every((p) => !p.href), 'no link from javascript:, data: or images');
  assert.match(text, /hello world click data logo/, 'link texts and image alt text stay, as text');
  assert.equal(safeHref('javascript:alert(1)'), undefined);
  assert.equal(safeHref('https://zod.dev/v4'), 'https://zod.dev/v4');
});

test('long notes are cut at the size limit and say so', () => {
  const long = Array.from({ length: 200 }, (_, i) => `- change number ${i} with some text`).join('\n');
  const parsed = parseMarkdown(`para\n\n${long}\n\nend`, 100);
  assert.equal(parsed.truncated, true);
  assert.ok(parsed.blocks.length >= 1);
});

// ---------- Breaking changes ----------

const items = (b: Block[]) => b.flatMap((x) => (x.kind === 'list' ? x.items.map((i) => plainText(i.content)) : x.kind === 'heading' ? [] : [x.kind === 'code' ? x.text : plainText(x.content)]));

test('breaking changes: everything under a breaking heading, until the next heading at that level', () => {
  const { blocks } = parseMarkdown(
    ['## 4.0.0', '### ⚠️ Breaking Changes', '- Removed `foo`', '- Renamed bar', '#### Migration', 'Do this.', '### Features', '- New thing'].join('\n'),
  );
  const breaking = breakingChanges(blocks);
  assert.deepEqual(items(breaking.blocks), ['Removed foo', 'Renamed bar', 'Do this.']);
  assert.equal(breaking.count, 3);
});

test('breaking changes: "Major Changes" (changesets) and "Backwards incompatible changes" (Django) count', () => {
  assert.equal(breakingChanges(parseMarkdown('### Major Changes\n\n- drop Node 16').blocks).count, 1);
  assert.equal(breakingChanges(parseMarkdown('Backwards incompatible changes in 5.0\n-----\n\nSomething changed.').blocks).count, 1);
});

test('breaking changes: single marked lines anywhere, without false alarms', () => {
  const { blocks } = parseMarkdown(
    [
      '### Core Changes',
      '- BREAKING CHANGE: remove deprecated analyticsId',
      '- [Breaking] Disable automatic fetch caching: #66004',
      '- [Breaking] Disable automatic fetch caching: #66004',
      '- breaking: remove `geo` and `ip` from `NextRequest`',
      '- feat(api)!: new signature',
      '- 💥 Use custom warning',
      '- Fix flying-shuttle full mode breaking instrumentation',
      '- Add a non-breaking option',
    ].join('\n'),
  );
  const breaking = breakingChanges(blocks);
  assert.deepEqual(items(breaking.blocks), [
    'BREAKING CHANGE: remove deprecated analyticsId',
    '[Breaking] Disable automatic fetch caching: #66004',
    'breaking: remove geo and ip from NextRequest',
    'feat(api)!: new signature',
    '💥 Use custom warning',
  ]);
});

test('a migration guide link is picked out, but not a pull request', () => {
  const guide = (md: string) => migrationGuide(parseMarkdown(md).blocks);
  assert.equal(guide('Read the migration guide here: https://tanstack.com/query/v5/docs/react/guides/migrating-to-v5'), 'https://tanstack.com/query/v5/docs/react/guides/migrating-to-v5');
  assert.equal(guide('See https://rust-random.github.io/book/update-0.9.html'), 'https://rust-random.github.io/book/update-0.9.html');
  assert.equal(guide('- Upgrade rand_core in https://github.com/rust-random/rand/pull/1439'), undefined);
});

// ---------- The lookup ----------

const API = 'https://repos.ecosyste.ms/api/v1/hosts/GitHub/repositories/o%2Fr/releases';

function release(tag: string, body: string, published_at = '2025-01-01T00:00:00Z', extra = {}) {
  return { tag_name: tag, name: '', body, published_at, draft: false, prerelease: false, ...extra };
}

/** A fake network: JSON by URL prefix, files by URL; records every request. */
function fakeFetch(json: Record<string, unknown>, files: Record<string, string> = {}) {
  const requests: string[] = [];
  const fetch: ChangelogFetch = {
    async json(url) {
      requests.push(url);
      const key = Object.keys(json).find((k) => url === k || url.startsWith(`${k}?`));
      return key ? json[key] : undefined;
    },
    async text(url) {
      requests.push(url);
      return files[url];
    },
  };
  return { fetch, requests };
}

const REPO_RECORD = { full_name: 'o/r', default_branch: 'main', releases_url: API, metadata: { files: { changelog: 'CHANGELOG.md' } } };
const LOOKUP = 'https://repos.ecosyste.ms/api/v1/repositories/lookup';
const at = (ref: RepoRef) => async () => ref;
const repo: RepoRef = { host: 'github.com', owner: 'o', repo: 'r' };

test('breaking changes of the major, and the releases of that major up to the version picked', async () => {
  const { fetch } = fakeFetch({
    [LOOKUP]: REPO_RECORD,
    [API]: [
      release('v5.0.0', '- 5'),
      release('v4.2.0', '- feature', '2024-06-01T00:00:00Z'),
      release('v4.1.0', '- other', '2024-05-01T00:00:00Z'),
      release('v4.1.0-rc.1', '- rc', '2024-04-20T00:00:00Z'),
      release('v4.0.0', '## Breaking changes\n- Removed `old()`\n\nRead the [migration guide](https://example.dev/migrating-to-v4).', '2024-01-01T00:00:00Z'),
      release('v3.9.0', '- three', '2023-01-01T00:00:00Z'),
    ],
  });
  const lookup = new ChangelogLookup(fetch, at(repo));
  const notes = await lookup.get(npm, 'pkg', '4.2.0', signal);
  assert.equal(notes.repository, 'github.com/o/r');
  assert.equal(notes.line, '4');
  assert.equal(notes.major, '4.0.0');
  assert.deepEqual(
    notes.releases.map((r) => r.version),
    ['4.2.0', '4.1.0', '4.0.0'],
  );
  const major = notes.releases.find((r) => r.version === '4.0.0')!;
  assert.equal(major.breaking.count, 2, 'the removal and the paragraph under the heading');
  assert.equal(major.guide, 'https://example.dev/migrating-to-v4');
  assert.equal(major.url, 'https://github.com/o/r/releases/tag/v4.0.0');
  assert.equal(notes.links.releases, 'https://github.com/o/r/releases');
});

test('no notes for x.0.0: its newest pre-release stands in, and the changelog file is tried', async () => {
  const { fetch, requests } = fakeFetch({
    [LOOKUP]: { ...REPO_RECORD, metadata: { files: { changelog: null } } },
    [API]: [release('v4.0.1', '- fix'), release('v4.0.0-beta', '## Breaking\n- big rewrite'), release('v3.25.0', '- old')],
  });
  const notes = await new ChangelogLookup(fetch, at(repo)).get(npm, 'zod', '4.0.1', signal);
  assert.equal(notes.major, '4.0.0-beta');
  assert.deepEqual(
    notes.releases.map((r) => r.version),
    ['4.0.1', '4.0.0-beta'],
  );
  assert.ok(!requests.some((u) => u.includes('raw.githubusercontent.com/o/r/main/CHANGELOG.md')), 'no root changelog is known, none is guessed');
});

test('a project without releases: its changelog file has the notes', async () => {
  const file = '# Changelog\n\n## 2.1.0\n\n- Added x\n\n## 2.0.0 (2024-03-01)\n\n### BREAKING CHANGES\n\n- Dropped y\n\n## 1.0.0\n\n- First\n';
  const { fetch } = fakeFetch({ [LOOKUP]: REPO_RECORD, [API]: [] }, { 'https://raw.githubusercontent.com/o/r/main/CHANGELOG.md': file });
  const notes = await new ChangelogLookup(fetch, at(repo)).get(npm, 'pkg', '2.1.0', signal);
  assert.equal(notes.major, '2.0.0');
  assert.deepEqual(
    notes.releases.map((r) => [r.version, r.from, r.breaking.count]),
    [
      ['2.1.0', 'file', 0],
      ['2.0.0', 'file', 1],
    ],
  );
  assert.equal(notes.releases[1].date, '2024-03-01');
  assert.equal(notes.links.changelog, 'https://github.com/o/r/blob/main/CHANGELOG.md');
});

test('monorepo: only this package\'s tags, plus the repository-wide release that started the major', async () => {
  const ref: RepoRef = { host: 'github.com', owner: 'o', repo: 'r', directory: 'packages/react-query' };
  const { fetch } = fakeFetch({
    [LOOKUP]: REPO_RECORD,
    [API]: [
      release('@tanstack/react-query@5.1.0', '- react fix'),
      release('@tanstack/query-core@5.1.0', '- core fix'),
      release('@tanstack/react-query@5.0.1', '- another'),
      release('v5.0.0', 'Read the migration guide here: https://tanstack.com/query/v5/docs/react/guides/migrating-to-v5'),
    ],
  });
  const notes = await new ChangelogLookup(fetch, at(ref)).get(npm, '@tanstack/react-query', '5.1.0', signal);
  assert.deepEqual(
    notes.releases.map((r) => r.version),
    ['5.1.0', '5.0.1', '5.0.0'],
  );
  assert.equal(notes.major, '5.0.0');
  assert.equal(plainText((notes.releases[0].blocks[0] as Extract<Block, { kind: 'list' }>).items[0].content), 'react fix');
});

test('releases beyond the pages read are looked up by tag, spelled like the package\'s other tags', async () => {
  const page = Array.from({ length: 100 }, (_, i) => release(`v9.${99 - i}.0`, '- nine'));
  const { fetch, requests } = fakeFetch({
    [LOOKUP]: REPO_RECORD,
    [API]: page,
    [`${API}/v8.3.0`]: release('v8.3.0', '- picked'),
    [`${API}/v8.0.0`]: release('v8.0.0', '## Breaking changes\n- eight'),
  });
  const notes = await new ChangelogLookup(fetch, at(repo)).get(npm, 'pkg', '8.3.0', signal);
  assert.deepEqual(
    notes.releases.map((r) => r.version),
    ['8.3.0', '8.0.0'],
  );
  assert.equal(notes.more, true);
  assert.equal(requests.filter((u) => u.startsWith(`${API}?`)).length, 3, 'three pages at most');
});

test('answers are remembered; an unknown package has no repository; odd API links are never followed', async () => {
  const { fetch, requests } = fakeFetch({
    [LOOKUP]: { ...REPO_RECORD, releases_url: 'https://evil.example/releases' },
  });
  const lookup = new ChangelogLookup(fetch, at(repo));
  const first = await lookup.get(npm, 'pkg', '1.0.0', signal);
  const count = requests.length;
  await lookup.get(npm, 'pkg', '1.0.0', signal);
  assert.equal(requests.length, count, 'the second lookup made no requests');
  assert.ok(!requests.some((u) => u.includes('evil.example')));
  assert.deepEqual(first.releases, []);
  const none = await new ChangelogLookup(fetch, async () => undefined).get(npm, 'nothing', '1.0.0', signal);
  assert.equal(none.repository, undefined);
  assert.deepEqual(none.releases, []);
});

test('failed lookups are not remembered', async () => {
  let fail = true;
  const fetch: ChangelogFetch = {
    async json(url) {
      if (fail) {
        throw new Error('offline');
      }
      return url.startsWith(LOOKUP) ? REPO_RECORD : [release('v1.0.0', '- one')];
    },
    async text() {
      return undefined;
    },
  };
  const lookup = new ChangelogLookup(fetch, at(repo));
  await assert.rejects(lookup.get(npm, 'pkg', '1.0.0', signal));
  fail = false;
  const notes = await lookup.get(npm, 'pkg', '1.0.0', signal);
  assert.equal(notes.releases[0]?.version, '1.0.0');
});
