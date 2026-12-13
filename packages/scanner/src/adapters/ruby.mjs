// Ruby require adapter. Same contract as the others, same rule: NEVER guess.
//
// WHY IT EXISTS: pointed at a Ruby repository, Mirofy drew nothing and named
// every `.rb` file as unread.
//
// Ruby has two lookups, and they are not equally knowable:
//
//   require_relative 'x'   relative to the file that says it. The source
//                          states the answer, so it resolves or it is a Gap.
//   require 'x'            walks $LOAD_PATH, which is run-time state. It is
//                          resolved only against the directories the
//                          repository itself declares (loadPaths, testLoadPaths). A name
//                          on none of them is a package,
//                          `package:gem:<top segment>`, counted and named.
//   autoload :C, 'x'       the same lookup as require, run on first use of C.
//
// Ruby's standard library is NOT split out the way Python's is. `json`, `set`
// and `net/http` ship with Ruby and are also gems, and which one loads depends
// on the Gemfile and the installed Ruby -- a list kept here would be a guess
// that goes stale. So a stdlib require and a gem require are both
// `package:gem:<name>` -- `gem:` because Ruby library names (`net`, `http`,
// `zlib`) are also Node builtins, and a bare `package:` would be read as one.
//
// A require whose argument is not a literal is a Gap ("computed require"),
// except the two spellings whose answer is in the source:
// `File.expand_path('x', __dir__)` and `File.expand_path('../x', __FILE__)`.
import fs from 'node:fs';
import path from 'node:path';
import { gitIgnored, repositoryFiles } from '../files.mjs';

export const RUBY_EXTENSIONS = Object.freeze(['.rb', '.rake', '.gemspec']);
export const RUBY_FILENAMES = Object.freeze(['Rakefile', 'Gemfile', 'config.ru']);

const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_]/;
// After one of these a `/` or `%` starts a literal, not a division or modulo.
const OPERAND_AFTER = new Set([...'(,=!~|&{[;:?+-*%<>^\n']);
const OPERAND_KEYWORDS = new Set(['if', 'unless', 'when', 'and', 'or', 'not', 'return', 'while',
  'until', 'then', 'else', 'elsif', 'case', 'in', 'do']);
const CLOSERS = { '(': ')', '[': ']', '{': '}', '<': '>' };
const INTERPOLATING_PERCENT = new Set(['', 'Q', 'W', 'I', 'r', 'x']);

/**
 * Read Ruby source into two things: the text with comments, `=begin`/`=end`
 * blocks, heredoc bodies and anything after `__END__` blanked, and the offset
 * of every `require` / `require_relative` that sits in code.
 *
 * Character by character, for the same reason as go.mjs and cpp.mjs: a `#`
 * inside a string is not a comment, and a regex cannot tell. Ruby adds its
 * own traps -- `#{...}` interpolation (a `#` that is code), heredocs (a body
 * that starts on the NEXT line), `%q(...)` literals, and regex literals --
 * and a require inside any of those is text, not a fact.
 *
 * Every character maps to exactly one output character and newlines are kept,
 * so an offset in the text is an offset in the source and every fact cites
 * its real line.
 *
 * A literal still open at the end of the file -- an unterminated string, a
 * heredoc whose tag never comes, or a `/` read as a regex that was a division
 * -- is returned as `unclosed`, the offset where it opened. Everything after
 * that point was read as text, so the caller must say so rather than report a
 * file with no requires.
 *
 * @param {string} source
 * @returns {{text: string, calls: Array<{offset: number, keyword: string, computedFrom?: number}>, unclosed: number|null}}
 */
