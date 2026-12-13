// A repository's directory tree, as a tree document, from the scanner's file
// inventory.
//
// WHY THE INVENTORY AND NOT A FRESH WALK. The scanner already decides what
// "the files in this repository" means -- git's ignore rules asked directly,
// its skip list, its dotfile rule -- and the coverage report's denominator is
// that list. A second walk here with its own rules would draw directories the
// scan says are not there, or hide ones it counts. So this takes the list
// repositoryFiles() returned and only groups it.
//
// WHAT IT CLAIMS. Directories, their file counts and their dominant language,
// all read off file paths. Each node is `statically-derived`: nothing here is
// authored and nothing is guessed. A language badge appears only when a known
// source extension is the most common one under the directory; a directory of
// images and text gets no badge rather than a plausible one. When the run
// names a pinned repository, each directory also cites one file the inventory
// found in it, so the passport links to something a reader can open.

const EXTENSION_LANGUAGE = Object.freeze({
  '.ts': 'TS', '.tsx': 'TS', '.mts': 'TS', '.cts': 'TS',
  '.js': 'JS', '.jsx': 'JS', '.mjs': 'JS', '.cjs': 'JS',
  '.py': 'PY', '.go': 'GO', '.rs': 'RS', '.java': 'JAVA', '.kt': 'KT', '.kts': 'KT',
  '.c': 'C', '.h': 'C', '.cc': 'C++', '.cpp': 'C++', '.cxx': 'C++', '.hpp': 'C++', '.hh': 'C++',
  '.cs': 'C#', '.php': 'PHP', '.rb': 'RB', '.swift': 'SWIFT', '.scala': 'SCALA',
  '.css': 'CSS', '.scss': 'CSS', '.html': 'HTML', '.vue': 'VUE', '.svelte': 'SVELTE',
  '.sh': 'SH', '.sql': 'SQL', '.tf': 'HCL',
});

const MAX_LABEL = 40;

/** The badge language of a path, or null for a file no language owns. */
export function languageOf(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return EXTENSION_LANGUAGE[name.slice(dot).toLowerCase()] ?? null;
}

function shorten(label) {
  if (label.length <= MAX_LABEL) return label;
  // Middle truncation keeps both the start and the suffix, which is where a
  // long directory name usually differs from its siblings.
  const keep = MAX_LABEL - 1;
  return `${label.slice(0, Math.ceil(keep / 2))}…${label.slice(label.length - Math.floor(keep / 2))}`;
}

/**
 * @param {string[]} files repo-relative POSIX paths, as repositoryFiles() returns them
 * @param {{name: string, depth?: number, repository?: {url: string, revision: string}, maxNodes?: number}} options
 * @returns {{document: object, omitted: number}} the document, and how many
 *   directories the depth limit or the node cap left out (never silently: the
 *   CLI prints it, and the root's detail says the tree is cut)
 */
export function repositoryTree(files, { name, depth = 3, repository, maxNodes = 400 }) {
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
  const sorted = [...directories.keys()].sort();
  let kept = sorted.filter((dir) => levelOf(dir) <= depth);
  let omitted = sorted.length - kept.length;
  if (kept.length > maxNodes) {
    // Breadth first: the shallow levels are the ones a reader orients by, so
    // the cap removes whole deepest levels until the tree fits.
    let limit = depth;
    while (kept.length > maxNodes && limit > 0) {
      limit -= 1;
      kept = sorted.filter((dir) => levelOf(dir) <= limit);
    }
    omitted = sorted.length - kept.length;
  }

  const ids = new Map(kept.map((dir, index) => [dir, `d${index}`]));
  const nodes = kept.map((dir) => {
    const entry = directories.get(dir);
    const ranked = [...entry.languages].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const parentDir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    // A directory with nothing of its own cites the first file below it: the
    // inventory found that file at that path, which is the fact being shown.
    const cited = entry.direct[0] ?? files.find((file) => file.startsWith(`${dir}/`));
    return {
      id: ids.get(dir),
      label: shorten(dir === '' ? name : `${dir.slice(dir.lastIndexOf('/') + 1)}/`),
      ...(dir === '' ? {} : { parent: ids.get(parentDir) }),
      kind: 'module',
      detail: `${entry.files} file${entry.files === 1 ? '' : 's'}`,
      ...(ranked.length ? { badge: ranked[0][0] } : {}),
      provenance: 'statically-derived',
      ...(repository && cited ? { sources: [{ path: cited, label: 'inventory' }] } : {}),
    };
  });

  const document = {
    schema_version: 1,
    diagram_type: 'tree',
    meta: {
      title: `${name} directory tree`,
      subtitle: omitted
        ? `Directories to depth ${Math.min(depth, maxDepthOf(kept, levelOf))} from the scanner inventory; ${omitted} deeper director${omitted === 1 ? 'y is' : 'ies are'} not drawn.`
        : 'Directories from the scanner inventory, with the files each holds.',
      ...(repository ? { repository } : {}),
      orientation: 'left-right',
    },
    nodes,
  };
  return { document, omitted };
}

function maxDepthOf(kept, levelOf) {
  return Math.max(0, ...kept.map(levelOf));
}
