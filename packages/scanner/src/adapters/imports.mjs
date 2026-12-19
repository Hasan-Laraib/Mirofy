// TS/JS import adapter (row 2.8): the module dependency graph, from real
// source, statically derived.
//
// This is a tokenizer-level extractor, not a parser — deliberately. Row 6.9
// forbids runtime dependencies, and a hand-rolled full parser would be a
// larger liability than the honesty rule allows. The line is drawn exactly
// where the scanner rule draws it:
//
//   - an import whose specifier is a string literal is a fact;
//   - an import whose specifier is computed is a Gap with the line;
//   - a literal specifier that resolves to no file is a Gap, never a
//     fabricated path;
//   - text inside comments and string literals is stripped before matching,
//     so a commented-out import is nothing at all.
//
// What it deliberately does not attempt: JSX-specific syntax, decorators,
// or TypeScript type-only re-export edge cases beyond `export ... from`.
// Files this extractor cannot read at all become Gaps.

import fs from 'node:fs';
import path from 'node:path';
import { posixPath } from '../adapter.mjs';
import { repositoryFiles } from '../files.mjs';

export const SOURCE_EXTENSIONS = Object.freeze(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx']);

// The walk and the ignore rules live in ../files.mjs so that this adapter and
// the coverage denominator cannot disagree about what files exist. They did:
// the scan counted only what adapters had examined, so a repository this
// adapter cannot read reported a denominator of zero rather than a list of
// files nothing looked at.
function* walk(root) {
  for (const file of repositoryFiles(root)) {
    if (SOURCE_EXTENSIONS.includes(path.extname(file))) yield file;
  }
}

// Blank out comments, string and template text, and regex bodies, keeping
// every character position and every newline, so an offset in the result is
// the same offset in the source and line numbers survive. The QUOTES of plain
// strings are kept so import specifiers remain findable; an import's own
// specifier is re-read from the original text.
//
// This is a small lexer, not a character filter, because a filter cannot tell
// what a quote means. Each of these once put the old one in the wrong state
// for the rest of the file:
//
//   - a regex literal: /^\| `([^`]+)` \|$/ holds three backticks, and read as
//     template delimiters they inverted code and text for the next 160 lines
//     of mirofy.mjs, hiding eight computed imports;
//   - a template substitution: `a ${ `b` } c` nests, and the expression
//     inside ${...} is code -- an import() there is an import;
//   - an escape before a newline (a line continuation) used to eat it, and
//     every line number after it was off by one.
//
// Whether a slash starts a regex or divides is decided the way the language
// does: by the token before it. After a value (a name, a number, a literal,
// or a closing bracket or parenthesis) it divides; anywhere else it opens a
// regex. A slash that cannot be closed on its own line is not a regex. The
// known misreads are syntactic corners -- `if (x) /re/` and a regex directly
// after `++`. Usually that costs one line; if the misread span holds a
// backtick, a template opens there and runs to the next backtick, and when
// none closes it the file is reported as a Gap ("template literal ... never
// closes") rather than read wrongly in silence.
//
// A quote left open at the end of its line closes there: JavaScript allows no
// newline in a '...' or "..." string, and the apostrophe in JSX text such as
// <p>Don't</p> must not swallow everything after it.

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await', 'extends', 'default']);
const WORD_CHAR = /[\p{ID_Continue}$\u200c\u200d]/u;

/**
 * If a regex literal starts at `start` (a slash), return the index just past
 * its flags; otherwise null.
 *
 * `failed` keeps the lexer linear. A candidate that never closes scans to the
 * end of its line, and in a minified file that line is the file: a run of
 * such slashes was quadratic (400 KB of `x=(/[a;` took a minute). The scan's
 * whole state at a position is just "inside a character class or not", so a
 * failed scan records, for every position it stood on, which state failed
 * from there (bit 1 outside a class, bit 2 inside). A later scan that stands
 * on a recorded position in the same state would repeat the same steps to the
 * same failure, so it stops. Each (position, state) is recorded once.
 *
 * @param {string} source @param {number} start @param {Uint8Array} failed
 */
function regexEnd(source, start, failed) {
  let i = start + 1;
  let inClass = false;
  const visited = [];
  const fail = () => {
    for (let k = 0; k < visited.length; k += 2) failed[visited[k]] |= visited[k + 1];
    return null;
  };
  while (i < source.length) {
    const ch = source[i];
    const state = inClass ? 2 : 1;
    if (failed[i] & state) return fail();
    visited.push(i, state);
    if (ch === '\n' || ch === '\r') return fail();
    // An escape never reaches past the line: `\\` then a newline is no regex.
    if (ch === '\\') {
      const escaped = source[i + 1];
      if (escaped === '\n' || escaped === '\r') return fail();
      i += 2; continue;
    }
    if (inClass) { if (ch === ']') inClass = false; }
    else if (ch === '[') inClass = true;
    else if (ch === '/') {
      i += 1;
      while (i < source.length && WORD_CHAR.test(source[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return fail();
}

/** @param {string} source */
export function stripNonCode(source) {
  return lexJavaScript(source).code;
}

/**
 * The lexer behind stripNonCode, also saying whether the file ENDED inside a
 * construct -- a block comment or a template literal that never closes. Then
 * everything after its opening was read as text, so the imports there are
 * unknown, and the adapter records that as a Gap rather than as nothing.
 *
 * @param {string} source
 * @returns {{code: string, unterminated: {kind: 'block comment' | 'template literal' | 'string', offset: number} | null}}
 */
export function lexJavaScript(source) {
  const out = [];
  /** @type {{kind: 'block comment' | 'template literal' | 'string', offset: number} | null} */
  let unterminated = null;
  /** @type {Uint8Array | undefined} Positions a regex scan already failed from (see regexEnd). */
  let failedRegex;
  /** Where each template literal still open was opened, outermost first. */
  const templates = [];
  const n = source.length;
  /** Open ${ substitutions: for each, the depth of { } opened inside it. */
  const substitutions = [];
  // What the last significant code token was: 'start', 'value', 'word' or the
  // punctuation character itself. Only used to tell a regex from a division.
  let previous = 'start';
  let previousWord = '';
  let i = 0;
  const blank = (from, to) => { for (let k = from; k < to; k += 1) out.push(source[k] === '\n' ? '\n' : ' '); };
  const keep = (from, to) => { for (let k = from; k < to; k += 1) out.push(source[k]); };

  // A hashbang is a comment that only line 1 can hold.
  if (source.startsWith('#!')) {
    const end = source.indexOf('\n');
    i = end === -1 ? n : end;
    blank(0, i);
  }

  /** Scan template text from i (just past a ` or a closing }) to its end. */
  const templateText = () => {
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') { blank(i, Math.min(i + 2, n)); i += 2; continue; }
      if (ch === '`') { keep(i, i + 1); i += 1; templates.pop(); previous = 'value'; return; }
      if (ch === '$' && source[i + 1] === '{') { blank(i, i + 2); i += 2; substitutions.push(0); previous = '{'; return; }
      blank(i, i + 1); i += 1;
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      let end = source.indexOf('\n', i);
      if (end === -1) end = n;
      blank(i, end); i = end; continue;
    }
    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      if (close === -1) unterminated ??= { kind: 'block comment', offset: i };
      blank(i, end); i = end; continue;
    }
    if (ch === "'" || ch === '"') {
      keep(i, i + 1);
      let k = i + 1;
      while (k < n) {
        const c = source[k];
        if (c === '\\') {
          // \ + CRLF is one line continuation, not an escaped \r then a newline.
          const width = source[k + 1] === '\r' && source[k + 2] === '\n' ? 3 : 2;
          blank(k, Math.min(k + width, n)); k += width; continue;
        }
        if (c === ch) { keep(k, k + 1); k += 1; break; }
        if (c === '\n') break; // unterminated: the line ends it
        blank(k, k + 1); k += 1;
        if (k >= n) unterminated ??= { kind: 'string', offset: i };
      }
      i = Math.min(k, n); previous = 'value'; continue;
    }
    if (ch === '`') { templates.push(i); keep(i, i + 1); i += 1; templateText(); continue; }
    if (ch === '/') {
      const regexAllowed = previous === 'start' || (previous === 'word' ? REGEX_AFTER_WORD.has(previousWord)
        : previous !== 'value' && previous !== ')' && previous !== ']');
      const end = regexAllowed ? regexEnd(source, i, failedRegex ??= new Uint8Array(n)) : null;
      if (end !== null) {
        const close = source.lastIndexOf('/', end - 1);
        keep(i, i + 1); blank(i + 1, close); keep(close, end);
        i = end; previous = 'value'; continue;
      }
      keep(i, i + 1); i += 1; previous = '/'; continue;
    }
    if (ch === '{') { if (substitutions.length) substitutions[substitutions.length - 1] += 1; keep(i, i + 1); i += 1; previous = '{'; continue; }
    if (ch === '}') {
      if (substitutions.length && substitutions[substitutions.length - 1] === 0) {
        substitutions.pop(); blank(i, i + 1); i += 1; templateText(); continue;
      }
      if (substitutions.length) substitutions[substitutions.length - 1] -= 1;
      keep(i, i + 1); i += 1; previous = '}'; continue;
    }
    if (WORD_CHAR.test(ch)) {
      let k = i + 1;
      while (k < n && WORD_CHAR.test(source[k])) k += 1;
      const word = source.slice(i, k);
      keep(i, k); i = k;
      if (/^[0-9]/.test(word)) previous = 'value';
      else { previous = 'word'; previousWord = word; }
      continue;
    }
    keep(i, i + 1); i += 1;
    if (!/\s/.test(ch)) previous = ch;
  }
  if (templates.length) unterminated ??= { kind: 'template literal', offset: templates[0] };
  return { code: out.join(''), unterminated };
}

// `import ... from '...'` and `export ... from '...'`. Not one regex over the
// whole file: a lazy span from each keyword to `from` was quadratic on code
// with no semicolons and few quotes (80k lines of `export const cN = N` took
// 76 s). Each keyword is taken once, the scan jumps to the first terminator
// after it -- a semicolon, a quote or a backtick -- and the statement is an
// import from a module exactly when that terminator is a quote directly after
// the word `from`. The search resumes past the terminator, so every
// character is looked at a bounded number of times.
const IMPORT_KEYWORD_RE = /\b(?:import|export)\b/g;
const STATEMENT_END_RE = /[;'"`]/g;

/**
 * Offsets of the opening quote of every `import|export ... from '<specifier>'`.
 *
 * @param {string} code stripped code
 */
function staticImportQuotes(code) {
  const quotes = [];
  IMPORT_KEYWORD_RE.lastIndex = 0;
  let keyword;
  while ((keyword = IMPORT_KEYWORD_RE.exec(code)) !== null) {
    const after = keyword.index + keyword[0].length;
    STATEMENT_END_RE.lastIndex = after;
    const end = STATEMENT_END_RE.exec(code);
    if (!end) break;
    const q = end.index;
    if (code[q] === "'" || code[q] === '"') {
      // `from`, then only whitespace, then the quote; `from` a whole word.
      let k = q - 1;
      while (k >= after && /\s/.test(code[k])) k -= 1;
      if (k - 3 >= after && code.slice(k - 3, k + 1) === 'from' && !WORD_CHAR.test(code[k - 4] ?? '')) quotes.push(q);
    }
    IMPORT_KEYWORD_RE.lastIndex = q + 1;
  }
  return quotes;
}
const BARE_IMPORT_RE = /\bimport\s*(['"])/g; // import './side-effect.js'
const CALL_IMPORT_RE = /\b(?:require|import)\s*\(\s*(['"]?)/g;
const CALL_CLOSE_RE = /\s*[),]/y;

// The specifier between a kept opening quote and its closing quote. The lexer
// keeps both quotes and blanks the body, so the closing quote is the next one
// in the code -- an escaped quote inside the body is already blank. A string
// the line ends before it closes is no specifier at all.
function specifierAt(source, code, quoteIndex, quote) {
  const start = quoteIndex + 1;
  const end = code.indexOf(quote, start);
  if (end === -1) return null;
  // Searched only between the quotes: a search to the next newline from every
  // specifier is quadratic on a minified file, whose one line is the file.
  for (let k = start; k < end; k += 1) if (code.charCodeAt(k) === 10) return null;
  return source.slice(start, end);
}

function resolveRelative(repoRoot, fromRel, specifier) {
  const base = posixPath(path.join(path.dirname(fromRel), specifier));
  const candidates = [base, ...SOURCE_EXTENSIONS.map((ext) => base + ext),
    ...SOURCE_EXTENSIONS.map((ext) => posixPath(path.join(base, 'index' + ext)))];
  for (const candidate of candidates) {
    const full = path.join(repoRoot, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return posixPath(candidate);
  }
  // TS convention: `./x.js` in source may mean `./x.ts` on disk.
  if (/\.(m|c)?js$/.test(base)) {
    const tsBase = base.replace(/\.(m|c)?js$/, (m) => ({ '.js': '.ts', '.mjs': '.mts', '.cjs': '.cts' }[m]));
    const full = path.join(repoRoot, tsBase);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return tsBase;
  }
  return null;
}

export const importsAdapter = {
  id: 'imports',
  async scan({ repoRoot }) {
    const facts = [];
    const gaps = [];
    const inventory = [];

    for (const rel of walk(repoRoot)) {
      inventory.push(rel);
      let source;
      try {
        source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch (error) {
        gaps.push({ path: rel, reason: `unreadable: ${error.message}` });
        continue;
      }

      // Matched over the whole file, not line by line: an import written
      // over several lines -- `import {\n  a,\n} from './a.js'` or
      // `import(\n  './b.js'\n)` -- is one statement, and reading lines
      // alone missed the first and called the second computed.
      const { code, unterminated } = lexJavaScript(source);
      const lineStarts = [0];
      for (let k = code.indexOf('\n'); k !== -1; k = code.indexOf('\n', k + 1)) lineStarts.push(k + 1);
      const lineAt = (offset) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1;
        }
        return lo + 1;
      };
      const seen = new Set();

      const record = (specifier, lineNo) => {
        if (specifier.startsWith('.')) {
          const resolved = resolveRelative(repoRoot, rel, specifier);
          if (!resolved) {
            gaps.push({ path: rel, reason: `import of ${JSON.stringify(specifier)} at line ${lineNo} resolves to no file` });
            return;
          }
          if (seen.has(resolved)) return;
          seen.add(resolved);
          facts.push({
            subject: rel, predicate: 'depends-on', object: resolved,
            provenance: 'statically-derived', location: { path: rel, lines: [lineNo, lineNo] },
          });
          return;
        }
        const object = `package:${specifier}`;
        if (seen.has(object)) return;
        seen.add(object);
        facts.push({
          subject: rel, predicate: 'depends-on', object,
          provenance: 'statically-derived', location: { path: rel, lines: [lineNo, lineNo] },
        });
      };

      // Every finding is placed by offset first and handled in source order,
      // so the first mention of a dependency is the one cited, as before.
      /** @type {Array<{at: number, run: () => void}>} */
      const found = [];
      const quotes = staticImportQuotes(code);
      BARE_IMPORT_RE.lastIndex = 0;
      for (let match; (match = BARE_IMPORT_RE.exec(code)) !== null;) quotes.push(match.index + match[0].length - 1);
      for (const quoteIndex of quotes) {
        const specifier = specifierAt(source, code, quoteIndex, code[quoteIndex]);
        if (specifier !== null) found.push({ at: quoteIndex, run: () => record(specifier, lineAt(quoteIndex)) });
      }

      CALL_IMPORT_RE.lastIndex = 0;
      let call;
      while ((call = CALL_IMPORT_RE.exec(code)) !== null) {
        const at = call.index;
        const computed = () => gaps.push({ path: rel, reason: `computed import specifier at line ${lineAt(at)}; the target cannot be known statically` });
        if (!call[1]) {
          // require(x) / import(prefix + name): a computed specifier.
          found.push({ at, run: computed });
          continue;
        }
        const quoteIndex = call.index + call[0].length - 1;
        const specifier = specifierAt(source, code, quoteIndex, call[1]);
        if (specifier === null) continue;
        // A literal specifier concatenated with more expression is computed
        // too: `import('./mods/' + name)` has a literal start and no literal
        // whole. A comma is the options argument of import(), and the
        // specifier before it is still the whole specifier.
        CALL_CLOSE_RE.lastIndex = quoteIndex + 1 + specifier.length + 1;
        if (!CALL_CLOSE_RE.test(code)) {
          found.push({ at, run: computed });
          continue;
        }
        found.push({ at: quoteIndex, run: () => record(specifier, lineAt(quoteIndex)) });
      }

      found.sort((x, y) => x.at - y.at);
      for (const finding of found) finding.run();
      if (unterminated) {
        gaps.push({ path: rel, reason: `${unterminated.kind} opened at line ${lineAt(unterminated.offset)} never closes; imports after it cannot be read` });
      }
    }

    return { facts, gaps, inventory };
  },
};