function lex(source) {
  const out = [];
  /** @type {Array<{offset: number, keyword: string, computedFrom?: number}>} */
  const calls = [];
  /** @type {Array<{kind: 'code', depth: number} | {kind: 'str', open: string|null, close: string, nest: number, interp: boolean, start: number, slash?: boolean}>} */
  const stack = [{ kind: 'code', depth: 0 }];
  /** @type {Array<{id: string, indented: boolean, start: number}>} */
  const heredocs = [];
  /** @type {number|null} */
  let unclosed = null;
  let prevSig = '\n'; // last non-space code character
  let prevWord = ''; // the identifier prevSig ended, if it ended one
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) out.push(source[k] === '\n' || source[k] === '\r' ? source[k] : ' ');
  };
  const lineEnd = (from) => {
    const nl = source.indexOf('\n', from);
    return nl < 0 ? source.length : nl;
  };
  const operand = (i) => {
    if (OPERAND_AFTER.has(prevSig)) return true;
    if (prevWord && OPERAND_KEYWORDS.has(prevWord)) return true;
    // `split /,/` and `puts %w[a b]`: a method name, a space, then a literal.
    return IDENT_CHAR.test(prevSig) && /[ \t]/.test(source[i - 1] ?? '')
      && !/[\s=]/.test(source[i + 1] ?? ' ');
  };

  let i = 0;
  while (i < source.length) {
    const top = stack[stack.length - 1];
    const ch = source[i];
    const next = source[i + 1];

    if (top.kind === 'str') {
      // A `/` read as a regex ends at the line: the `x` flag that would let it
      // run on comes after the closing slash, so it cannot be known here, and
      // a division misread as a regex must not swallow the rest of the file.
      if (top.slash && (ch === '\n' || (ch === '\r' && next === '\n'))) {
        stack.pop();
        prevSig = '"';
        prevWord = '';
        continue;
      }
      if (ch === '\\') { out.push(ch); if (i + 1 < source.length) out.push(next); i += 2; continue; }
      if (top.interp && ch === '#' && next === '{') {
        out.push('#', '{');
        i += 2;
        stack.push({ kind: 'code', depth: 0 });
        continue;
      }
      if (top.open && ch === top.open) top.nest += 1;
      else if (ch === top.close) {
        if (top.nest > 0) top.nest -= 1;
        else { stack.pop(); prevSig = '"'; prevWord = ''; }
      }
      out.push(ch);
      i += 1;
      continue;
    }

    // Code.
    const lineStart = i === 0 || source[i - 1] === '\n';
    if (lineStart && stack.length === 1) {
      if (/^=begin(?:\s|$)/.test(source.slice(i, i + 7))) {
        // Runs to and including the line that starts with `=end`.
        let k = lineEnd(i);
        while (k < source.length) {
          const start = k + 1;
          if (/^=end(?:\s|$)/.test(source.slice(start, start + 5))) { k = lineEnd(start); break; }
          k = lineEnd(start);
        }
        blank(i, k);
        i = k;
        continue;
      }
      if (/^__END__\r?(?:\n|$)/.test(source.slice(i, i + 9))) {
        blank(i, source.length);
        break;
      }
    }
    if (ch === '#') {
      const end = lineEnd(i);
      blank(i, source[end - 1] === '\r' ? end - 1 : end);
      i = source[end - 1] === '\r' ? end - 1 : end;
      continue;
    }
    if (ch === '\n') {
      out.push(ch);
      i += 1;
      prevSig = '\n';
      prevWord = '';
      // A heredoc body starts on the line after the one that opened it.
      while (heredocs.length && i < source.length) {
        const { id, indented, start } = heredocs.shift();
        let closed = false;
        while (i < source.length) {
          const end = lineEnd(i);
          const line = source.slice(i, end).replace(/\r$/, '');
          closed = (indented ? line.trim() : line) === id;
          blank(i, Math.min(end + 1, source.length));
          i = Math.min(end + 1, source.length);
          if (closed) break;
        }
        if (!closed && unclosed === null) unclosed = start;
      }
      continue;
    }
    if (/\s/.test(ch)) { out.push(ch); i += 1; continue; }

    if (ch === '<' && next === '<') {
      const doc = source.slice(i).match(/^<<([~-]?)(["'`]?)([A-Za-z_]\w*)\2/);
      // A bare `<<ID` is a shift unless it looks like a heredoc tag.
      if (doc && (doc[1] || doc[2] || /^[A-Z_][A-Z0-9_]*$/.test(doc[3]))) {
        heredocs.push({ id: doc[3], indented: Boolean(doc[1]), start: i });
        for (const c of doc[0]) out.push(c);
        i += doc[0].length;
        prevSig = '"';
        prevWord = '';
        continue;
      }
    }
    if (ch === '$' && next !== undefined && /[^\w\s{]/.test(next)) {
      // `$'`, `$"`, `$/`: punctuation globals, not a quote or regex opener.
      out.push(ch, next);
      i += 2;
      prevSig = 'x';
      prevWord = '';
      continue;
    }
    if (ch === '?' && next !== undefined && !/\s/.test(next)
      && !/[\w)\]}]/.test(source[i - 1] ?? '') && !IDENT_CHAR.test(source[i + 2] ?? '')) {
      // `?'` is a character literal, and its quote opens nothing.
      out.push(ch, next);
      i += 2;
      prevSig = 'x';
      prevWord = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      stack.push({ kind: 'str', open: null, close: ch, nest: 0, interp: ch !== "'", start: i });
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === '/' && operand(i)) {
      stack.push({ kind: 'str', open: null, close: '/', nest: 0, interp: true, start: i, slash: true });
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === '%') {
      const lit = source.slice(i).match(/^%([qQwWiIsrx]?)([^A-Za-z0-9\s])/);
      if (lit && (lit[1] ? operand(i) : '([{<|!/'.includes(lit[2]) && operand(i))) {
        const open = lit[2];
        const close = CLOSERS[open] ?? open;
        stack.push({ kind: 'str', open: close === open ? null : open, close, nest: 0,
          interp: INTERPOLATING_PERCENT.has(lit[1]), start: i });
        for (const c of lit[0]) out.push(c);
        i += lit[0].length;
        continue;
      }
    }
    if (top.depth !== undefined && stack.length > 1) {
      // Inside `#{...}`: the brace that closes the interpolation ends it.
      if (ch === '{') top.depth += 1;
      if (ch === '}') {
        if (top.depth === 0) { stack.pop(); out.push(ch); i += 1; continue; }
        top.depth -= 1;
      }
    }
    if (IDENT_START.test(ch) && !IDENT_CHAR.test(source[i - 1] ?? '')) {
      const word = source.slice(i).match(/^[A-Za-z_]\w*[?!]?/)[0];
      const before = source[i - 1] ?? '';
      const after = source[i + word.length] ?? '';
      // `autoload :Const, 'path'` loads `path` the way require does, on first
      // use of the constant, so it is the same dependency, deferred.
      const keyword = word === 'require' || word === 'require_relative' || word === 'autoload';
      const lead = source.slice(Math.max(0, i - 40), i);
      // `Kernel.require 'x'` is the same call, spelled out.
      const kernel = before === '.' && /(?:^|[^\w.:])(?:::)?Kernel\.$/.test(lead);
      // `send(:require, x)` names the method through a symbol: the call is
      // real, and what it loads is whatever the arguments evaluate to.
      const sent = before === ':' ? lead.match(/\b(?:__send__|public_send|send)\s*\(?\s*:$/) : null;
      const isCall = keyword && stack.length === 1
        && (kernel || (before !== '.' && before !== ':' && before !== '@' && before !== '$'))
        && prevWord !== 'def' && prevWord !== 'alias'
        && !(after === ':' && source[i + word.length + 1] !== ':');
      if (isCall) calls.push({ offset: i, keyword: word });
      else if (keyword && sent && stack.length === 1) {
        calls.push({ offset: i, keyword: word, computedFrom: i - lead.length + sent.index });
      }
      for (const c of word) out.push(c);
      i += word.length;
      prevSig = 'x';
      prevWord = word;
      continue;
    }
    out.push(ch);
    i += 1;
    prevSig = ch;
    prevWord = '';
  }
  const open = stack.find((entry) => entry.kind === 'str');
  if (open && 'start' in open && (unclosed === null || open.start < unclosed)) unclosed = open.start;
  if (heredocs.length && (unclosed === null || heredocs[0].start < unclosed)) unclosed = heredocs[0].start;
  return { text: out.join(''), calls, unclosed };
}

/**
 * Blank comments, `=begin` blocks, heredoc bodies and `__END__` data, keeping
 * every newline and every string literal.
 *
 * @param {string} source
 */
export function stripComments(source) {
  return lex(source).text;
}

const STR = String.raw`'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"`;
const LITERAL = new RegExp(`^(?:${STR})`);
const EXPAND = new RegExp(String.raw`^File\.expand_path\(\s*(?:${STR})\s*,\s*`
  + String.raw`(__dir__|__FILE__|File\.dirname\(\s*__FILE__\s*\))\s*\)`);
// What may follow the argument and still leave it the whole argument.
const STATEMENT_END = /^\s*(?:$|;|\}|(?:if|unless|rescue|and|or|end)\b|&&|\|\|)/;

