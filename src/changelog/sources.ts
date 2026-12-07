import type { Registry } from '../registries/types';
import { versionShape } from './versions';

export type GitHost = 'github.com' | 'gitlab.com' | 'codeberg.org';

const HOSTS: GitHost[] = ['github.com', 'gitlab.com', 'codeberg.org'];
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const PATH = /^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;

/** A source repository on a host whose release notes and raw files DepCart knows how to read. */
export interface RepoRef {
  host: GitHost;
  owner: string;
  repo: string;
  /** The package's folder inside a monorepo, e.g. "packages/react-query". */
  directory?: string;
}

export const repoId = (r: RepoRef) => `${r.host}/${r.owner}/${r.repo}`;
export const repoUrl = (r: RepoRef) => `https://${repoId(r)}`;

/** A path inside the repository that is safe to put in a URL (no "..", no odd characters). */
export function safePath(path: unknown): string | undefined {
  if (typeof path !== 'string') {
    return undefined;
  }
  const trimmed = path.replace(/^\.?\/+|\/+$/g, '');
  return trimmed.length <= 200 && PATH.test(trimmed) && !trimmed.split('/').some((s) => s === '..' || s === '.') ? trimmed : undefined;
}

/**
 * The repository a URL points at: https, git+https, git:// and git@host:owner/repo forms, with or
 * without ".git", and "/tree/<branch>/<dir>" links into a monorepo folder.
 */
