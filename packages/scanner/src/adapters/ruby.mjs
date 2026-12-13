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
//                          repository itself declares (see loadPaths). A name
//                          found nowhere in the repository is a package,
//                          `package:<top segment>`, counted and named.
//
// Ruby's standard library is NOT split out the way Python's is. `json`, `set`
// and `net/http` ship with Ruby and are also gems, and which one loads depends
// on the Gemfile and the installed Ruby -- a list kept here would be a guess
// that goes stale. So a stdlib require and a gem require are both
// `package:<name>`.
//
// A require whose argument is not a literal is a Gap ("computed require"),
// except the two spellings whose answer is in the source:
// `File.expand_path('x', __dir__)` and `File.expand_path('../x', __FILE__)`.
import fs from 'node:fs';
import path from 'node:path';
import { repositoryFiles } from '../files.mjs';

export const RUBY_EXTENSIONS = Object.freeze(['.rb', '.rake']);
export const RUBY_FILENAMES = Object.freeze(['Rakefile', 'Gemfile']);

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
 * @param {string} source
 * @returns {{text: string, calls: Array<{offset: number, keyword: string}>}}
 */
function lex(source) {
  const out = [];
  const calls = [];
  /** @type {Array<{kind: 'code', depth: number} | {kind: 'str', open: string|null, close: string, nest: number, interp: boolean}>} */
  const stack = [{ kind: 'code', depth: 0 }];
  /** @type {Array<{id: string, indented: boolean}>} */
  const heredocs = [];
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
        const { id, indented } = heredocs.shift();
        while (i < source.length) {
          const end = lineEnd(i);
          const line = source.slice(i, end).replace(/\r$/, '');
          const stop = (indented ? line.trim() : line) === id;
          blank(i, Math.min(end + 1, source.length));
          i = Math.min(end + 1, source.length);
          if (stop) break;
        }
      }
      continue;
    }
    if (/\s/.test(ch)) { out.push(ch); i += 1; continue; }

    if (ch === '<' && next === '<') {
      const doc = source.slice(i).match(/^<<([~-]?)(["'`]?)([A-Za-z_]\w*)\2/);
      // A bare `<<ID` is a shift unless it looks like a heredoc tag.
      if (doc && (doc[1] || doc[2] || /^[A-Z_][A-Z0-9_]*$/.test(doc[3]))) {
        heredocs.push({ id: doc[3], indented: Boolean(doc[1]) });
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
      stack.push({ kind: 'str', open: null, close: ch, nest: 0, interp: ch !== "'" });
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === '/' && operand(i)) {
      stack.push({ kind: 'str', open: null, close: '/', nest: 0, interp: true });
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
          interp: INTERPOLATING_PERCENT.has(lit[1]) });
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
      const isCall = (word === 'require' || word === 'require_relative')
        && stack.length === 1
        && before !== '.' && before !== ':' && before !== '@' && before !== '$'
        && prevWord !== 'def' && prevWord !== 'alias'
        && !(after === ':' && source[i + word.length + 1] !== ':');
      if (isCall) calls.push({ offset: i, keyword: word });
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
  return { text: out.join(''), calls };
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
  const shown = (s) => ({ computed: s.trim().slice(0, 80) || 'nothing named' });
  if (!head) return shown(rest);
  const paren = head[1].includes('(');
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
      const after = text.slice(m.index + m[0].length);
      let entries = [];
      const array = after.match(/^\[([^\]]*)\]/);
      const words = after.match(/^%[wW](?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\}|<([^>]*)>)/);
      const single = after.match(LITERAL);
      if (array) {
        entries = array[1].split(',').map((item) => item.trim()).filter(Boolean).map((item) => {
          const lit = item.match(new RegExp(`^(?:${STR})$`));
          return lit ? literalValue(lit[1], lit[2]) : null;
        });
      } else if (words) {
        entries = (words[1] ?? words[2] ?? words[3] ?? words[4]).split(/\s+/);
      } else if (single) {
        entries = [literalValue(single[1], single[2])];
      }
      for (const entry of entries) if (entry) add(here, entry);
    }
    if (!assigned) add(here, 'lib');
  }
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
    const dirs = loadPaths(repoRoot, all);

    for (const rel of inventory) {
      let source;
      try {
        source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      } catch (error) {
        gaps.push({ path: rel, reason: `could not be read: ${error.message}` });
        continue;
      }
      const here = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      const { text, calls } = lex(source);

      for (const { offset, keyword } of calls) {
        let lineNumber = 1;
        for (let k = text.indexOf('\n'); k >= 0 && k < offset; k = text.indexOf('\n', k + 1)) lineNumber += 1;
        const prefix = `${keyword} at line ${lineNumber}`;
        const record = (object) => facts.push({
          subject: rel,
          predicate: 'depends-on',
          object,
          provenance: 'statically-derived',
          location: { path: rel, lines: [lineNumber, lineNumber] },
        });
        const argument = readArgument(text, offset + keyword.length);
        if ('computed' in argument) {
          gaps.push({ path: rel, reason: `${prefix} is a computed require (${argument.computed}): the file `
            + 'is whatever that expression evaluates to at run time, which is not in the source' });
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
        // Not on the declared load path. If the repository holds a file by
        // that name anyway, something adds its directory at run time (RSpec
        // adds spec/, an app adds its own dirs) -- calling it a published
        // package would be a dependency on a copy of yourself.
        const tail = asFile(path.posix.normalize(value));
        const elsewhere = all.filter((file) => file === tail || file.endsWith(`/${tail}`));
        if (elsewhere.length) {
          named(`is in this repository (${elsewhere.slice(0, 3).join(', ')}${elsewhere.length > 3 ? ', ...' : ''}) `
            + 'but in no load-path directory the repository declares');
          continue;
        }
        const top = value.split('/')[0];
        record(`package:${value.includes('/') ? top : top.replace(/\.(?:rb|so|bundle)$/, '')}`);
      }
    }

    return { facts, gaps, inventory };
  },
};
