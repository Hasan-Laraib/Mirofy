// PHP adapter. Same contract as the others, same rule: NEVER guess.
//
// WHY IT EXISTS: pointed at a PHP repository, Mirofy drew nothing and named
// every `.php` file as unread. Honest, and no use to anybody looking at a
// Laravel or Symfony application.
//
// WHAT IT RESOLVES, AND HOW IT DECIDES. PHP is kind in the way Go is: the
// resolution rule is written down in the repository rather than inferred.
// composer.json maps namespace prefixes to directories (PSR-4), and a `use`
// always names a class by its fully qualified name:
//
//   "App\\": "src/"              composer.json, autoload or autoload-dev
//   use App\Http\Kernel;         -> src/Http/Kernel.php, if that file is there
//   use App\Http\Missing;        -> a Gap: the prefix says this repository
//                                   owns the name, and no file holds it
//   use Illuminate\Support\Str;  -> package:Illuminate\Support, a dependency
//                                   named at two segments (vendor\package)
//   use DateTime;                -> package:php:DateTime, the language's own,
//                                   when nothing in the repository declares it
//
// With an autoload map, the map ALONE says which namespaces are this
// repository's, and Composer loads a file only through an autoload entry. A
// name outside it declared only in files no entry covers is external: a
// committed `_ide_helper.php` declares hundreds of Laravel facades, but the
// class that runs is the vendor's. Declared in a file a classmap, files or
// PSR-0 entry covers, it is a Gap naming the entry, never an edge. Without a map -- no composer.json, or one
// with no PSR-4 -- what the files DECLARE (`namespace` plus `class`,
// `interface`, `trait`, `enum`, `function`, `const`) is the only statement
// there is: a declared name resolves to its file, and a name in a namespace
// the files declare that nothing declares is a Gap, the rule every adapter
// keeps about a published copy of yourself.
//
// `require` and `include` are edges too, read only when the path is a literal:
// `__DIR__ . '/x.php'` (or `dirname(__FILE__)`) is relative to the file's own
// directory, `dirname(__DIR__)` to its parent, and a bare `'lib/x.php'` is
// looked for beside the file and then at the repository root. Composer's
// generated `<vendor-dir>/autoload.php` is a dependency on Composer, not a
// missing file. Anything else is a computed include -- a Gap, because the path
// is whatever the expression evaluates to when the program runs.
import fs from 'node:fs';
import path from 'node:path';
import { repositoryFiles } from '../files.mjs';

export const PHP_EXTENSIONS = Object.freeze(['.php']);

