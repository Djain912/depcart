import { HttpError, request } from '../registries/http';
import { ecosystemsRecord } from '../registries/ecosystems';
import type { Registry } from '../registries/types';
import { breakingChanges, limitBlocks, parseMarkdown, plainText, type Block, type Breaking } from './markdown';
import {
  filePageUrl,
  goModuleRepository,
  matchTag,
  parseRepository,
  rawFileUrl,
  releasePageUrl,
  releasesPageUrl,
  repoId,
  repoUrl,
  safePath,
  splitChangelog,
  tagNames,
  type FileSection,
  type RepoRef,
} from './sources';
import { compareLoose, lineOf, lineStartVersion, startsLine, versionId, versionShape, type VersionShape } from './versions';

// Release notes come from the ecosyste.ms repository index (a keyless copy of GitHub, GitLab and Codeberg
// releases, 5000 requests an hour), and from the repository's changelog file when a project doesn't
// publish releases.
const REPOS_API = 'https://repos.ecosyste.ms/api/v1';
const RELEASES_API = /^https:\/\/repos\.ecosyste\.ms\/api\/v1\/hosts\/[^/?#]+\/repositories\/[^/?#]+\/releases$/;
const PER_PAGE = 100;
const MAX_PAGES = 3;
const MAX_LISTED = 15;
const MAX_TAG_LOOKUPS = 4;
/** Text shown per release; the major release that may hold a long migration guide gets more. */
const NOTE_CHARS = 6_000;
const MAJOR_CHARS = 15_000;
/** Text read when looking for breaking changes (Next.js majors run to 90 KB). */
const SCAN_CHARS = 150_000;
const MAX_FILE_BYTES = 3_000_000;
const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 1000;

export interface ReleaseNote {
  version: string;
  /** The release's title, when it says more than the version. */
  title?: string;
  /** ISO date it was published. */
  date?: string;
  /** Its page on the repository host. */
  url?: string;
  /** A migration or upgrade guide the notes link to. */
  guide?: string;
  blocks: Block[];
  truncated: boolean;
  breaking: Breaking;
  prerelease: boolean;
  from: 'release' | 'file';
}

export interface ChangelogAnswer {
  /** host/owner/name of the source repository; undefined when the package names none DepCart can read. */
  repository?: string;
  links: { releases?: string; changelog?: string };
  /** The selected version's major line ("4", "0.5"); undefined for calendar versions. */
  line?: string;
  /** The version that started the line ("4.0.0"). */
  lineStart?: string;
  /** Which entry of `releases` started the line (its release, or its newest pre-release). */
  major?: string;
  /** Releases of the line up to the selected version, newest first (plus the line's first release). */
  releases: ReleaseNote[];
  /** The line has more releases than are listed. */
  more: boolean;
}

export interface ChangelogFetch {
  /** Parsed JSON, or undefined when the server answers 404 / 410. */
  json(url: string, signal: AbortSignal): Promise<unknown>;
  /** The text, or undefined when it doesn't exist (or is too big to be a changelog). */
  text(url: string, signal: AbortSignal): Promise<string | undefined>;
}

const notFound = (e: unknown) => e instanceof HttpError && (e.status === 404 || e.status === 410);

export const httpFetch: ChangelogFetch = {
  async json(url, signal) {
    try {
      return await (await request(url, signal, { Accept: 'application/json' })).json();
    } catch (e) {
      if (notFound(e)) {
        return undefined;
      }
      throw e;
    }
  },
  async text(url, signal) {
    try {
      const res = await request(url, signal);
      if (Number(res.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) {
        await res.body?.cancel();
        return undefined;
      }
      return (await res.text()).slice(0, MAX_FILE_BYTES);
    } catch (e) {
      if (notFound(e)) {
        return undefined;
      }
      throw e;
    }
  },
};

export type FindRepository = (registry: Registry, name: string, signal: AbortSignal) => Promise<RepoRef | undefined>;

/** Go module paths name their repository; other packages' repositories come from the ecosyste.ms package index. */
export const findRepository: FindRepository = async (registry, name, signal) => {
  if (registry.id === 'go') {
    const ref = goModuleRepository(name);
    if (ref) {
      return ref;
    }
  }
  const record = await ecosystemsRecord(registry, name, signal);
  if (!record) {
    return undefined;
  }
  const meta = record.metadata?.repository;
  const directory = meta && typeof meta === 'object' ? (meta as { directory?: unknown }).directory : undefined;
  return parseRepository(record.repository_url, directory) ?? parseRepository(record.homepage, directory);
};

interface RawRelease {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  prerelease?: boolean;
}

interface RepoInfo {
  ref: RepoRef;
  releasesApi?: string;
  branch?: string;
  changelog?: string;
}

/** A release (or changelog section) that belongs to the package. */
interface Entry {
  version: string;
  id: string;
  shape: VersionShape;
  date?: string;
  release?: RawRelease & { named: boolean; template: string };
  section?: FileSection;
}

function asReleases(data: unknown): RawRelease[] {
  return Array.isArray(data) ? data.filter((r): r is RawRelease => typeof r?.tag_name === 'string' && r.draft !== true) : [];
}

/** The first link to a migration or upgrade guide: "Read the migration guide here: https://…/migrating-to-v5". */
export function migrationGuide(blocks: Block[]): string | undefined {
  const GUIDE_LINK = /migrat|upgrad|update[-_]?(?:to[-_]?)?v?\d/i;
  const GUIDE_TEXT = /\b(?:migration|upgrade|upgrading|update) guide\b|\bmigrating\b|\bhow to (?:migrate|upgrade)\b/i;
  const NOT_A_GUIDE = /\/(?:pull|pulls|issues|commit|commits|compare|merge_requests)\//;
  for (const block of blocks) {
    const lines = block.kind === 'list' ? block.items.map((i) => i.content) : block.kind === 'code' ? [] : [block.content];
    for (const content of lines) {
      const mentions = GUIDE_TEXT.test(plainText(content));
      const link = content.find(
        (part) => part.href && !NOT_A_GUIDE.test(part.href) && (mentions || GUIDE_LINK.test(part.href) || GUIDE_LINK.test(part.text)),
      );
      if (link) {
        return link.href;
      }
    }
  }
  return undefined;
}

const isDate = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** Notes worth showing: not empty, and not just "see CHANGELOG.md". */
function meaningful(body: string | null | undefined): body is string {
  const text = body?.trim() ?? '';
  return text.length > 0 && !(text.length < 200 && /^\W*(?:see|check|read)\b.*\b(?:change ?log|changes|history|release notes)\b/i.test(text));
}

/**
 * Release notes for one version of a package and the major version it belongs to. Repositories,
 * release pages and changelog files are remembered for half an hour, so switching versions or adding
 * the package again costs nothing.
 */
export class ChangelogLookup {
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(
    private readonly fetch: ChangelogFetch = httpFetch,
    private readonly locate: FindRepository = findRepository,
    private readonly now: () => number = Date.now,
  ) {}

  private memo<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < TTL_MS) {
      return hit.value as Promise<T>;
    }
    const value = load();
    this.cache.delete(key);
    this.cache.set(key, { at: this.now(), value });
    // Failures aren't remembered.
    value.catch(() => {
      if (this.cache.get(key)?.value === value) {
        this.cache.delete(key);
      }
    });
    if (this.cache.size > MAX_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    return value;
  }

  private async repoInfo(ref: RepoRef, signal: AbortSignal): Promise<RepoInfo> {
    const record = (await this.fetch.json(`${REPOS_API}/repositories/lookup?url=${encodeURIComponent(repoUrl(ref))}`, signal)) as
      | { full_name?: unknown; default_branch?: unknown; releases_url?: unknown; metadata?: { files?: { changelog?: unknown } | null } | null }
      | undefined;
    if (!record || typeof record !== 'object') {
      return { ref };
    }
    // The index follows renames (and fixes the case), so its name is the one to link to.
    const [owner, repo] = typeof record.full_name === 'string' ? record.full_name.split('/') : [];
    const renamed = parseRepository(`https://${ref.host}/${owner}/${repo}`);
    return {
      ref: renamed && record.full_name === `${owner}/${repo}` ? { ...renamed, ...(ref.directory ? { directory: ref.directory } : {}) } : ref,
      releasesApi: typeof record.releases_url === 'string' && RELEASES_API.test(record.releases_url) ? record.releases_url : undefined,
      branch: safePath(record.default_branch),
      changelog: safePath(record.metadata?.files?.changelog),
    };
  }

  private page(api: string, n: number, signal: AbortSignal): Promise<RawRelease[]> {
    return this.memo(`page:${api}:${n}`, async () =>
      asReleases(await this.fetch.json(`${api}?per_page=${PER_PAGE}&page=${n}&sort=published_at&order=desc`, signal)),
    );
  }

  private tag(api: string, tag: string, signal: AbortSignal): Promise<RawRelease | undefined> {
    return this.memo(`tag:${api}:${tag}`, async () => asReleases([await this.fetch.json(`${api}/${encodeURIComponent(tag)}`, signal)])[0]);
  }

  private file(repo: RepoInfo, path: string, signal: AbortSignal): Promise<FileSection[]> {
    const branch = repo.branch ?? 'HEAD';
    return this.memo(`file:${repoId(repo.ref)}:${branch}:${path}`, async () => {
      const text = await this.fetch.text(rawFileUrl(repo.ref, branch, path), signal);
      return text ? splitChangelog(text) : [];
    });
  }

  async get(registry: Registry, name: string, version: string, signal: AbortSignal): Promise<ChangelogAnswer> {
    const line = lineOf(version);
    const base: ChangelogAnswer = { links: {}, releases: [], more: false, ...(line ? { line, lineStart: lineStartVersion(line) } : {}) };
    const found = await this.memo(`pkg:${registry.id}:${name}`, () => this.locate(registry, name, signal));
    if (!found) {
      return base;
    }
    const repo = await this.memo(`repo:${repoId(found)}:${found.directory ?? ''}`, () => this.repoInfo(found, signal));
    const ref = repo.ref;
    const names = tagNames(registry, name, ref);
    const selectedId = versionId(version);

    // Releases, newest first: enough pages to reach the line's first release, at most MAX_PAGES.
    const raws: RawRelease[] = [];
    let complete = !repo.releasesApi;
    for (let n = 1; repo.releasesApi && n <= MAX_PAGES; n++) {
      const page = await this.page(repo.releasesApi, n, signal);
      raws.push(...page);
      if (page.length < PER_PAGE) {
        complete = true;
        break;
      }
      const entries = this.releaseEntries(raws, names);
      if (line ? entries.some((e) => startsLine(e.version, line) && !e.shape.prerelease) : entries.filter((e) => compareLoose(e.version, version) <= 0).length >= MAX_LISTED) {
        break;
      }
    }
    let entries = this.releaseEntries(raws, names);

    // Releases the pages didn't reach: ask for their tags directly, spelled like this package's other tags.
    if (repo.releasesApi && !complete) {
      const templates = [...new Set(entries.map((e) => e.release!.template))];
      if (!templates.length) {
        templates.push(...(registry.id === 'npm' && ref.directory ? [`${name}@`] : []), 'v', '');
      }
      const tags: string[] = [];
      if (!entries.some((e) => e.id === selectedId)) {
        tags.push(...templates.slice(0, 2).map((t) => `${t}${version.replace(/^[vV]/, '')}`));
      }
      if (line && !entries.some((e) => startsLine(e.version, line) && !e.shape.prerelease)) {
        // Both spellings (pydantic 2.12.5's major started with the tag "v2.0"), and a repository-wide
        // tag in monorepos (TanStack's packages are tagged "@tanstack/react-query@5.1.0", the major "v5.0.0").
        const start = lineStartVersion(line);
        tags.push(`${templates[0]}${start}`, ...(templates[0] === 'v' ? [] : [`v${start}`]), `${templates[0]}${start.replace(/\.0$/, '')}`);
      }
      const lookups = [...new Set(tags)].slice(0, MAX_TAG_LOOKUPS);
      const extra = (await Promise.all(lookups.map((t) => this.tag(repo.releasesApi!, t, signal).catch(() => undefined)))).filter(
        (r): r is RawRelease => !!r,
      );
      raws.push(...extra);
      entries = this.releaseEntries(raws, names);
    }

    // A monorepo's major is often one repository-wide release ("v5.0.0") among per-package tags.
    if (line && !entries.some((e) => startsLine(e.version, line) && !e.shape.prerelease)) {
      const repoWide = this.releaseEntries(raws, [], true).find((e) => startsLine(e.version, line) && !e.shape.prerelease);
      if (repoWide) {
        entries = [...entries.filter((e) => e.id !== repoWide.id), repoWide];
      }
    }

    // The changelog file fills in what the releases don't say (clap's 4.0.0 is only in its CHANGELOG.md).
    const start = line ? this.lineStartEntry(entries, line) : undefined;
    const selected = entries.find((e) => e.id === selectedId);
    let sections: FileSection[] = [];
    let changelogPath: string | undefined;
    const hasNotes = (e?: Entry) => !!e && meaningful(e.release?.body);
    if (!entries.length || (line && (!hasNotes(start) || start!.shape.prerelease)) || !hasNotes(selected)) {
      const named = entries.some((e) => e.release?.named);
      const guessed = !ref.directory && !repo.changelog;
      const paths = [
        ...(ref.directory ? [`${ref.directory}/CHANGELOG.md`] : []),
        // In a monorepo whose packages have their own versions, the root changelog is another package's.
        ...(!ref.directory || !named ? [repo.changelog] : []),
        // Nothing known: the usual places, at the root or in a monorepo's packages/<name> folder.
        ...(guessed ? [repo.releasesApi ? undefined : 'CHANGELOG.md', safePath(`packages/${name.split(/[/:]/).pop()}/CHANGELOG.md`)] : []),
      ].filter((p): p is string => !!p);
      for (const path of [...new Set(paths)].slice(0, 2)) {
        sections = await this.file(repo, path, signal).catch(() => []);
        if (sections.length) {
          changelogPath = path;
          break;
        }
      }
      entries = this.merge(entries, sections);
    }

    const releases = this.listed(entries, version, line);
    const major = line ? this.lineStartEntry(entries, line) : undefined;
    const notes = releases.list.map((e) => this.note(ref, e, e === major ? MAJOR_CHARS : NOTE_CHARS));
    return {
      ...base,
      repository: repoId(ref),
      links: {
        releases: releasesPageUrl(ref),
        ...(changelogPath ? { changelog: filePageUrl(ref, repo.branch ?? 'HEAD', changelogPath) } : {}),
      },
      ...(major && releases.list.includes(major) ? { major: major.version } : {}),
      releases: notes,
      more: releases.more || (!complete && entries.length > 0 && !sections.length),
    };
  }

  /** The package's releases: tags that name it, or, when none do (or `plainOnly`), tags that name no package. */
  private releaseEntries(raws: RawRelease[], names: string[], plainOnly = false): Entry[] {
    const matched: Entry[] = [];
    for (const raw of raws) {
      const tag = matchTag(raw.tag_name, names);
      const shape = tag && versionShape(tag.version);
      const id = tag && versionId(tag.version);
      if (tag && shape && id) {
        matched.push({
          version: tag.version,
          id,
          shape: { ...shape, prerelease: shape.prerelease || (raw.prerelease === true && !!shape.suffix) },
          date: isDate(raw.published_at) ? raw.published_at : undefined,
          release: { ...raw, named: tag.named, template: tag.template },
        });
      }
    }
    const named = matched.filter((e) => e.release!.named);
    const pool = plainOnly ? matched.filter((e) => !e.release!.named) : named.length ? named : matched;
    // One entry per version; the one with notes wins.
    const byId = new Map<string, Entry>();
    for (const e of pool) {
      const seen = byId.get(e.id);
      if (!seen || (!meaningful(seen.release?.body) && meaningful(e.release?.body))) {
        byId.set(e.id, e);
      }
    }
    return [...byId.values()];
  }

  /** Changelog sections become entries of their own, or fill in releases whose notes are empty. */
  private merge(entries: Entry[], sections: FileSection[]): Entry[] {
    const out = entries.map((e) => ({ ...e }));
    for (const section of sections) {
      const id = versionId(section.version);
      const shape = versionShape(section.version);
      if (!id || !shape) {
        continue;
      }
      const entry = out.find((e) => e.id === id);
      if (entry) {
        if (!entry.section && !meaningful(entry.release?.body)) {
          entry.section = section;
          entry.date ??= section.date;
        }
      } else if (meaningful(section.body)) {
        out.push({ version: section.version, id, shape, date: section.date, section });
      }
    }
    return out;
  }

  /** The release that started the line, or else its newest pre-release (4.0.0-rc.2). */
  private lineStartEntry(entries: Entry[], line: string): Entry | undefined {
    const starts = entries.filter((e) => startsLine(e.version, line)).sort((a, b) => compareLoose(b.version, a.version));
    return starts.find((e) => !e.shape.prerelease) ?? starts[0];
  }

  /** The line's releases up to the selected version, newest first; stable ones only unless a pre-release is selected. */
  private listed(entries: Entry[], version: string, line: string | undefined): { list: Entry[]; more: boolean } {
    const selectedId = versionId(version);
    const withPre = versionShape(version)?.prerelease ?? false;
    const inLine = entries
      .filter((e) => (line ? lineOf(e.version) === line : true))
      .filter((e) => compareLoose(e.version, version) <= 0)
      .filter((e) => withPre || !e.shape.prerelease || e.id === selectedId)
      .sort((a, b) => compareLoose(b.version, a.version));
    const list = inLine.slice(0, MAX_LISTED);
    const start = line ? this.lineStartEntry(entries, line) : undefined;
    if (start && !list.includes(start) && compareLoose(start.version, version) <= 0) {
      list.push(start);
    }
    return { list, more: inLine.length > MAX_LISTED };
  }

  private note(ref: RepoRef, e: Entry, maxChars: number): ReleaseNote {
    const fromRelease = meaningful(e.release?.body) || !e.section;
    const body = (fromRelease ? e.release?.body : e.section?.body) ?? '';
    const parsed = parseMarkdown(body, SCAN_CHARS);
    const shown = limitBlocks(parsed.blocks, maxChars);
    const title = e.release?.name?.trim();
    const guide = migrationGuide(parsed.blocks);
    return {
      version: e.version,
      ...(title && !title.includes(e.version) && title.length <= 120 ? { title } : {}),
      ...(e.date ? { date: e.date } : {}),
      ...(e.release ? { url: releasePageUrl(ref, e.release.tag_name) } : {}),
      ...(guide ? { guide } : {}),
      blocks: shown.blocks,
      truncated: shown.truncated || parsed.truncated,
      breaking: breakingChanges(parsed.blocks),
      prerelease: e.shape.prerelease,
      from: fromRelease && e.release ? 'release' : 'file',
    };
  }
}
