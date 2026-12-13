// A repository's directory tree, as a tree document, from the scanner's file
// inventory.
//
// WHY THE INVENTORY AND NOT A FRESH WALK. The scanner already decides what
// "the files in this repository" means -- its skip list, its dotfile rule, git
// asked about ignores -- and the coverage report's denominator is that list.
// A second walk with its own rules would draw directories the scan says are
// not there, or hide ones it counts. So this only groups a list it is given;
// the CLI builds that list (from the working tree, or from a pinned revision)
// with the scanner's own filters.
//
// WHAT IT CLAIMS. Directories, their file counts and their dominant language,
// all read off file paths. Each node is `statically-derived`: nothing here is
// authored and nothing is guessed. A language badge appears only when a known
// source extension is the most common one under the directory; a directory of
// images and text gets no badge rather than a plausible one. When the run is
// pinned to a revision, each directory also cites one file found in it at that
// revision, so the passport links to something a reader can open.
//
// WHAT IT DOES NOT DRAW is a Gap, recorded in the document's `gaps` and shown
// in the artifact: directories below the depth limit or the node cap,
// symbolic links, submodules, dot-directories and the scanner's skipped
// directories. A cut that only a console line mentions is invisible to
// everyone who opens the file later.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fitLabel } from './tree-layout.mjs';

const EXTENSION_LANGUAGE = Object.freeze({
  '.ts': 'TS', '.tsx': 'TS', '.mts': 'TS', '.cts': 'TS',
  '.js': 'JS', '.jsx': 'JS', '.mjs': 'JS', '.cjs': 'JS',
  '.py': 'PY', '.go': 'GO', '.rs': 'RS', '.java': 'JAVA', '.kt': 'KT', '.kts': 'KT',
  '.c': 'C', '.h': 'C', '.cc': 'C++', '.cpp': 'C++', '.cxx': 'C++', '.hpp': 'C++', '.hh': 'C++',
  '.cs': 'C#', '.php': 'PHP', '.rb': 'RB', '.swift': 'SWIFT', '.scala': 'SCALA',
  '.css': 'CSS', '.scss': 'CSS', '.html': 'HTML', '.vue': 'VUE', '.svelte': 'SVELTE',
  '.sh': 'SH', '.sql': 'SQL', '.tf': 'HCL',
});

/** The schema's cap on `gaps`; the last slot says how many more there were. */
const MAX_GAPS = 200;