const IDENT = /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/;
const NAME = /^\\?[A-Za-z_\x80-\uffff]/;
// Variables, qualified names (with a trailing `\` for a group use), the
// multi-character operators that decide whether `class` is a declaration, and
// any other single character.
const TOKEN = /\$+[A-Za-z_\x80-\uffff][\w\x80-\uffff]*|\\?[A-Za-z_\x80-\uffff][\w\x80-\uffff]*(?:\\[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)*\\?|\?->|->|::|\S/g;

/** A blank of the same length that keeps every line break where it was. */
const blank = (text) => text.replace(/[^\r\n]/g, ' ');

/**
 * Lex a PHP file into two copies of the same length, line for line:
 *
 *   code   comments, heredoc and nowdoc bodies, and inline HTML blanked;
 *          string literals kept, because an include path is one
 *   mask   the same, with string literals blanked as well -- what `use`,
 *          declarations and brace depth are read from
 *
 * Character by character rather than a regular expression, for the reason
 * go.mjs gives: `//` and `#` inside a string are not comments, and a regex
 * cannot tell. PHP adds four things a naive scanner gets wrong:
 *
 *   - text outside `<?php ... ?>` is HTML, not code;
 *   - `?>` ends PHP mode even inside a `//` or `#` comment;
 *   - `#[` opens an attribute (PHP 8), not a comment;
 *   - a heredoc runs to a line holding only its identifier, which may be
 *     indented (PHP 7.3), and a quote inside one closes nothing.
 *
 * A heredoc's body is blanked in both copies: it is text, and a `use` written
 * inside one is not an import.
 *
 * `<?` followed by whitespace opens PHP only when short_open_tag is on, which
 * is configuration, not source. It is read as HTML and its offset returned, so
 * the scan can say so rather than silently reading nothing.
 *
 * @param {string} source
 * @returns {{code: string, mask: string, shortTags: number[]}}
 */
function lex(source) {
  const code = [];
  const mask = [];
  const shortTags = [];
  const both = (text) => { code.push(text); mask.push(text); };
  let state = 'html'; // html | code | line-comment | block-comment | single | double | backtick
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'html') {
      if (ch === '<' && next === '?') {
        const open = source.slice(i, i + 6);
        if (/^<\?php(?:\s|$)/i.test(open)) { both('     '); i += 4; state = 'code'; continue; }
        if (open.startsWith('<?=')) { both('   '); i += 2; state = 'code'; continue; }
        if (/^<\?\s/.test(open)) shortTags.push(i);
      }
      both(blank(ch));
      continue;
    }
    if (state === 'code') {
      if (ch === '?' && next === '>') { both('; '); i += 1; state = 'html'; continue; }
      if (ch === '/' && next === '/') { both('  '); i += 1; state = 'line-comment'; continue; }
      if (ch === '#' && next !== '[') { both(' '); state = 'line-comment'; continue; }
      if (ch === '/' && next === '*') { both('  '); i += 1; state = 'block-comment'; continue; }
      if (ch === '<' && source.startsWith('<<<', i)) {
        const opener = source.slice(i).match(/^<<<[ \t]*(["']?)([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)\1/);
        if (opener) {
          const end = heredocEnd(source, i + opener[0].length, opener[2]);
          code.push(opener[0]);
          mask.push(blank(opener[0]));
          both(blank(source.slice(i + opener[0].length, end)));
          i = end - 1;
          continue;
        }
      }
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'backtick';
      code.push(ch);
      mask.push(state === 'code' ? ch : ' ');
      continue;
    }
    if (state === 'line-comment') {
      if (ch === '\n') { both(ch); state = 'code'; continue; }
      if (ch === '?' && next === '>') { both('; '); i += 1; state = 'html'; continue; }
      both(blank(ch));
      continue;
    }
    if (state === 'block-comment') {
      if (ch === '*' && next === '/') { both('  '); i += 1; state = 'code'; continue; }
      both(blank(ch));
      continue;
    }
    // Inside a string literal. A backslash escapes the next character, and a
    // PHP string may span lines.
    if (ch === '\\' && next !== undefined) {
      code.push(ch + next);
      mask.push(blank(ch + next));
      i += 1;
      continue;
    }
    if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')
      || (state === 'backtick' && ch === '`')) state = 'code';
    code.push(ch);
    mask.push(blank(ch));
  }
  return { code: code.join(''), mask: mask.join(''), shortTags };
}

/**
 * Where a heredoc body ends: just after the closing identifier, on the first
 * line that holds it (indented or not) followed by anything that cannot
 * continue an identifier. An unclosed heredoc runs to the end of the file,
 * which PHP rejects; reading none of it is the cautious answer.
 */
function heredocEnd(source, from, id) {
  const closing = new RegExp(`^[ \\t]*${id}(?![\\w\\x80-\\uffff])`);
  let lineStart = source.indexOf('\n', from);
  while (lineStart >= 0) {
    lineStart += 1;
    const match = source.slice(lineStart, lineStart + id.length + 256).match(closing);
    if (match) return lineStart + match[0].length;
    lineStart = source.indexOf('\n', lineStart);
  }
  return source.length;
}

/**
 * The file with comments, heredoc bodies and inline HTML blanked, string
 * literals kept. Every newline survives, because every fact cites a line.
 *
 * @param {string} source
 */
export function stripNonCode(source) {
  return lex(source).code;
}

/** Repository-relative POSIX directory of a file, '' for the root. */
const dirOf = (rel) => (path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel));

/** Join a directory and a relative path, or null if it climbs out of the repository. */
function inRepo(dir, specifier) {
  const joined = path.posix.normalize(path.posix.join(dir || '.', specifier));
  if (joined === '..' || joined.startsWith('../') || path.posix.isAbsolute(joined)) return null;
  return joined === '.' ? '' : joined;
}

