// Facts about a pull request, computed from git and from scans of both sides:
// the pure half. Red flags live here; each is a cited fact, never a score.
//
// Nothing here reads a file or runs a command, so the same inputs give the
// same flags. Text taken from the repository (paths, package names, commands)
// is kept raw; the renderers make it inert.

import { autorunCite, autorunSubject } from './autorun.mjs';
import { DEFAULT_TEST_PATTERNS, compileGlob } from './impact.mjs';
import { DEPENDENCY_FIELDS } from './hotspots-repo.mjs';

/** More changed files than this is a flag. */
export const RED_FLAG_FILES = 50;

/** Paths that run a repository's builds and automation. A pull request cannot edit this list. */
export const CI_GLOBS = Object.freeze([
  '.github/workflows/**', '.github/actions/**', '**/action.yml', '**/action.yaml', '.gitlab-ci.yml', '.gitlab/ci/**',
  '.circleci/**', 'azure-pipelines.yml', '.azure-pipelines/**', '**/Jenkinsfile', '.travis.yml', 'bitbucket-pipelines.yml',
  '.buildkite/**', '.drone.yml', '.woodpecker.yml', '.woodpecker/**', 'appveyor.yml', '.appveyor.yml',
  'cloudbuild.yaml', 'cloudbuild.yml',
]);

/** Base names of manifests whose packages are not read (only package.json is); matched as globs on the base name. */
export const OTHER_MANIFESTS = Object.freeze([
  'go.mod', 'requirements.txt', 'requirements-*.txt', 'pyproject.toml', 'Pipfile', 'setup.py', 'setup.cfg', 'Cargo.toml',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'packages.config', '*.csproj',
]);

/** The flags, in the order they are reported. */
export const RED_FLAGS = Object.freeze([
  Object.freeze({ id: 'many-files', title: `More than ${RED_FLAG_FILES} files changed` }),
  Object.freeze({ id: 'tests-deleted', title: 'Test files deleted' }),
  Object.freeze({ id: 'ci-edited', title: 'CI or workflow files edited' }),
  Object.freeze({ id: 'new-packages', title: 'New external packages' }),
  Object.freeze({ id: 'autorun-added', title: 'Automatic triggers added or changed' }),
  Object.freeze({ id: 'hidden-unicode-added', title: 'Hidden Unicode added' }),
]);

const testMatchers = DEFAULT_TEST_PATTERNS.map(compileGlob);
const ciMatchers = CI_GLOBS.map(compileGlob);
const manifestMatchers = OTHER_MANIFESTS.map(compileGlob);

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);
const matchesAny = (matchers, file) => matchers.some((matcher) => matcher.test(file));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Items of `head` beyond the number of equal keys in `base`, in head order. */
function surplus(base, head, keyOf) {
  const seen = new Map();
  for (const entry of base) seen.set(keyOf(entry), (seen.get(keyOf(entry)) ?? 0) + 1);
  const out = [];
  for (const entry of head) {
    const key = keyOf(entry);
    const left = seen.get(key) ?? 0;
    if (left > 0) seen.set(key, left - 1);
    else out.push(entry);
  }
  return out;
}

const byPathLineName = (a, b) => compareText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0)
  || compareText(a.name ?? '', b.name ?? '');

/** A manifest's text as an object, or why it is not one. */
function parseManifest(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { value: null, why: 'not valid JSON' };
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { value, why: null }
    : { value: null, why: 'not a JSON object' };
}

/**
 * One side of a manifest: its declared names, or a gap. `expected` says the
 * diff status puts the file on this side, so missing text there is a failed
 * read, not an absent file.
 */
function readSide(file, side, text, expected) {
  if (text == null) return { value: null, gap: expected ? { path: file, side, reason: 'could not be read from git' } : null };
  const { value, why } = parseManifest(text);
  return { value, gap: value ? null : { path: file, side, reason: why } };
}

function newPackages(manifests, changeByPath, headSha) {
  const items = [];
  const gaps = [];
  for (const { path: file, before, after } of manifests) {
    const change = changeByPath.get(file);
    const status = change?.status;
    const was = readSide(change?.from ?? file, 'base', before, status != null && status !== 'added');
    const now = readSide(file, 'head', after, status != null && status !== 'deleted');
    for (const gap of [was.gap, now.gap]) if (gap) gaps.push(gap);
    const declared = new Set();
    for (const field of DEPENDENCY_FIELDS) for (const name of Object.keys(was.value?.[field] ?? {})) declared.add(name);
    const rows = after == null ? [] : String(after).split('\n');
    const emitted = new Set();
    for (const field of DEPENDENCY_FIELDS) {
      const section = now.value?.[field];
      if (!section || typeof section !== 'object') continue;
      for (const name of Object.keys(section)) {
        if (declared.has(name) || emitted.has(name)) continue;
        emitted.add(name);
        const pattern = new RegExp(`^\\s*"${escapeRegExp(name)}"\\s*:`);
        const index = rows.findIndex((row) => pattern.test(row));
        const line = index < 0 ? null : index + 1;
        items.push({ name, field, path: file, line, cite: autorunCite(file, line, headSha) });
      }
    }
  }
  return { items: items.sort(byPathLineName), gaps };
}

