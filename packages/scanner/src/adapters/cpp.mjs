// C and C++ include adapter. Same contract as the others, same rule: NEVER guess.
//
// WHY IT EXISTS: pointed at a C or C++ repository, Mirofy drew nothing and
// named every `.c`, `.h` and `.cpp` file as unread. Honest, and no use to
// anybody looking at the largest body of systems code there is.
//
// WHY THIS ONE IS HARDER TO KEEP HONEST. Every other language writes its
// resolution rule into the source or a manifest beside it. C does not: where
// `#include "x.h"` lands is decided by `-I` flags handed to the compiler, which
// live in a build system, which may generate them. So the adapter resolves an
// include only against things that are actually in the repository:
//
//   #include "b.h"       the including file's directory, then the include
//                        directories the build files name -- the order every
//                        C compiler uses for the quoted form
//   #include <stdio.h>   the include directories only (the angle form never
//                        looks beside the file); not found there, it is a
//                        system or third-party header, named and not drawn
//   #include MACRO       a computed include -- a Gap, because the header is
//                        whatever the preprocessor makes of the macro
//
// The quoted form not resolving is a Gap, not "probably a system header": the
// quotes say the author expected a file they control, and it is not where any
// lookup this adapter can justify would find it.
//
// Include directories come from `CMakeLists.txt` and `compile_commands.json`
// (see includeSearchPaths). Only literal relative paths are read, plus the
// directory of the CMakeLists.txt itself when a path is spelled through
// `${CMAKE_CURRENT_SOURCE_DIR}`, bare or wrapped in `$<BUILD_INTERFACE:...>`.
// Any other variable or generator expression is skipped, which narrows lookup and is
// not itself a Gap -- an include that then fails to resolve is the Gap, at the
// line that names it, which is where a reader can act on it.
import fs from 'node:fs';
import path from 'node:path';
import { repositoryFiles } from '../files.mjs';
import { posixPath } from '../adapter.mjs';

export const CPP_EXTENSIONS = Object.freeze([
  '.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx', '.ipp', '.inl',
]);

const IDENT_CHAR = /[A-Za-z0-9_]/;

/**
 * Blank out comments so an include inside one is not a fact.
 *
 * Character by character rather than a regular expression, for the same reason
 * as go.mjs: `//` inside a string literal is not a comment, and a regex cannot
 * tell. C++ adds three things a naive scanner gets wrong:
 *
 *   - raw strings, `R"x( ... )x"`, which may hold a bare quote and `/*`;
 *   - digit separators, `1'000`, where a quote opens no character literal;
 *   - a line comment ending in a backslash continues onto the next line.
 *
 * A string or character literal cannot span a line in C, so a newline closes
 * one. That keeps an apostrophe in `#error don't` from swallowing the file.
 *
 * Newlines are preserved exactly, because every fact cites a line number.
 *
 * @param {string} source
 */
export function stripComments(source) {
  const out = [];
  let state = 'code'; // code | line-comment | block-comment | quote | char
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line-comment'; out.push('  '); i += 1; continue; }
      if (ch === '/' && next === '*') { state = 'block-comment'; out.push('  '); i += 1; continue; }
      if (ch === '"' && isRawStringStart(source, i)) {
        const open = source.indexOf('(', i + 1);
        const delimiter = open < 0 ? null : source.slice(i + 1, open);
        // A delimiter is at most 16 characters with no spaces or parens. If
        // this is not one, it was not a raw string; read it as a plain quote.
        if (delimiter !== null && delimiter.length <= 16 && !/[\s()\\]/.test(delimiter)) {
          const close = source.indexOf(`)${delimiter}"`, open + 1);
          const end = close < 0 ? source.length : close + delimiter.length + 2;
          out.push(source.slice(i, end));
          i = end - 1;
          continue;
        }
      }
      if (ch === '"') state = 'quote';
      else if (ch === "'" && !isDigitSeparator(source, i)) state = 'char';
      out.push(ch);
      continue;
    }
    if (state === 'line-comment') {
      if (ch === '\n') {
        // `// a \` continues the comment: line splicing happens before
        // comments are removed.
        const before = source[i - 1] === '\r' ? source[i - 2] : source[i - 1];
        if (before !== '\\') state = 'code';
        out.push(ch);
        continue;
      }
      out.push(ch === '\r' ? ch : ' ');
      continue;
    }
    if (state === 'block-comment') {
      if (ch === '*' && next === '/') { state = 'code'; out.push('  '); i += 1; continue; }
      out.push(ch === '\n' || ch === '\r' ? ch : ' ');
      continue;
    }
    // Inside a string or character literal.
    if (ch === '\\' && next !== '\n' && next !== '\r') { out.push(ch, next ?? ''); i += 1; continue; }
    if (ch === '\n' || (state === 'quote' && ch === '"') || (state === 'char' && ch === "'")) state = 'code';
    out.push(ch);
  }
  return out.join('');
}