/**
 * Every PSR-4 root the repository's composer.json files declare, from both
 * `autoload` and `autoload-dev`, as {prefix, dir, manifest} with `dir`
 * repository-relative (resolved against the composer.json that declared it,
 * which is how Composer reads it) and `manifest` that composer.json. A prefix
 * may map to an array of directories; each is a root. The manifest is kept
 * because one composer.json is one class loader, which takes the first
 * directory that holds the file -- while two composer.json files claiming the
 * same prefix have no order between them at all.
 *
 * Longest prefix first, because that is the order Composer's own class loader
 * tries them in: `App\Domain\` is consulted before `App\`. Ties keep the order
 * the files declare them.
 *
 * PSR-0, classmap and `files` are not read: the declaration index in the scan
 * covers what they would. A directory outside the repository is skipped -- it
 * names the machine, not this code. An unreadable or malformed composer.json
 * contributes nothing here; the scan records it as a Gap.
 *
 * @param {string} repoRoot
 * @param {string[]} files repository-relative paths
 * @returns {{prefix: string, dir: string, manifest: string}[]}
 */
export function autoloadRoots(repoRoot, files) {
  const roots = [];
  for (const rel of files) {
    if (path.posix.basename(rel) !== 'composer.json') continue;
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    } catch {
      continue;
    }
    for (const section of ['autoload', 'autoload-dev']) {
      const psr4 = manifest?.[section]?.['psr-4'];
      if (!psr4 || typeof psr4 !== 'object' || Array.isArray(psr4)) continue;
      for (const [prefix, value] of Object.entries(psr4)) {
        for (const dir of Array.isArray(value) ? value : [value]) {
          if (typeof dir !== 'string') continue;
          const resolved = inRepo(dirOf(rel), dir.split('\\').join('/') || '.');
          if (resolved === null) continue;
          const clean = resolved.replace(/\/+$/, '');
          const cleanPrefix = prefix.replace(/^\\+/, '');
          if (!roots.some((root) => root.prefix === cleanPrefix && root.dir === clean)) {
            roots.push({ prefix: cleanPrefix, dir: clean, manifest: rel });
          }
        }
      }
    }
  }
  // Array.prototype.sort is stable, so equal lengths keep declaration order.
  return roots.sort((left, right) => right.prefix.length - left.prefix.length);
}

/**
 * Where each composer.json's generated autoloader lives: `<vendor-dir>/autoload.php`,
 * with `config.vendor-dir` read when it is a string and `vendor` otherwise,
 * relative to that composer.json. The file is generated by `composer install`
 * and is usually not committed, so a `require` of it is a dependency on
 * Composer, not a missing file.
 *
 * @param {string} repoRoot
 * @param {string[]} manifests repository-relative composer.json paths
 * @returns {Set<string>}
 */
function composerAutoloaders(repoRoot, manifests) {
  const found = new Set();
  for (const rel of manifests) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    } catch {
      continue;
    }
    const configured = manifest?.config?.['vendor-dir'];
    const vendor = typeof configured === 'string' && configured ? configured.split('\\').join('/') : 'vendor';
    const target = inRepo(dirOf(rel), `${vendor.replace(/\/+$/, '')}/autoload.php`);
    if (target !== null) found.add(target);
  }
  return found;
}

/**
 * Every path an autoload entry covers, across every composer.json and both
 * `autoload` and `autoload-dev`: PSR-4 and PSR-0 directories, `classmap`
 * entries (directories or files) and `files`. A file is covered when it is an
 * entry or sits under one. Each carries a label naming the entry, so a Gap can
 * say which one would load the file.
 *
 * @param {string} repoRoot
 * @param {string[]} manifests repository-relative composer.json paths
 * @returns {{label: string, covers: (file: string) => boolean}[]}
 */
function autoloadCoverage(repoRoot, manifests) {
  const entries = [];
  for (const rel of manifests) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    } catch {
      continue;
    }
    for (const section of ['autoload', 'autoload-dev']) {
      const block = manifest?.[section];
      if (!block || typeof block !== 'object') continue;
      const paths = [];
      for (const kind of ['psr-4', 'psr-0']) {
        const map = block[kind];
        if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
        for (const value of Object.values(map)) {
          for (const dir of Array.isArray(value) ? value : [value]) paths.push([kind, dir]);
        }
      }
      for (const kind of ['classmap', 'files']) {
        if (Array.isArray(block[kind])) for (const item of block[kind]) paths.push([kind, item]);
      }
      for (const [kind, raw] of paths) {
        if (typeof raw !== 'string') continue;
        const target = inRepo(dirOf(rel), raw.split('\\').join('/') || '.');
        if (target === null) continue;
        const clean = target.replace(/\/+$/, '');
        entries.push({
          label: `${rel} ${section} ${kind} entry "${raw}"`,
          covers: (file) => clean === '' || file === clean || file.startsWith(`${clean}/`),
        });
      }
    }
  }
  return entries;
}