/**
 * The value of a Ruby string literal, or null if it is not a fixed string.
 *
 * @param {string|undefined} single body of a '...' literal
 * @param {string|undefined} double body of a "..." literal
 */
function literalValue(single, double) {
  if (single !== undefined) return single.replace(/\\([\\'])/g, '$1');
  if (double.includes('#{')) return null;
  const value = double.replace(/\\([\\"])/g, '$1');
  // Any other escape (`\n`, `\u...`) makes it something to evaluate.
  return value.includes('\\') ? null : value;
}

/**
 * Read the argument of a require from the blanked text.
 *
 * @param {string} text
 * @param {number} from offset just after the keyword
 * @returns {{value: string, base: 'dir'|'file'|null} | {computed: string}}
 */
function readArgument(text, from) {
  const nl = text.indexOf('\n', from);
  const rest = text.slice(from, nl < 0 ? text.length : nl).replace(/\r$/, '');
  const head = rest.match(/^(\s*\(\s*|[ \t]+)/);
  const paren = Boolean(head) && head[1].includes('(');
  const shown = (s) => ({ computed: argumentText(s, paren).slice(0, 80) || 'nothing named' });
  if (!head) return shown(rest);
  const arg = rest.slice(head[1].length);
  let match = arg.match(LITERAL);
  /** @type {'dir'|'file'|null} */
  let base = null;
  let value = null;
  if (match) {
    value = literalValue(match[1], match[2]);
  } else {
    match = arg.match(EXPAND);
    if (match) {
      value = literalValue(match[1], match[2]);
      // `File.dirname(__FILE__)` is `__dir__` spelled the old way.
      base = match[3] === '__FILE__' ? 'file' : 'dir';
    }
  }
  if (!match || value === null) return shown(arg);
  let tail = arg.slice(match[0].length);
  if (paren) {
    const close = tail.match(/^\s*\)/);
    if (!close) return shown(arg);
    tail = tail.slice(close[0].length);
  }
  if (!STATEMENT_END.test(tail)) return shown(arg);
  return { value, base };
}

/**
 * The path argument of `autoload :Const, path`, read as require's argument.
 *
 * The constant comes first, as a symbol or a string literal; what follows the
 * comma is a require argument in every respect, so it is handed to
 * readArgument with the call's own opening (space or parenthesis) in front.
 *
 * @param {string} text
 * @param {number} from offset just after the keyword
 */
function autoloadArgument(text, from) {
  const nl = text.indexOf('\n', from);
  const rest = text.slice(from, nl < 0 ? text.length : nl).replace(/\r$/, '');
  const head = rest.match(/^(\s*\(\s*|[ \t]+)(?::\w+[?!]?|'[^'\\]*'|"[^"\\#]*")\s*,\s*/);
  if (!head) return { computed: rest.trim().replace(/^\(/, '').slice(0, 80) || 'nothing named' };
  return readArgument(`${head[1].includes('(') ? '(' : ' '}${rest.slice(head[0].length)}`, 0);
}

/**
 * The argument expression alone, for a Gap's reason. The rest of the line was
 * once quoted with it -- `(f })` from a block, `(lib if lib)` from a modifier
 * -- which reads as if that were the expression. Cut at the close of the
 * call's own parenthesis, or else at a block close, a `;`, a `do` or a
 * statement modifier. Display only: the decision that it is computed is made
 * before this.
 *
 * @param {string} arg text after `require` and its `(` or space
 * @param {boolean} paren the call opened a parenthesis
 */
function argumentText(arg, paren) {
  let depth = 0;
  for (let k = 0; k < arg.length; k += 1) {
    const ch = arg[k];
    if (ch === '"' || ch === "'") {
      // A literal is part of the argument whatever it holds: `"#{engine}"`
      // closes no block.
      let end = k + 1;
      while (end < arg.length && arg[end] !== ch) end += arg[end] === '\\' ? 2 : 1;
      k = end;
      continue;
    }
    if ('([{'.includes(ch)) { depth += 1; continue; }
    if (')]}'.includes(ch)) {
      if (depth === 0) return arg.slice(0, k).trim();
      depth -= 1;
      continue;
    }
    if (depth > 0 || paren) continue;
    if (ch === ';') return arg.slice(0, k).trim();
    if (/\s/.test(ch) && /^\s+(?:if|unless|while|until|rescue|and|or|do)\b/.test(arg.slice(k))) {
      return arg.slice(0, k).trim();
    }
  }
  return arg.trim();
}

/** The offset of the end of the line `from` is on. */
function lineEnd(text, from) {
  const nl = text.indexOf('\n', from);
  return nl < 0 ? text.length : nl;
}

/** Repository-relative, or null if it climbs out. */
function inRepo(joined) {
  const clean = path.posix.normalize(joined);
  if (clean === '..' || clean.startsWith('../')) return null;
  return clean === '.' ? '' : clean;
}

// Ruby appends `.rb` unless the name already ends in a loadable extension.
const LOADABLE = new Set(['.rb', '.so', '.o', '.dll', '.bundle']);
const asFile = (rel) => (LOADABLE.has(path.posix.extname(rel)) ? rel : `${rel}.rb`);

const isAbsolute = (value) => value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:[\\/]/.test(value);

/**
 * The directories `require` is resolved against, as repository-relative POSIX
 * paths ('' is the root).
 *
 * `lib`, which is where every Ruby convention (Bundler, Rake's test task,
 * RubyGems' default) puts a library's load path, and then, for every
 * `*.gemspec`, the `require_paths` it states, relative to the gemspec's
 * directory. A gemspec that assigns none gets RubyGems' documented default,
 * `lib` beside it. Only literal strings are read -- `['lib']`, `%w[lib ext]`,
 * `require_path = 'lib'`, `require_paths << 'x'`; anything computed
 * (`Dir[...]`) is skipped, which narrows lookup. A require that then resolves
 * nowhere in the repository is a package or a Gap, never a guess.
 *
 * @param {string} repoRoot
 * @param {string[]} files repository-relative paths
 * @returns {string[]}
 */
export function loadPaths(repoRoot, files) {
  const dirs = ['lib'];
  const add = (here, entry) => {
    if (!entry || isAbsolute(entry)) return;
    const clean = inRepo(path.posix.join(here || '.', entry.replace(/\/+$/, '')));
    if (clean !== null && !dirs.includes(clean)) dirs.push(clean);
  };
  for (const rel of files) {
    if (path.posix.extname(rel) !== '.gemspec') continue;
    let source;
    try {
      source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    } catch {
      continue;
    }
    const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const text = stripComments(source);
    let assigned = false;
    for (const m of text.matchAll(/\.require_paths?\s*(<<|\+=|=(?!=))\s*/g)) {
      if (m[1] === '=') assigned = true;
      for (const entry of literalList(text.slice(m.index + m[0].length))) add(here, entry);
    }
    if (!assigned) add(here, 'lib');
  }
  return dirs;
}

const ONE_LITERAL = new RegExp(`^(?:${STR})$`);

/**
 * The literal strings at the start of `after`: `['a', "b"]`, `%w[a b]`, `'a'`,
 * or the arguments of a call already opened (`push('a', 'b')`). An entry that
 * is not a fixed string is dropped, which only narrows lookup.
 *
 * @param {string} after
 * @param {boolean} [call] `after` follows an opening parenthesis
 * @returns {string[]}
 */
function literalList(after, call = false) {
  const items = (body) => body.split(',').map((item) => item.trim()).filter(Boolean)
    .map((item) => {
      const lit = item.match(ONE_LITERAL);
      return lit ? literalValue(lit[1], lit[2]) : null;
    })
    .filter((value) => value !== null);
  if (call) {
    const close = after.indexOf(')');
    return close < 0 ? [] : items(after.slice(0, close));
  }
  const array = after.match(/^\[([^\]]*)\]/);
  if (array) return items(array[1]);
  const words = after.match(/^%[wW](?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\}|<([^>]*)>)/);
  if (words) return (words[1] ?? words[2] ?? words[3] ?? words[4]).split(/\s+/).filter(Boolean);
  const single = after.match(LITERAL);
  return single ? [literalValue(single[1], single[2])].filter((value) => value !== null) : [];
}

/**
 * The directories a test run puts on the load path, as repository-relative
 * POSIX paths: what the repository states, and the two conventional ones.
 *
 *   .rspec                -I <dir> and --default-path <dir>, relative to the
 *                         .rspec file's directory (where rspec is run)
 *   Rakefile, *.rake      the literal `libs` of a Rake::TestTask
 *                         (`t.libs << 'test'`, `t.libs = [...]`,
 *                         `t.libs.push(...)`)
 *   spec, test            what RSpec and Rake's test task add by default, on
 *                         the same footing as lib: the convention every Ruby
 *                         test runner follows, not a guess about this one.
 *                         Only at the root here; the scan adds them per
 *                         sub-project instead (see conventionalDirs), and
 *                         asks for `conventional: false`
 *
 * These are where `require 'spec_helper'` resolves. A name found in none of
 * them, nor in loadPaths, is a package -- a deeper file that happens to share
 * its name (`lib/acme/logger.rb` for `require 'logger'`) is not a match.
 *
 * @param {string} repoRoot
 * @param {string[]} files repository-relative paths
 * @returns {string[]}
 */
export function testLoadPaths(repoRoot, files, { conventional = true } = {}) {
  const dirs = [];
  const add = (here, entry) => {
    if (!entry || isAbsolute(entry)) return;
    const clean = inRepo(path.posix.join(here || '.', entry.replace(/\/+$/, '')));
    if (clean !== null && !dirs.includes(clean)) dirs.push(clean);
  };
  for (const rel of files) {
    const base = path.posix.basename(rel);
    const rake = base === 'Rakefile' || path.posix.extname(rel) === '.rake';
    if (base !== '.rspec' && !rake) continue;
    let source;
    try {
      source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    } catch {
      continue;
    }
    const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    if (base === '.rspec') {
      const words = source.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join(' ').split(/\s+/);
      for (let k = 0; k < words.length; k += 1) {
        let value = null;
        if (words[k] === '-I' || words[k] === '--default-path') { value = words[k + 1] ?? null; k += 1; }
        else if (words[k].startsWith('--default-path=')) value = words[k].slice('--default-path='.length);
        else if (words[k].startsWith('-I')) value = words[k].slice(2);
        // -I takes a PATH-style list.
        if (value) for (const entry of value.split(':')) add(here, entry);
      }
      continue;
    }
    const text = stripComments(source);
    for (const m of text.matchAll(/\.libs\s*(?:(<<|\+=|=(?!=))|\.(push|concat|unshift)\s*\()\s*/g)) {
      for (const entry of literalList(text.slice(m.index + m[0].length), m[2] === 'push' || m[2] === 'unshift')) {
        add(here, entry);
      }
    }
  }
  if (conventional) for (const dir of ['spec', 'test']) add('', dir);
  return dirs;
}

const isRuby = (rel) => RUBY_EXTENSIONS.includes(path.posix.extname(rel))
  || RUBY_FILENAMES.includes(path.posix.basename(rel));

export const rubyAdapter = {
  id: 'ruby',
  async scan({ repoRoot }) {
    const facts = [];
    const gaps = [];
    const all = repositoryFiles(repoRoot);
    const inventory = all.filter(isRuby);
    if (!inventory.length) return { facts, gaps, inventory };

    const present = new Set(all);
    // The repository walk skips dotfiles, so `.rspec` is looked for where
    // rspec is run from: the root and every directory holding a Gemfile,
    // Rakefile or gemspec. One git ignores is not the repository's.
    const projectDirs = new Set(['', ...all
      .filter((rel) => ['Gemfile', 'Rakefile'].includes(path.posix.basename(rel))
        || path.posix.extname(rel) === '.gemspec')
      .map((rel) => (path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel)))]);
    const rspec = [...projectDirs].map((dir) => (dir ? `${dir}/.rspec` : '.rspec'))
      .filter((rel) => fs.existsSync(path.join(repoRoot, rel)));
    const ignored = gitIgnored(repoRoot, rspec);
    const stated = [...new Set([...loadPaths(repoRoot, all),
      ...testLoadPaths(repoRoot, [...all, ...rspec.filter((rel) => !ignored.has(rel))], { conventional: false })])];
    // The conventional spec/, test/ and lib/ belong to the project a test run
    // starts in: the nearest directory, at or above the file, holding a
    // Gemfile, Rakefile or gemspec. Root-only, they missed every
    // `require 'spec_helper'` in sinatra-contrib/spec and filed it as a gem;
    // pooled across projects, each sub-project's spec_helper.rb would make
    // every other one ambiguous, which no single rspec run ever sees.
    const conventionalDirs = (rel) => {
      let dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      while (dir && !projectDirs.has(dir)) dir = path.posix.dirname(dir) === '.' ? '' : path.posix.dirname(dir);
      return ['spec', 'test', 'lib'].map((name) => (dir ? `${dir}/${name}` : name));
    };

    for (const rel of inventory) {
      let source;
      try {
        source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch (error) {
        gaps.push({ path: rel, reason: `could not be read: ${error.message}` });
        continue;
      }
      const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      const dirs = [...new Set([...stated, ...conventionalDirs(rel)])];
      const { text, calls, unclosed } = lex(source);
      const lineOf = (offset) => {
        let lineNumber = 1;
        for (let k = text.indexOf('\n'); k >= 0 && k < offset; k = text.indexOf('\n', k + 1)) lineNumber += 1;
        return lineNumber;
      };
      if (unclosed !== null) {
        // Silence here would read as "this file requires nothing after line N".
        gaps.push({ path: rel, reason: `literal opened at line ${lineOf(unclosed)} never closes; `
          + 'requires after it were not read' });
      }

      for (const { offset, keyword, computedFrom } of calls) {
        const lineNumber = lineOf(offset);
        const prefix = `${keyword} at line ${lineNumber}`;
        const record = (object) => facts.push({
          subject: rel,
          predicate: 'depends-on',
          object,
          provenance: 'statically-derived',
          location: { path: rel, lines: [lineNumber, lineNumber] },
        });
        const argument = computedFrom !== undefined
          ? { computed: text.slice(computedFrom, lineEnd(text, computedFrom)).trim().slice(0, 80) }
          : (keyword === 'autoload' ? autoloadArgument(text, offset + keyword.length)
            : readArgument(text, offset + keyword.length));
        if ('computed' in argument) {
          gaps.push({ path: rel, reason: `${prefix} is a computed ${keyword === 'autoload' ? 'autoload' : 'require'} `
            + `(${argument.computed}): the file is whatever that expression evaluates to at run time, which is not in the source` });
          continue;
        }
        const { value, base } = argument;
        const named = (why) => gaps.push({ path: rel, reason: `${prefix} names ${JSON.stringify(value)}, which ${why}` });

        if (isAbsolute(value)) {
          named('is an absolute path on the machine that runs it, not a file in this repository');
          continue;
        }

        if (keyword === 'require_relative' || base !== null) {
          // `__FILE__` is the file itself, so '../x' against it is beside it.
          const anchor = base === 'file' ? rel : (here || '.');
          const joined = inRepo(path.posix.join(anchor, value));
          if (joined === null) { named('climbs above the repository root'); continue; }
          const target = asFile(joined);
          if (present.has(target)) record(target);
          else named(`resolves to ${target}, which is not in this repository`);
          continue;
        }

        if (value === '.' || value === '..' || value.startsWith('./') || value.startsWith('../')) {
          named('is relative to the working directory the program is started from, which the source does not state');
          continue;
        }
        const hits = [...new Set(dirs
          .map((dir) => inRepo(path.posix.join(dir || '.', value)))
          .filter((joined) => joined !== null)
          .map(asFile)
          .filter((target) => present.has(target)))];
        if (hits.length === 1) { record(hits[0]); continue; }
        if (hits.length > 1) {
          named(`is in more than one load-path directory (${hits.join(', ')}); which one Ruby `
            + 'takes depends on $LOAD_PATH order');
          continue;
        }
        // A multi-segment name the repository holds off every stated load
        // path (`billing/charge` under app/services) is the repository's own
        // code reached through a load path added at run time -- calling it a
        // gem would be a dependency on a published copy of itself. One
        // segment is too weak to claim that: `logger` beside a namespaced
        // logger.rb is still Ruby's logger.
        if (value.includes('/')) {
          const tail = asFile(path.posix.normalize(value));
          const elsewhere = all.filter((file) => file.endsWith(`/${tail}`));
          if (elsewhere.length) {
            named(`is in this repository (${elsewhere.slice(0, 3).join(', ')}`
              + `${elsewhere.length > 3 ? ', ...' : ''}) but not on a declared load path`);
            continue;
          }
        }
        // On no load path the repository states: a gem, or Ruby's standard
        // library, which ships as gems too. `gem:` keeps it apart from Node's
        // builtins, whose names (`net`, `http`, `zlib`) Ruby libraries share.
        const top = value.split('/')[0];
        record(`package:gem:${value.includes('/') ? top : top.replace(/\.(?:rb|so|bundle)$/, '')}`);
      }
    }

    return { facts, gaps, inventory };
  },
};