/** The badge language of a path, or null for a file no language owns. */
export function languageOf(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return EXTENSION_LANGUAGE[name.slice(dot).toLowerCase()] ?? null;
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * @typedef {{kind: string, path: string, detail: string}} TreeGap
 */

/**
 * @param {string[]} files repo-relative POSIX paths, already filtered the way
 *   the scanner filters them
 * @param {{
 *   name: string,
 *   depth?: number,
 *   maxNodes?: number,
 *   repository?: {url: string, revision: string},
 *   source?: 'revision'|'working-tree',
 *   excluded?: TreeGap[],
 *   dotDirectories?: string[],
 *   skippedDirectories?: string[],
 * }} options
 *   `excluded` are entries the inventory step set aside (symbolic links,
 *   submodules, skipped directories), recorded as gaps as they are.
 *   `dotDirectories` are directories omitted for starting with a dot, and
 *   `skippedDirectories` those the scanner skips by name (node_modules and
 *   the like); only those whose parent is drawn are recorded, since a deeper
 *   one is already inside a cut that is.
 * @returns {{document: object, omitted: number, cause: 'depth'|'node-cap'|null, drawnDepth: number}}
 */
export function repositoryTree(files, { name, depth = 3, maxNodes = 400, repository, source = 'working-tree', excluded = [], dotDirectories = [], skippedDirectories = [] }) {
  const directories = new Map();
  const ensure = (dir) => {
    if (!directories.has(dir)) directories.set(dir, { dir, files: 0, direct: [], languages: new Map() });
    return directories.get(dir);
  };
  ensure('');
  for (const file of files) {
    const segments = file.split('/');
    const language = languageOf(file);
    for (let level = 0; level < segments.length; level += 1) {
      const dir = segments.slice(0, level).join('/');
      const entry = ensure(dir);
      entry.files += 1;
      if (language) entry.languages.set(language, (entry.languages.get(language) ?? 0) + 1);
      if (level === segments.length - 1) entry.direct.push(file);
    }
  }

  const levelOf = (dir) => (dir === '' ? 0 : dir.split('/').length);
  const parentOf = (dir) => (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '');
  const sorted = [...directories.keys()].sort();
  let drawnDepth = depth;
  let kept = sorted.filter((dir) => levelOf(dir) <= drawnDepth);
  /** @type {'depth'|'node-cap'|null} */
  let cause = kept.length < sorted.length ? 'depth' : null;
  if (kept.length > maxNodes) {
    // Breadth first: the shallow levels are the ones a reader orients by, so
    // the cap removes whole deepest levels until the tree fits.
    while (kept.length > maxNodes && drawnDepth > 0) {
      drawnDepth -= 1;
      kept = sorted.filter((dir) => levelOf(dir) <= drawnDepth);
    }
    // Then fill what room is left from the next level, in path order, so a
    // repository with five hundred top-level directories draws four hundred
    // of them rather than a lone root. The rest are node-cap gaps below.
    const room = maxNodes - kept.length;
    if (room > 0) kept = [...kept, ...sorted.filter((dir) => levelOf(dir) === drawnDepth + 1).slice(0, room)].sort();
    cause = 'node-cap';
  }
  const keptSet = new Set(kept);
  const omitted = sorted.length - kept.length;

  // How many directories hang below each drawn directory, undrawn.
  const hiddenBelow = new Map();
  for (const dir of sorted) {
    if (keptSet.has(dir)) continue;
    let ancestor = parentOf(dir);
    while (!keptSet.has(ancestor)) ancestor = parentOf(ancestor);
    hiddenBelow.set(ancestor, (hiddenBelow.get(ancestor) ?? 0) + 1);
  }

  const ids = new Map(kept.map((dir, index) => [dir, `d${index}`]));
  const nodes = kept.map((dir) => {
    const entry = directories.get(dir);
    const ranked = [...entry.languages].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    // A directory with nothing of its own cites the first file below it: the
    // inventory found that file at that path, which is the fact being shown.
    const cited = entry.direct[0] ?? files.find((file) => file.startsWith(`${dir}/`));
    const hidden = hiddenBelow.get(dir) ?? 0;
    const node = {
      id: ids.get(dir),
      label: dir === '' ? name : `${dir.slice(dir.lastIndexOf('/') + 1)}/`,
      ...(dir === '' ? {} : { parent: ids.get(parentOf(dir)) }),
      kind: 'module',
      // The card itself says when it is cut, so the cut is visible where it
      // happened and not only in a list elsewhere.
      detail: `${plural(entry.files, 'file', 'files')}${hidden ? ` · ${plural(hidden, 'dir', 'dirs')} not drawn` : ''}`,
      ...(ranked.length ? { badge: ranked[0][0] } : {}),
      provenance: 'statically-derived',
      ...(repository && cited ? { sources: [{ path: cited, label: 'inventory' }] } : {}),
    };
    return { ...node, label: fitLabel(node) };
  });

  /** @type {TreeGap[]} */
  const gaps = [];
  for (const dir of kept) {
    const hidden = hiddenBelow.get(dir);
    if (!hidden) continue;
    gaps.push({
      kind: cause === 'node-cap' ? 'node-cap' : 'depth-limit',
      path: dir === '' ? '.' : dir,
      detail: cause === 'node-cap'
        ? `${plural(hidden, 'directory', 'directories')} below not drawn: a tree holds at most ${maxNodes} directories`
        : `${plural(hidden, 'directory', 'directories')} below not drawn: deeper than --depth ${drawnDepth}`,
    });
  }
  for (const dir of dotDirectories) {
    if (!keptSet.has(parentOf(dir))) continue;
    gaps.push({ kind: 'dot-directory', path: dir, detail: 'not read: the scanner omits dot-directories and dotfiles' });
  }
  for (const dir of skippedDirectories) {
    if (!keptSet.has(parentOf(dir))) continue;
    gaps.push({ kind: 'skipped-directory', path: dir, detail: 'not read: the scanner skips directories of this name' });
  }
  gaps.push(...excluded);
  if (gaps.length > MAX_GAPS) {
    const rest = gaps.length - (MAX_GAPS - 1);
    gaps.splice(MAX_GAPS - 1, gaps.length, { kind: 'truncated', path: '.', detail: `${rest} more gaps of the kinds above, not listed` });
  }

  const where = source === 'revision' && repository
    ? `at ${repository.revision.slice(0, 7)}`
    : 'in the working tree, uncommitted files included';
  const document = {
    schema_version: 1,
    diagram_type: 'tree',
    meta: {
      title: `${name} directory tree`,
      subtitle: `Directories ${where}, from the scanner inventory${omitted
        ? `; ${plural(omitted, 'directory', 'directories')} not drawn (${cause === 'node-cap' ? `a tree holds at most ${maxNodes}` : `deeper than --depth ${drawnDepth}`})`
        : ''}.`,
      ...(repository ? { repository } : {}),
      orientation: 'left-right',
    },
    nodes,
    ...(gaps.length ? { gaps } : {}),
  };
  return { document, omitted, cause: omitted ? cause : null, drawnDepth };
}

/**
 * The inventory at a pinned revision: what `git ls-tree` lists there, through
 * the scanner's own filters.
 *
 * Evidence pinned to a revision has to describe that revision. Grouping the
 * working tree instead counted files that were never committed and cited
 * them at a commit that does not have them -- one untracked file was enough
 * to make verification refuse the whole render. Tracked files are not
 * subject to ignore rules, which is also how the scanner treats them.
 *
 * @param {string} root the repository's top level
 * @param {string} revision a full commit id
 * @param {Set<string>} skipDirs the scanner's SKIP_DIRS
 */
export function inventoryAtRevision(root, revision, skipDirs) {
  const listing = spawnSync('git', ['ls-tree', '-r', '-z', '--full-tree', revision], {
    cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 * 512,
  });
  if (listing.status !== 0) throw new Error(`git ls-tree ${revision} failed: ${listing.stderr.trim()}`);
  const files = [];
  /** @type {TreeGap[]} */
  const excluded = [];
  const dotDirectories = new Set();
  const skippedDirectories = new Set();
  for (const record of listing.stdout.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode] = record.slice(0, tab).split(' ');
    const file = record.slice(tab + 1);
    if (!classify(file, { dotDirectories, skippedDirectories, skipDirs })) continue;
    if (mode === '120000') excluded.push({ kind: 'symlink', path: file, detail: 'symbolic link, not followed or counted' });
    else if (mode === '160000') excluded.push({ kind: 'submodule', path: file, detail: 'submodule: another repository, not read' });
    else files.push(file);
  }
  return { files: files.sort(), excluded, dotDirectories: [...dotDirectories].sort(), skippedDirectories: [...skippedDirectories].sort() };
}