/** Lowercase every segment but the last: a constant's own name is case-sensitive. */
function constKey(name) {
  const cut = name.lastIndexOf('\\');
  return cut < 0 ? name : `${name.slice(0, cut).toLowerCase()}${name.slice(cut)}`;
}

/**
 * Read one file's statements: its `use` imports, its includes, and what it
 * declares. Imports are taken only at namespace level -- a `use` inside a
 * class body is a trait, named relative to the current namespace, and a
 * closure's `use ($x)` captures variables. Neither is an import.
 *
 * @param {string} source
 */
function readFile(source) {
  const { code, mask, shortTags } = lex(source);
  const tokens = [...mask.matchAll(TOKEN)].map((match) => ({ v: match[0], at: match.index }));
  const lower = (index) => (tokens[index]?.v ?? '').toLowerCase();
  const uses = [];
  const includes = [];
  const malformed = [];
  const declared = { classes: [], functions: [], consts: [] };
  const stack = []; // 'namespace' | 'class' | 'block', one per open brace
  let pending = null; // what the next `{` opens
  let namespace = '';
  const qualify = (name) => (namespace ? `${namespace}\\${name}` : name);

  for (let i = 0; i < tokens.length; i += 1) {
    const { v } = tokens[i];
    const word = v.toLowerCase();
    const prev = tokens[i - 1]?.v;
    const member = prev === '::' || prev === '->' || prev === '?->';
    if (v === '{') { stack.push(pending ?? 'block'); pending = null; continue; }
    if (v === '}') { if (stack.pop() === 'namespace') namespace = ''; continue; }
    if (v === ';') { pending = null; continue; }
    if (member) continue;
    const inClass = stack.includes('class');
    const atTop = stack.every((kind) => kind === 'namespace');

    if (word === 'namespace' && atTop) {
      const name = tokens[i + 1]?.v;
      if (name === '{') { namespace = ''; pending = 'namespace'; continue; }
      if (name && NAME.test(name) && !name.endsWith('\\')) {
        namespace = name.replace(/^\\/, '');
        if (tokens[i + 2]?.v === '{') pending = 'namespace';
        i += 1;
      }
      continue;
    }
    if (word === 'class' || word === 'interface' || word === 'trait' || word === 'enum') {
      if (word === 'class' && prev?.toLowerCase() === 'new') { pending = 'class'; continue; }
      const name = tokens[i + 1]?.v ?? '';
      if (!IDENT.test(name)) continue;
      if (word === 'enum' && !['{', ':', 'implements'].includes(lower(i + 2))) continue;
      declared.classes.push(qualify(name));
      pending = 'class';
      i += 1;
      continue;
    }
    if (word === 'function' && !inClass) {
      const at = tokens[i + 1]?.v === '&' ? i + 2 : i + 1;
      const name = tokens[at]?.v ?? '';
      if (IDENT.test(name) && tokens[at + 1]?.v === '(') declared.functions.push(qualify(name));
      continue;
    }
    if (word === 'const' && atTop) {
      // `const A = 1, B = 2;` -- every name at bracket depth 0 before `;`.
      let depth = 0;
      let expectName = true;
      for (let j = i + 1; j < tokens.length && tokens[j].v !== ';'; j += 1) {
        const t = tokens[j].v;
        if (t === '(' || t === '[') depth += 1;
        else if (t === ')' || t === ']') depth -= 1;
        else if (t === ',' && depth === 0) expectName = true;
        else if (expectName && IDENT.test(t) && tokens[j + 1]?.v === '=') {
          declared.consts.push(qualify(t));
          expectName = false;
        }
      }
      continue;
    }
    if (word === 'use' && atTop && (prev === undefined || prev === ';' || prev === '{' || prev === '}')) {
      const parsed = parseUse(tokens, i + 1);
      if (parsed) { uses.push(...parsed.items); i = parsed.end; } else malformed.push(tokens[i].at);
      continue;
    }
    if (['require', 'require_once', 'include', 'include_once'].includes(word) && prev?.toLowerCase() !== 'function') {
      // The expression runs to the `;` (or `?>`) at bracket depth 0. Its text
      // is taken from `code`, where the string literals survived.
      let depth = 0;
      let j = i + 1;
      for (; j < tokens.length; j += 1) {
        const t = tokens[j].v;
        if (t === '(' || t === '[') depth += 1;
        else if (t === ')' || t === ']') depth -= 1;
        if (depth < 0 || (depth === 0 && (t === ';' || t === ','))) break;
      }
      const end = j < tokens.length ? tokens[j].at : code.length;
      includes.push({ keyword: word, at: tokens[i].at, expression: code.slice(tokens[i].at + v.length, end).trim() });
    }
  }
  return { uses, includes, malformed, declared, shortTags };
}