/** Is the `"` at `index` the opening quote of a raw string (R, LR, uR, UR, u8R)? */
function isRawStringStart(source, index) {
  const prefix = source.slice(Math.max(0, index - 3), index).match(/(?:u8|[uUL])?R$/);
  if (!prefix) return false;
  const before = source[index - prefix[0].length - 1];
  return before === undefined || !IDENT_CHAR.test(before);
}

/** Is the `'` at `index` a C++14 digit separator, as in `1'000'000`? */
function isDigitSeparator(source, index) {
  let start = index;
  while (start > 0 && /[A-Za-z0-9_.']/.test(source[start - 1])) start -= 1;
  // Inside a token that starts with a digit: a number, so the quote separates
  // digits. `u8'x'` and `L'x'` start with a letter and are real literals.
  return start < index && /[0-9]/.test(source[start]);
}

/**
 * Split a CMake argument list into words, keeping quoted words whole.
 *
 * @param {string} text
 */
function cmakeWords(text) {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => (m[1] ?? m[2]));
}

/** Blank CMake comments: `# ...` to end of line, and `#[[ ... ]]` brackets. */
function stripCmakeComments(text) {
  let out = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuote) {
      if (ch === '\\') { out += ch + (text[i + 1] ?? ''); i += 1; continue; }
      if (ch === '"') inQuote = false;
      out += ch;
      continue;
    }
    if (ch === '"') { inQuote = true; out += ch; continue; }
    if (ch !== '#') { out += ch; continue; }
    const bracket = text.slice(i + 1).match(/^\[(=*)\[/);
    let end;
    if (bracket) {
      const close = text.indexOf(`]${bracket[1]}]`, i);
      end = close < 0 ? text.length : close + bracket[1].length + 2;
    } else {
      end = text.indexOf('\n', i);
      if (end < 0) end = text.length;
    }
    out += text.slice(i, end).replace(/[^\n]/g, ' ');
    i = end - 1;
  }
  return out;
}

const CMAKE_KEYWORDS = new Set(['SYSTEM', 'AFTER', 'BEFORE', 'PUBLIC', 'PRIVATE', 'INTERFACE']);
const CMAKE_INCLUDE_CALL = /\b(target_include_directories|include_directories)\s*\(/gi;

/** Split a compile command string into arguments, honouring simple quoting. */
function commandWords(command) {
  return [...String(command).matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]);
}

// The two variables that mean "the directory of this CMakeLists.txt" outside a
// function or macro body. Inside one, they mean the CALLER's directory (or the
// file that defined it), which only evaluating CMake can say -- so calls there
// are skipped. PROJECT_SOURCE_DIR and CMAKE_SOURCE_DIR are not on this list:
// they depend on which project() and which top-level build is in effect.
// The tail must be empty or start with `/`: CMake concatenates, so
// `${CMAKE_CURRENT_SOURCE_DIR}include` is `libinclude`, a directory beside
// this one rather than inside it, and is skipped rather than reinterpreted.
const CMAKE_HERE = /^\$\{(?:CMAKE_CURRENT_SOURCE_DIR|CMAKE_CURRENT_LIST_DIR)\}((?:\/[^$]*)?)$/;
const CMAKE_BLOCK = /\b(function|macro|endfunction|endmacro)\s*\(/gi;

/**
 * The [start, end) offsets of every function() and macro() body, so an include
 * call written inside one can be told apart from one CMake runs where it sits.
 *
 * @param {string} text comment-stripped CMake
 */
function cmakeBodies(text) {
  const spans = [];
  let depth = 0;
  let start = 0;
  for (const match of text.matchAll(CMAKE_BLOCK)) {
    const word = match[1].toLowerCase();
    if (word === 'function' || word === 'macro') {
      if (depth === 0) start = match.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) spans.push([start, match.index]);
    }
  }
  // An unclosed body runs to the end of the file, which is what CMake would
  // reject; skipping its calls is the cautious reading.
  if (depth > 0) spans.push([start, text.length]);
  return spans;
}

/**
 * Where includes are looked up, as repository-relative POSIX paths ('' is the
 * root): `dirs` for both forms, and `quoteDirs` for the quoted form only.
 *
 * Read from two places, and only what they state literally:
 *
 *   CMakeLists.txt         include_directories(...) and
 *                          target_include_directories(<target> ... <dirs>),
 *                          relative to the directory of that CMakeLists.txt,
 *                          which is how CMake resolves a relative path
 *   compile_commands.json  -I and -isystem (both forms) and -iquote (the
 *                          quoted form only, as the compiler applies it),
 *                          resolved against each entry's `directory`, kept
 *                          only if inside the repository
 *
 * Anything else built from `${...}` or `$<...>` is skipped rather than
 * expanded: evaluating CMake is configuration, not source, and a half-evaluated
 * variable is a guess. The one exception is a word that is exactly
 * `${CMAKE_CURRENT_SOURCE_DIR}` or `${CMAKE_CURRENT_LIST_DIR}` followed by a
 * literal tail, outside any function or macro: there both name the directory
 * the CMakeLists.txt is in, which the repository states. Absolute paths are
 * skipped in CMake (they point at the machine, not the repository). An
 * unreadable or malformed file contributes nothing -- that only narrows
 * lookup, and an include that then does not resolve is a Gap at its own line.
 *
 * These are POOLED across every build file in the repository rather than kept
 * per target, which is why a header found in two of them is a Gap.
 *
 * @param {string} repoRoot
 * @param {string[]} files repository-relative paths
 * @returns {{dirs: string[], quoteDirs: string[]}}
 */
export function includeSearchPaths(repoRoot, files) {
  const dirs = [];
  const quoteDirs = [];
  const add = (list, rel) => {
    const trimmed = rel.length > 1 ? rel.replace(/\/+$/, '') : rel;
    const clean = trimmed === '.' || trimmed === './' ? '' : trimmed;
    if (clean === '..' || clean.startsWith('../') || path.posix.isAbsolute(clean)) return;
    if (!list.includes(clean)) list.push(clean);
  };
  for (const rel of files) {
    const base = path.posix.basename(rel);
    const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    let text;
    if (base !== 'CMakeLists.txt' && base !== 'compile_commands.json') continue;
    try {
      text = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    } catch {
      continue;
    }
    if (base === 'CMakeLists.txt') {
      const clean = stripCmakeComments(text);
      const bodies = cmakeBodies(clean);
      for (const call of clean.matchAll(CMAKE_INCLUDE_CALL)) {
        if (bodies.some(([from, to]) => call.index >= from && call.index < to)) continue;
        const open = call.index + call[0].length;
        const close = clean.indexOf(')', open);
        if (close < 0) continue;
        let words = cmakeWords(clean.slice(open, close));
        if (call[1].toLowerCase() === 'target_include_directories') words = words.slice(1);
        for (const written of words) {
          if (CMAKE_KEYWORDS.has(written) || !written) continue;
          // `$<BUILD_INTERFACE:X>` is X while this project builds, which is the
          // only build the repository is evidence for. hiredis names its own
          // root this way, and skipping it filed every `<hiredis.h>` in its
          // examples as a third-party package. X is then read by the same rule
          // as any word, so only the `${CMAKE_CURRENT_SOURCE_DIR}` form gets
          // through: a relative X inside the expression is not made absolute
          // the way a plain word is, a `;` makes it a list, and a nested
          // expression is evaluation. `$<INSTALL_INTERFACE:...>` is a path
          // under the install prefix, never in the repository, so it stays
          // skipped with every other expression.
          const unwrapped = written.match(/^\$<BUILD_INTERFACE:([^<>;]*)>$/);
          const word = unwrapped ? unwrapped[1] : written;
          const local = word.match(CMAKE_HERE);
          if (local) {
            // `${CMAKE_CURRENT_SOURCE_DIR}/include` is `include`, here.
            add(dirs, path.posix.normalize(path.posix.join(here || '.', `./${posixPath(local[1])}`)));
            continue;
          }
          if (word.includes('$') || unwrapped) continue;
          if (path.posix.isAbsolute(word) || path.win32.isAbsolute(word)) continue;
          add(dirs, path.posix.normalize(path.posix.join(here, posixPath(word))));
        }
      }
      continue;
    }
    let entries;
    try {
      entries = JSON.parse(text);
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    const ccDir = path.join(repoRoot, here);
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const args = Array.isArray(entry.arguments) ? entry.arguments.map(String)
        : (typeof entry.command === 'string' ? commandWords(entry.command) : []);
      const workDir = typeof entry.directory === 'string' ? path.resolve(ccDir, entry.directory) : ccDir;
      for (let i = 0; i < args.length; i += 1) {
        const flag = ['-isystem', '-iquote', '-I'].find((name) => args[i].startsWith(name));
        if (!flag) continue;
        let value = args[i].slice(flag.length);
        if (!value) { value = args[i + 1] ?? ''; i += 1; }
        if (!value) continue;
        const relative = path.relative(repoRoot, path.resolve(workDir, value));
        if (path.isAbsolute(relative)) continue; // another drive entirely
        add(flag === '-iquote' ? quoteDirs : dirs, posixPath(relative));
      }
    }
  }
  return { dirs, quoteDirs };
}

/**
 * The include directories that apply to BOTH include forms -- every source
 * includeSearchPaths reads except `-iquote`.
 *
 * @param {string} repoRoot
 * @param {string[]} files repository-relative paths
 * @returns {string[]}
 */
export function includeDirs(repoRoot, files) {
  return includeSearchPaths(repoRoot, files).dirs;
}

// The headers ISO C (through C23) and ISO C++ (through C++23) define. Used for
// one decision only: a QUOTED include that resolves nowhere in the repository.
// The quoted form falls back to the angle-form search when nothing is beside
// the file, so `#include "limits.h"` (hiredis's sds.c) is the standard header
// by the language's own rule, and recording it as a Gap was a false gap. Any
// other unresolved quoted name is still a Gap: only for these names does the
// standard say what the fallback finds.
const STANDARD_HEADERS = new Set([
  // C
  'assert.h', 'complex.h', 'ctype.h', 'errno.h', 'fenv.h', 'float.h', 'inttypes.h', 'iso646.h',
  'limits.h', 'locale.h', 'math.h', 'setjmp.h', 'signal.h', 'stdalign.h', 'stdarg.h', 'stdatomic.h',
  'stdbit.h', 'stdbool.h', 'stdckdint.h', 'stddef.h', 'stdint.h', 'stdio.h', 'stdlib.h',
  'stdnoreturn.h', 'string.h', 'tgmath.h', 'threads.h', 'time.h', 'uchar.h', 'wchar.h', 'wctype.h',
  // C++ wrappers of the C headers
  'cassert', 'ccomplex', 'cctype', 'cerrno', 'cfenv', 'cfloat', 'cinttypes', 'ciso646', 'climits',
  'clocale', 'cmath', 'csetjmp', 'csignal', 'cstdalign', 'cstdarg', 'cstdbool', 'cstddef', 'cstdint',
  'cstdio', 'cstdlib', 'cstring', 'ctgmath', 'ctime', 'cuchar', 'cwchar', 'cwctype',
  // C++
  'algorithm', 'any', 'array', 'atomic', 'barrier', 'bit', 'bitset', 'charconv', 'chrono', 'codecvt',
  'compare', 'complex', 'concepts', 'condition_variable', 'coroutine', 'deque', 'exception',
  'execution', 'expected', 'filesystem', 'flat_map', 'flat_set', 'format', 'forward_list', 'fstream',
  'functional', 'future', 'generator', 'initializer_list', 'iomanip', 'ios', 'iosfwd', 'iostream',
  'istream', 'iterator', 'latch', 'limits', 'list', 'locale', 'map', 'mdspan', 'memory',
  'memory_resource', 'mutex', 'new', 'numbers', 'numeric', 'optional', 'ostream', 'print', 'queue',
  'random', 'ranges', 'ratio', 'regex', 'scoped_allocator', 'semaphore', 'set', 'shared_mutex',
  'source_location', 'span', 'spanstream', 'sstream', 'stack', 'stacktrace', 'stdexcept',
  'stdfloat', 'stop_token', 'streambuf', 'string', 'string_view', 'strstream', 'syncstream',
  'system_error', 'thread', 'tuple', 'type_traits', 'typeindex', 'typeinfo', 'unordered_map',
  'unordered_set', 'utility', 'valarray', 'variant', 'vector', 'version',
]);

const INCLUDE = /^\s*#\s*include(_next)?\b\s*(.*)$/;

/** Join a directory and an include path, or null if it climbs out of the repository. */
function inRepo(dir, specifier) {
  if (path.posix.isAbsolute(specifier)) return null;
  const joined = path.posix.normalize(path.posix.join(dir || '.', specifier));
  if (joined === '..' || joined.startsWith('../')) return null;
  return joined;
}

export const cppAdapter = {
  id: 'cpp',
  async scan({ repoRoot }) {
    const facts = [];
    const gaps = [];
    const all = repositoryFiles(repoRoot);
    const inventory = all.filter((file) => CPP_EXTENSIONS.includes(path.extname(file).toLowerCase()));
    if (!inventory.length) return { facts, gaps, inventory };

    // Any file can be included -- `.def`, `.inc`, generated tables -- so the
    // lookup is against every file in the repository, not only the inventory.
    const present = new Set(all);
    const { dirs, quoteDirs } = includeSearchPaths(repoRoot, all);
    // -iquote directories are searched for the quoted form only, as the
    // compiler does; the angle form never sees them.
    const inIncludeDirs = (specifier, quotedForm) => [...new Set(
      (quotedForm ? [...quoteDirs, ...dirs] : dirs)
      .map((dir) => inRepo(dir, specifier))
      .filter((candidate) => candidate !== null && present.has(candidate)))];

    for (const rel of inventory) {
      let source;
      try {
        source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch (error) {
        gaps.push({ path: rel, reason: `could not be read: ${error.message}` });
        continue;
      }
      const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      // CRLF as well as LF: a Windows checkout is not a different language.
      const lines = stripComments(source).split(/\r?\n/);

      lines.forEach((line, index) => {
        const lineNumber = index + 1;
        const match = line.match(INCLUDE);
        if (!match) return;
        const directive = match[1] ? '#include_next' : '#include';
        const rest = match[2].trim();
        const gap = (why) => gaps.push({ path: rel, reason: `${directive} at line ${lineNumber} ${why}` });
        const record = (object) => facts.push({
          subject: rel,
          predicate: 'depends-on',
          object,
          provenance: 'statically-derived',
          location: { path: rel, lines: [lineNumber, lineNumber] },
        });

        const quoted = rest.match(/^"([^"]+)"/);
        const angled = quoted ? null : rest.match(/^<([^>]+)>/);
        if (!quoted && !angled) {
          gap(`is a computed include (${rest || 'nothing named'}): the header is whatever `
            + 'the preprocessor makes of it, which is not in the source');
          return;
        }
        if (match[1]) {
          // include_next resumes the search AFTER the directory this header
          // was itself found in, which is decided by the compiler's include
          // path. That order is exactly what this adapter does not have.
          gap(`names ${rest}, and include_next continues a search whose order is set by `
            + 'compiler flags, not by the source');
          return;
        }
        const specifier = posixPath((quoted ?? angled)[1].trim());

        if (quoted) {
          const beside = inRepo(here, specifier);
          if (beside !== null && present.has(beside)) { record(beside); return; }
        }
        const hits = inIncludeDirs(specifier, Boolean(quoted));
        if (hits.length === 1) { record(hits[0]); return; }
        if (hits.length > 1) {
          // Which wins is decided by the order of -I flags, and the union of
          // every build file in a repository has no order a compiler sees.
          gap(`names ${specifier}, which is in more than one include directory `
            + `(${hits.join(', ')}); which one the compiler takes depends on flag order`);
          return;
        }
        if (angled || STANDARD_HEADERS.has(specifier)) {
          // Not in the repository: a system or third-party header, by the
          // language's own lookup rule. Named, never drawn as a file.
          record(`package:cpp:${specifier}`);
          return;
        }
        gap(`names "${specifier}", which is not beside ${rel} or in any include `
          + 'directory the build files declare');
      });
    }

    return { facts, gaps, inventory };
  },
};