/**
 * The working-tree inventory, as the scanner returned it, with what it
 * silently set aside made visible.
 *
 * The scanner's walk yields a symbolic link to a directory as a file; a
 * directory tree that counted it as one would report a file that is not
 * there. Links are set aside as gaps instead. Dot-directories and skipped
 * directories are found by reading each listed directory once.
 *
 * @param {string} root
 * @param {string[]} scanned repositoryFiles(root)
 * @param {Set<string>} skipDirs
 */
export function inventoryOfWorkingTree(root, scanned, skipDirs) {
  const files = [];
  /** @type {TreeGap[]} */
  const excluded = [];
  for (const file of scanned) {
    let link = false;
    try { link = fs.lstatSync(path.join(root, file)).isSymbolicLink(); } catch { link = false; }
    if (link) excluded.push({ kind: 'symlink', path: file, detail: 'symbolic link, not followed or counted' });
    else files.push(file);
  }
  const dotDirectories = [];
  const skippedDirectories = [];
  const listed = new Set(['']);
  for (const file of files) {
    const segments = file.split('/');
    for (let level = 1; level < segments.length; level += 1) listed.add(segments.slice(0, level).join('/'));
  }
  for (const dir of [...listed].sort()) {
    let entries = [];
    try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = dir ? `${dir}/${entry.name}` : entry.name;
      // .git is the repository itself, not content anyone expects drawn.
      if (entry.name.startsWith('.') && entry.name !== '.git') dotDirectories.push(child);
      else if (skipDirs.has(entry.name)) skippedDirectories.push(child);
    }
  }
  return { files, excluded, dotDirectories, skippedDirectories };
}

/** Whether a listed path is inventory; records the directory that excluded it if not. */
function classify(file, { dotDirectories, skippedDirectories, skipDirs }) {
  const segments = file.split('/');
  for (let level = 0; level < segments.length; level += 1) {
    const segment = segments[level];
    const last = level === segments.length - 1;
    if (segment.startsWith('.')) {
      if (!last) dotDirectories.add(segments.slice(0, level + 1).join('/'));
      return false;
    }
    if (!last && skipDirs.has(segment)) {
      skippedDirectories.add(segments.slice(0, level + 1).join('/'));
      return false;
    }
  }
  return true;
}