/**
 * Parse a `use` statement from the token after `use` to its `;`. Every form:
 *
 *   use A\B;  use A\B as C, D\E;  use function A\f;  use const A\X;
 *   use A\{B, C\D as E, function f, const X};  use function A\{f, g};
 *
 * Returns null for anything else, which the scan reports rather than skips.
 */
function parseUse(tokens, from) {
  const items = [];
  let j = from;
  const kindAt = (index, fallback) => {
    const word = (tokens[index]?.v ?? '').toLowerCase();
    if ((word === 'function' || word === 'const') && NAME.test(tokens[index + 1]?.v ?? '')) return word;
    return fallback;
  };
  const isName = (index) => NAME.test(tokens[index]?.v ?? '');
  const strip = (name) => name.replace(/^\\/, '');
  let kind = kindAt(j, 'class');
  if (kind !== 'class') j += 1;
  for (;;) {
    if (!isName(j)) return null;
    const head = tokens[j];
    if (head.v.endsWith('\\') && tokens[j + 1]?.v === '{') {
      const prefix = strip(head.v);
      j += 2;
      for (;;) {
        if (tokens[j]?.v === '}') { j += 1; break; }
        // A mixed group names each item's kind; a `use function A\{f, g}`
        // group has one kind for all of them.
        const itemKind = kind === 'class' ? kindAt(j, 'class') : kind;
        if (itemKind !== kind) j += 1;
        if (!isName(j) || tokens[j].v.endsWith('\\')) return null;
        items.push({ kind: itemKind, name: prefix + strip(tokens[j].v), at: tokens[j].at });
        j += 1;
        if ((tokens[j]?.v ?? '').toLowerCase() === 'as') j += 2;
        if (tokens[j]?.v === ',') { j += 1; continue; }
        if (tokens[j]?.v === '}') { j += 1; break; }
        return null;
      }
    } else {
      if (head.v.endsWith('\\')) return null;
      items.push({ kind, name: strip(head.v), at: head.at });
      j += 1;
      if ((tokens[j]?.v ?? '').toLowerCase() === 'as') j += 2;
    }
    if (tokens[j]?.v === ',') { j += 1; continue; }
    if (tokens[j]?.v === ';') return { items, end: j };
    return null;
  }
}

/** The 1-based line holding `offset`. */
function lineAt(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid] <= offset) low = mid; else high = mid - 1;
  }
  return low + 1;
}

// The directory forms: `__DIR__`, `dirname(__FILE__)` (the same directory,
// spelled the pre-5.3 way) and `dirname(__DIR__)` (its parent). Group 1 is
// the form, groups 2 and 3 the literal.
const DIR_INCLUDE = /^(__DIR__|dirname\(\s*__FILE__\s*\)|dirname\(\s*__DIR__\s*\))\s*\.\s*(?:'([^'\\]*)'|"([^"\\$]*)")$/i;
const BARE_INCLUDE = /^()(?:'([^'\\]*)'|"([^"\\$]*)")$/;