/**
 * The red flags of one change, in RED_FLAGS order.
 *
 * @param {{changes: Array<{status: string, path: string, from?: string}>, baseSha: string, headSha: string,
 *   manifests: Array<{path: string, before: string|null, after: string|null}>,
 *   autorun?: {base?: any, head?: any, reason?: string}}} input
 */
export function redFlags({ changes, baseSha, headSha, manifests, autorun }) {
  // A deleted file exists only at the base, so it is cited there.
  const citeOf = (change) => autorunCite(change.path, null, change.status === 'deleted' ? baseSha : headSha);
  const sorted = [...changes].sort((a, b) => compareText(a.path, b.path));
  const changeByPath = new Map(changes.map((change) => [change.path, change]));
  const touched = new Set(changes.flatMap((change) => (change.from != null ? [change.path, change.from] : [change.path])));
  // A head-side gap on a flag with no items means the truth is unknown, so
  // the flag is unchecked; with items it stays found and lists the gaps. A
  // base-side gap only makes items noisier, so it is listed and no more.
  const wrap = (id, items, extra = {}, gaps = []) => {
    const { title } = RED_FLAGS.find((flag) => flag.id === id);
    // A file the change did not touch is the same at both sides, so a gap on it hides nothing new.
    const head = gaps.filter((gap) => gap.side === 'head' && touched.has(gap.path));
    const blind = !items.length && head.length > 0;
    return {
      id, title, checked: !blind,
      reason: blind ? head.map((gap) => `could not read ${gap.path} at head: ${gap.reason}`).join('; ') : null,
      found: items.length > 0, items, gaps, ...extra,
    };
  };
  const unchecked = (id, reason) => ({ ...wrap(id, []), checked: false, reason });

  const many = wrap('many-files', sorted.map((change) => ({ path: change.path, status: change.status, cite: citeOf(change) })));
  many.found = changes.length > RED_FLAG_FILES;

  const deleted = wrap('tests-deleted', sorted
    .filter((change) => change.status === 'deleted' && matchesAny(testMatchers, change.path))
    .map((change) => ({ path: change.path, cite: citeOf(change) })));

  const ci = wrap('ci-edited', sorted
    .filter((change) => matchesAny(ciMatchers, change.path) || (change.from != null && matchesAny(ciMatchers, change.from)))
    .map((change) => ({ path: change.path, status: change.status, cite: citeOf(change) })));

  const notRead = [...new Set(changes
    .filter((change) => matchesAny(manifestMatchers, baseName(change.path))
      || (change.from != null && matchesAny(manifestMatchers, baseName(change.from))))
    .map((change) => change.path))].sort(compareText);
  const read = newPackages(manifests, changeByPath, headSha);
  const packages = wrap('new-packages', read.items, { notRead }, read.gaps);

  let triggers;
  let hidden;
  if (!autorun || !autorun.base || !autorun.head) {
    const reason = autorun?.reason ?? 'autorun reader not run';
    triggers = unchecked('autorun-added', reason);
    hidden = unchecked('hidden-unicode-added', reason);
  } else {
    const gaps = [
      ...(autorun.base.gaps ?? []).map((gap) => ({ path: gap.path, side: 'base', reason: gap.reason })),
      ...(autorun.head.gaps ?? []).map((gap) => ({ path: gap.path, side: 'head', reason: gap.reason })),
    ];
    const added = surplus(autorun.base.entries, autorun.head.entries, autorunSubject).map((entry) => ({
      lane: entry.lane, trigger: entry.object, event: entry.event, name: entry.name, command: entry.command,
      path: entry.path, line: entry.line, cite: autorunCite(entry.path, entry.line, headSha),
    })).sort(byPathLineName);
    triggers = wrap('autorun-added', added, {}, gaps);
    const keyOf = (finding) => `${finding.path} · ${finding.codePoints.join(' ')}`;
    const seen = surplus(autorun.base.unicode, autorun.head.unicode, keyOf).map((finding) => ({
      path: finding.path, line: finding.line, column: finding.column, codePoints: finding.codePoints,
      cite: autorunCite(finding.path, finding.line, headSha),
    })).sort((a, b) => compareText(a.path, b.path) || a.line - b.line || a.column - b.column);
    hidden = wrap('hidden-unicode-added', seen, {}, gaps);
  }
  return [many, deleted, ci, packages, triggers, hidden];
}