export function parseRepository(url: unknown, directory?: unknown): RepoRef | undefined {
  if (typeof url !== 'string' || url.length > 500) {
    return undefined;
  }
  const normalized = url
    .trim()
    .replace(/^git\+/, '')
    .replace(/^git@([^:/]+):/, 'https://$1/')
    .replace(/^(?:git|ssh|http):\/\//, 'https://')
    .replace(/^https:\/\/[^@/]+@/, 'https://');
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '') as GitHost;
  if (parsed.protocol !== 'https:' || !HOSTS.includes(host)) {
    return undefined;
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  const [owner, rawRepo, ...rest] = segments;
  const repo = rawRepo?.replace(/\.git$/, '');
  if (!owner || !repo || !SEGMENT.test(owner) || !SEGMENT.test(repo)) {
    return undefined;
  }
  // github.com/o/r/tree/main/packages/x, gitlab.com/o/r/-/tree/main/packages/x
  const tree = rest[0] === '-' ? rest.slice(1) : rest;
  const fromUrl = tree[0] === 'tree' && tree.length > 2 ? tree.slice(2).join('/') : undefined;
  const dir = safePath(directory) ?? safePath(fromUrl);
  return { host, owner, repo, ...(dir ? { directory: dir } : {}) };
}

/** Go module paths are repository paths: github.com/o/r[/sub/dir][/vN]. */
export function goModuleRepository(module: string): RepoRef | undefined {
  const [host, owner, repo, ...rest] = module.split('/');
  const ref = parseRepository(`https://${host}/${owner}/${repo}`);
  if (!ref) {
    return undefined;
  }
  const dir = rest.filter((s, i) => !(i === rest.length - 1 && /^v\d+$/.test(s))).join('/');
  return dir ? { ...ref, directory: dir } : ref;
}

export function releasesPageUrl(r: RepoRef): string {
  return r.host === 'gitlab.com' ? `${repoUrl(r)}/-/releases` : `${repoUrl(r)}/releases`;
}

export function releasePageUrl(r: RepoRef, tag: string): string {
  const t = encodeURIComponent(tag);
  return r.host === 'gitlab.com' ? `${repoUrl(r)}/-/releases/${t}` : `${repoUrl(r)}/releases/tag/${t}`;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export function rawFileUrl(r: RepoRef, branch: string, path: string): string {
  const b = encodePath(branch);
  const p = encodePath(path);
  switch (r.host) {
    case 'github.com':
      return `https://raw.githubusercontent.com/${r.owner}/${r.repo}/${b}/${p}`;
    case 'gitlab.com':
      return `${repoUrl(r)}/-/raw/${b}/${p}`;
    case 'codeberg.org':
      return `${repoUrl(r)}/raw/branch/${b}/${p}`;
  }
}

export function filePageUrl(r: RepoRef, branch: string, path: string): string {
  const b = encodePath(branch);
  const p = encodePath(path);
  switch (r.host) {
    case 'github.com':
      return `${repoUrl(r)}/blob/${b}/${p}`;
    case 'gitlab.com':
      return `${repoUrl(r)}/-/blob/${b}/${p}`;
    case 'codeberg.org':
      return `${repoUrl(r)}/src/branch/${b}/${p}`;
  }
}

// ---------- Release tags ----------

const normalizeName = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-');

/** Prefixes that say nothing about which package a tag is for: v1.2.3, release-1.2.3, version/1.2.3. */
const GENERIC_PREFIXES = new Set(['', 'v', 'release', 'releases', 'rel', 'version', 'tag']);

/** Every way a monorepo might name this package in its tags: "@tanstack/react-query", "react-query", "guava", "service/s3". */
export function tagNames(registry: Registry, name: string, repo?: RepoRef): string[] {
  const names = new Set<string>([name]);
  const lastSegment = name.split(/[/:]/).pop();
  if (lastSegment) {
    names.add(lastSegment);
  }
  if (registry.id === 'go' && repo?.directory) {
    names.add(repo.directory);
  }
  if (repo?.directory) {
    names.add(repo.directory.split('/').pop()!);
  }
  return [...names].map(normalizeName);
}

export interface TagMatch {
  /** The version part, without a leading "v". */
  version: string;
  /** The tag names this package (true) or no package at all (false). */
  named: boolean;
  /** The tag with its version cut off, e.g. "@tanstack/react-query@" or "v", to build tags for other versions. */
  template: string;
}

// A version at the end of the tag, after the start or a separator: "v4.0.0", "zod@4.0.0", "tokio-1.40.0", "service/s3/v1.2.3".
const TAG_VERSION = /(^|[@/_\- ])([vV]?)(\d+(?:\.\d+)+(?:[-.+]?[0-9A-Za-z][0-9A-Za-z.+-]*)?)$/;

/** Which version of this package a release tag is for, or undefined when it's another package's tag. */
export function matchTag(tag: string, names: string[]): TagMatch | undefined {
  const m = TAG_VERSION.exec(tag);
  if (!m || !versionShape(m[3])) {
    return undefined;
  }
  const prefix = normalizeName(tag.slice(0, m.index));
  const template = tag.slice(0, m.index + m[1].length + m[2].length);
  if (GENERIC_PREFIXES.has(prefix)) {
    return { version: m[3], named: false, template };
  }
  return names.includes(prefix) ? { version: m[3], named: true, template } : undefined;
}

// ---------- Changelog files ----------

export interface FileSection {
  version: string;
  date?: string;
  /** The section's text, in the file's own format (Markdown or reStructuredText). */
  body: string;
}

const ATX_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const SETEXT = /^\s*([=\-~^"'`#*+])\1{2,}\s*$/;
// The version, near the start of the heading: "## 4.0.0", "## [4.0.0] - 2025-01-01", "## v2.0 (2023-06-30)",
// "Version 1.2.3", "## zod 4.0.0", "## @scope/pkg@1.2.3".
const HEADING_VERSION =
  /^\[?((?:version|release|v\.?)\s+|[\w@/.-]*?[@\s])?\[?[vV]?(\d+(?:\.\d+)+(?:[-.]?(?:alpha|beta|rc|pre|preview|dev|post|a|b|c)[-.]?\d*)*)\]?(?=$|[\s\]),:;(/-])/i;
/** After a name ("zod 4.0.0"), only a date or a note may follow, so "## Python 3.8 support" isn't a version. */
const AFTER_NAMED_VERSION = /^\s*(?:$|[-–—:(\[/,])/;
const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;

interface Heading {
  line: number;
  /** "#2" for "## ...", "u=" for a line underlined with "=". */
  style: string;
  text: string;
  /** How many lines the heading takes (2 for underlined ones). */
  span: number;
}

function headings(lines: string[]): Heading[] {
  const found: Heading[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      continue;
    }
    const atx = ATX_HEADING.exec(line);
    if (atx) {
      found.push({ line: i, style: `#${atx[1].length}`, text: atx[2], span: 1 });
      continue;
    }
    const below = lines[i + 1];
    if (line.trim() && below !== undefined && SETEXT.test(below) && !SETEXT.test(line) && line.trim().length <= 120) {
      // reStructuredText may also put the same line above the title.
      const above = lines[i - 1];
      const overlined = above !== undefined && SETEXT.test(above) && above.trim()[0] === below.trim()[0];
      found.push({ line: overlined ? i - 1 : i, style: `${overlined ? 'o' : 'u'}${below.trim()[0]}`, text: line.trim(), span: overlined ? 3 : 2 });
      i++;
    }
  }
  return found;
}

export function headingVersion(text: string): string | undefined {
  const clean = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [4.0.0](https://...compare...)
    .replace(/[*_`]/g, '')
    .trim();
  const m = HEADING_VERSION.exec(clean);
  if (!m || !versionShape(m[2])) {
    return undefined;
  }
  const named = m[1] && !/^(?:version|release|v\.?)\s/i.test(m[1]);
  return named && !AFTER_NAMED_VERSION.test(clean.slice(m[0].length)) ? undefined : m[2];
}

/**
 * Splits a changelog file into one section per version. The heading style of the first version heading
 * ("## 1.2.3", or a title underlined with "-") is the one every version uses; another heading of that
 * style ("## Unreleased") ends the section before it.
 */
export function splitChangelog(text: string, maxSections = 400): FileSection[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const all = headings(lines);
  const first = all.find((h) => headingVersion(h.text));
  if (!first) {
    return [];
  }
  const level = all.filter((h) => h.style === first.style);
  const sections: FileSection[] = [];
  for (const [i, heading] of level.entries()) {
    const version = headingVersion(heading.text);
    if (!version) {
      continue;
    }
    const end = level[i + 1]?.line ?? lines.length;
    const body = lines.slice(heading.line + heading.span, end).join('\n').trim();
    const date = DATE.exec(heading.text)?.[1];
    sections.push({ version, body, ...(date && !Number.isNaN(Date.parse(date)) ? { date } : {}) });
    if (sections.length >= maxSections) {
      break;
    }
  }
  return sections;
}
