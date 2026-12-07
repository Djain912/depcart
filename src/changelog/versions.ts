// Registries spell versions differently (semver, PEP 440, Maven's 33.3.1-jre, RubyGems' 7.2.1.1), and so
// do release tags. Release notes only need a shared, rough reading of them: the release numbers, whether
// it's a pre-release, and which "line" (major version) it belongs to.

const SHAPE = /^[vV]?(\d+(?:\.\d+)*)(.*)$/;
const PRERELEASE = /^(?:a|alpha|b|beta|c|rc|cr|pre|preview|dev|canary|next|nightly|snapshot|m\d|ea|experimental|insiders)/i;
/** Suffixes that mean "this is the release itself" (Maven's 1.0.0.Final, 2.0.0.RELEASE). */
const FINAL = /^(?:final|ga|release)$/i;
/** A first number this big is a year: calendar versioning, where a new "major" isn't a breaking change. */
const CALVER_YEAR = 1900;

export interface VersionShape {
  /** Release numbers, e.g. [4, 1, 12]. */
  release: number[];
  /** Normalized suffix ("rc1", "b2", "post1", "jre"), empty for a plain release. */
  suffix: string;
  prerelease: boolean;
}

function normalizeSuffix(raw: string): string {
  const s = raw
    .replace(/\+.*$/, '') // build metadata never changes what a version is
    .replace(/[-_.]/g, '')
    .toLowerCase()
    .replace(/^alpha/, 'a')
    .replace(/^beta/, 'b')
    .replace(/^(?:preview|pre|c(?=\d|$))/, 'rc');
  return FINAL.test(s) ? '' : s;
}

export function versionShape(version: string): VersionShape | undefined {
  const m = SHAPE.exec(version.trim());
  if (!m) {
    return undefined;
  }
  const release = m[1].split('.').map(Number);
  if (release.some((n) => !Number.isSafeInteger(n))) {
    return undefined;
  }
  const rawSuffix = m[2];
  if (rawSuffix && !/^[-_.+]?[0-9A-Za-z]/.test(rawSuffix)) {
    return undefined;
  }
  const suffix = normalizeSuffix(rawSuffix);
  // Semver pre-releases may be numeric (Go pseudo-versions: v0.0.0-20240101-abcdef).
  const prerelease = !!suffix && (PRERELEASE.test(suffix) || /^-\d/.test(rawSuffix));
  return { release, suffix, prerelease };
}

function trimZeros(release: number[]): number[] {
  const out = [...release];
  while (out.length > 1 && out[out.length - 1] === 0) {
    out.pop();
  }
  return out;
}

/** The same id for every spelling of one version: "v2.0", "2.0.0" and "2.0.0+build" are all "2". */
export function versionId(version: string): string | undefined {
  const shape = versionShape(version);
  return shape && `${trimZeros(shape.release).join('.')}${shape.suffix ? `-${shape.suffix}` : ''}`;
}

/**
 * The major version a release belongs to, where breaking changes are expected: "4" for 4.1.12, and
 * "0.5" for 0.5.3 (Cargo and npm treat 0.x minor releases as breaking). Undefined for calendar
 * versions (2024.1) and versions that can't be read.
 */
export function lineOf(version: string): string | undefined {
  const shape = versionShape(version);
  if (!shape || shape.release[0] >= CALVER_YEAR) {
    return undefined;
  }
  return shape.release[0] === 0 ? `0.${shape.release[1] ?? 0}` : String(shape.release[0]);
}

/** True when the version is the line's first release (4.0.0, 0.5.0) or one of its pre-releases (4.0.0-rc.1). */
export function startsLine(version: string, line: string): boolean {
  const shape = versionShape(version);
  return !!shape && trimZeros(shape.release).join('.') === trimZeros(line.split('.').map(Number)).join('.');
}

/** "4" → "4.0.0", "0.5" → "0.5.0". */
export function lineStartVersion(line: string): string {
  const parts = line.split('.');
  while (parts.length < 3) {
    parts.push('0');
  }
  return parts.join('.');
}

function compareArrays(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

/** Orders versions of any registry: numbers first, then pre-releases before the release, then other suffixes. */
export function compareLoose(a: string, b: string): number {
  const sa = versionShape(a);
  const sb = versionShape(b);
  if (!sa || !sb) {
    return sa ? 1 : sb ? -1 : a.localeCompare(b);
  }
  const byRelease = compareArrays(sa.release, sb.release);
  if (byRelease !== 0) {
    return byRelease;
  }
  const rank = (s: VersionShape) => (s.prerelease ? 0 : s.suffix ? 2 : 1);
  return rank(sa) - rank(sb) || sa.suffix.localeCompare(sb.suffix, 'en', { numeric: true });
}