export const phpAdapter = {
  id: 'php',
  async scan({ repoRoot }) {
    const facts = [];
    const gaps = [];
    const all = repositoryFiles(repoRoot);
    const sources = all.filter((file) => PHP_EXTENSIONS.includes(path.extname(file).toLowerCase()));
    if (!sources.length) return { facts, gaps, inventory: [] };
    const manifests = all.filter((file) => path.posix.basename(file) === 'composer.json');
    const inventory = [...sources, ...manifests];

    for (const rel of manifests) {
      try {
        JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
      } catch (error) {
        // Its autoload map is unknown, so every name it would have mapped is
        // resolved without it. Said here, once, at the file that caused it.
        gaps.push({ path: rel, reason: `could not be read as JSON: ${error.message}` });
      }
    }
    const roots = autoloadRoots(repoRoot, manifests);
    const present = new Set(all);

    // Read every file first: the declaration index is the whole repository's.
    const read = [];
    for (const rel of sources) {
      let source;
      try {
        source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch (error) {
        gaps.push({ path: rel, reason: `could not be read: ${error.message}` });
        continue;
      }
      const lineStarts = [0];
      for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') lineStarts.push(i + 1);
      read.push({ rel, lineStarts, ...readFile(source) });
    }

    // Class and function names are case-insensitive in PHP; a constant's own
    // name is not.
    const index = { class: new Map(), function: new Map(), const: new Map() };
    const add = (map, key, rel) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(rel); };
    // Which top-level namespaces this repository owns. With an autoload map,
    // only the map says so: a committed `_ide_helper.php` declares hundreds of
    // classes under `namespace Illuminate\Support\Facades { ... }`, and taking
    // declarations at their word would make Laravel itself "ours" -- every
    // Illuminate import a gap. Without one, the declarations are the only
    // statement there is.
    const prefixes = roots.map((root) => root.prefix).filter(Boolean);
    const mapped = prefixes.length > 0;
    const ownRoots = new Set(prefixes.map((prefix) => prefix.split('\\')[0].toLowerCase()));
    for (const { rel, declared } of read) {
      for (const name of declared.classes) add(index.class, name.toLowerCase(), rel);
      for (const name of declared.functions) add(index.function, name.toLowerCase(), rel);
      for (const name of declared.consts) add(index.const, constKey(name), rel);
      if (mapped) continue;
      for (const name of [...declared.classes, ...declared.functions, ...declared.consts]) {
        if (name.includes('\\')) ownRoots.add(name.split('\\')[0].toLowerCase());
      }
    }
    const autoloaders = composerAutoloaders(repoRoot, manifests);
    const coverage = autoloadCoverage(repoRoot, manifests);

    for (const { rel, lineStarts, uses, includes, malformed, shortTags } of read) {
      const record = (object, line) => facts.push({
        subject: rel,
        predicate: 'depends-on',
        object,
        provenance: 'statically-derived',
        location: { path: rel, lines: [line, line] },
      });
      const gap = (reason) => gaps.push({ path: rel, reason });

      for (const at of shortTags) {
        gap(`short open tag at line ${lineAt(lineStarts, at)}; whether it opens PHP is the short_open_tag `
          + 'setting, which is configuration, so what follows it was read as HTML');
      }
      for (const at of malformed) {
        gap(`use at line ${lineAt(lineStarts, at)} is not in a form this adapter reads`);
      }

      for (const { kind, name, at } of uses) {
        const line = lineAt(lineStarts, at);
        const label = kind === 'class' ? 'use' : `use ${kind}`;
        const unresolved = (why) => gap(`${label} at line ${line} names ${name}, ${why}`);

        // PSR-4 applies to classes only: functions and constants are never
        // autoloaded. Composer tries the longest matching prefix first, and a
        // shorter one when the longer finds no file.
        if (kind === 'class') {
          const expected = [];
          let settled = false;
          for (const prefix of [...new Set(roots.map((root) => root.prefix))]) {
            if (prefix && !name.startsWith(prefix)) continue;
            const tail = `${name.slice(prefix.length).split('\\').join('/')}.php`;
            const owners = roots.filter((root) => root.prefix === prefix)
              .map((root) => ({ manifest: root.manifest, file: inRepo(root.dir, tail) }))
              .filter((owner) => owner.file !== null);
            const candidates = owners.map((owner) => owner.file);
            // One composer.json is one class loader, and it takes the first of
            // its own directories that holds the file -- an order it declares.
            // Two composer.json files claiming one prefix have no order.
            const firstPerManifest = new Map();
            for (const owner of owners) {
              if (present.has(owner.file) && !firstPerManifest.has(owner.manifest)) {
                firstPerManifest.set(owner.manifest, owner.file);
              }
            }
            const hits = [...new Set(firstPerManifest.values())];
            if (hits.length > 1) {
              unresolved(`which autoload prefix ${prefix || '""'} maps to a file in more than one composer.json `
                + `(${hits.join(', ')})`);
              settled = true;
              break;
            }
            if (hits.length === 1) { record(hits[0], line); settled = true; break; }
            // The empty prefix is a fallback, not a claim of ownership: a name
            // it cannot find may still belong to a package.
            if (prefix) expected.push(...candidates);
          }
          if (settled) continue;
          if (expected.length) {
            unresolved(`which the composer autoload map places at ${expected.join(' or ')}, and no file is there`);
            continue;
          }
        }

        const key = kind === 'const' ? constKey(name) : name.toLowerCase();
        let declaring = [...(index[kind].get(key) ?? [])].sort();
        // With an autoload map, Composer loads a file only through an autoload
        // entry. A declaration in a file no entry covers -- an IDE stub such as
        // `_ide_helper.php`, a copied file -- is not the class that runs, so
        // it is ignored and the name is read as external. One in a file a
        // classmap, files or PSR-0 entry covers may well be what runs, but
        // this adapter does not resolve those entries: a Gap naming the entry.
        // Functions and constants are never PSR-4 autoloaded, so for them
        // "inside the map" means inside a mapped namespace.
        if (declaring.length && mapped && !prefixes.some((prefix) => name.startsWith(prefix))) {
          const covered = declaring.map((file) => ({ file, entry: coverage.find((item) => item.covers(file)) }))
            .filter((item) => item.entry);
          if (covered.length) {
            unresolved(`which is declared here in ${covered.map((item) => item.file).join(', ')}, but outside `
              + `the autoload map: ${covered.map((item) => item.entry.label).join(', ')} loads it, `
              + 'and this adapter does not resolve that entry');
            continue;
          }
          declaring = [];
        }
        if (declaring.length === 1) { record(declaring[0], line); continue; }
        if (declaring.length > 1) {
          unresolved(`which more than one file here declares (${declaring.join(', ')})`);
          continue;
        }
        const segments = name.split('\\');
        if (segments.length === 1) { record(`package:php:${name}`, line); continue; }
        if (ownRoots.has(segments[0].toLowerCase())) {
          unresolved(`which is in namespace ${segments[0]} that this repository declares, `
            + 'but no file here declares it');
          continue;
        }
        record(`package:${segments.slice(0, 2).join('\\')}`, line);
      }

      const here = dirOf(rel);
      for (const { keyword, at, expression } of includes) {
        const line = lineAt(lineStarts, at);
        // `require('x.php')` and `require 'x.php'` are the same statement.
        const bare = expression.replace(/^\(\s*([\s\S]*?)\s*\)$/, '$1');
        const fromDir = bare.match(DIR_INCLUDE);
        const literal = fromDir ? null : bare.match(BARE_INCLUDE);
        if (!fromDir && !literal) {
          gap(`${keyword} at line ${line} is a computed include (${expression || 'nothing named'}): `
            + 'the path is whatever the expression evaluates to when the program runs, which is not in the source');
          continue;
        }
        const specifier = (fromDir ?? literal)[2] ?? (fromDir ?? literal)[3] ?? '';
        const names = `${keyword} at line ${line} names ${JSON.stringify(specifier)}, which`;
        if (fromDir) {
          // `dirname(__DIR__)` is the parent of the file's directory.
          const base = /^dirname\(\s*__DIR__\s*\)$/i.test(fromDir[1]) ? inRepo(here, '..') : here;
          if (base === null) { gap(`${names} climbs above the repository root`); continue; }
          // __DIR__ has no trailing slash, so `__DIR__ . 'x.php'` is `<dir>x.php`:
          // a different name, not a file in that directory.
          if (!specifier.startsWith('/')) {
            gap(`${names} is joined to ${fromDir[1]} without a separating /, so it does not name a file `
              + `inside ${base || 'the repository root'}`);
            continue;
          }
          const target = inRepo(base, `./${specifier.replace(/^\/+/, '')}`);
          if (target === null) { gap(`${names} climbs above the repository root`); continue; }
          if (autoloaders.has(target)) { record('package:php:composer-autoload', line); continue; }
          if (present.has(target)) record(target, line);
          else gap(`${names} is not at ${target}`);
          continue;
        }
        const candidates = path.posix.isAbsolute(specifier) || /^[A-Za-z]:/.test(specifier) ? []
          : [inRepo(here, specifier), inRepo('', specifier)];
        if (candidates.some((candidate) => candidate && autoloaders.has(candidate))) {
          record('package:php:composer-autoload', line);
          continue;
        }
        const hit = candidates.find((candidate) => candidate && present.has(candidate));
        if (hit) record(hit, line);
        else gap(`${names} is not beside ${rel} or at the repository root`);
      }
    }

    return { facts, gaps, inventory };
  },
};
