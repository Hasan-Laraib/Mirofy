// A change that loosens its own checks: a test skipped, an assertion removed,
// a type error silenced, CI told to carry on. Read line by line from a diff,
// without parsing any language or test framework, so each item says exactly
// what matched and a false hit is visible at a glance.
//
// Nothing here reads a file or runs a command. Text taken from the repository
// is kept raw; the renderers make it inert.

import { autorunCite } from './autorun.mjs';
import { DEFAULT_TEST_PATTERNS, compileGlob } from './impact.mjs';
import { CI_GLOBS } from './pr-facts.mjs';

/** The checks, in the order they are reported. */
export const WEAKENING_CHECKS = Object.freeze([
  'test-skipped', 'assertions-removed', 'checks-silenced', 'ci-loosened', 'scripts-loosened', 'config-loosened',
]);

const globs = (list) => list.map(compileGlob);
const ciMatchers = globs(CI_GLOBS);
const hookMatchers = globs(['**/.husky/**', '**/.githooks/**', '**/.git-hooks/**', '**/lefthook.yml', '**/.pre-commit-config.yaml']);
const tsconfigMatchers = globs(['**/tsconfig.json', '**/tsconfig.*.json']);
const coverageMatchers = globs([
  '**/jest.config.*', '**/vitest.config.*', '**/vite.config.*', '**/vitest.workspace.*', '**/package.json', '**/.nycrc', '**/.nycrc.*',
  '**/nyc.config.*', '**/.c8rc', '**/.c8rc.*', '**/.coveragerc', '**/pyproject.toml', '**/setup.cfg', '**/tox.ini', '**/pytest.ini', '**/Makefile',
]);
const eslintMatchers = globs(['**/.eslintrc', '**/.eslintrc.*', '**/eslint.config.*', '**/package.json']);

// Prose and data name these markers without silencing anything.
export const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|pyi?|go|java|kts?|rs|cs|rb|php|c|h|cc|cpp|cxx|hpp|swift|scala|dart|sh)$/i;

const JS = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;

// The skip and focus markers of each language, by the file's extension, so
// that `model.fit(` in Python is never read as a focused JavaScript test.
const SKIPS = Object.freeze([
  Object.freeze({ lang: JS, patterns: Object.freeze([
    /(?<![\w.$])(?:test\.)?(?:it|test|describe)(?:\.concurrent)?\.(?:skip|only|todo)(?:\s*\(|(?=\.each\b|`))/,
    /(?<![\w.$])(?:xit|xdescribe|fit|fdescribe)\s*\(/,
  ]) }),
  Object.freeze({ lang: /\.py$/i, patterns: Object.freeze([/@pytest\.mark\.(?:skip|xfail)\b/, /@unittest\.skip\b/, /\bpytest\.skip\s*\(/]) }),
  Object.freeze({ lang: /\.go$/i, patterns: Object.freeze([/\bt\.Skip(?:f|Now)?\s*\(/]) }),
  Object.freeze({ lang: /\.(?:java|kts?)$/i, patterns: Object.freeze([/@Disabled\b/, /@Ignore\b/]) }),
  Object.freeze({ lang: /\.rs$/i, patterns: Object.freeze([/#\[ignore(?:\]|\s*=)/]) }),
  Object.freeze({ lang: /\.cs$/i, patterns: Object.freeze([/\[Ignore(?=[\](])\]?/, /\bSkip\s*=(?!=)/]) }),
  Object.freeze({ lang: /\.rb$/i, patterns: Object.freeze([/^\s*xit(?=[\s(])/, /^\s*skip(?=\s*$|\s+['"]|\s*\(|\s+(?:if|unless)\b)/]) }),
]);

const SILENCERS = Object.freeze([
  /@ts-(?:ignore|nocheck|expect-error)\b/, /\beslint-disable\b/, /\bbiome-ignore\b/, /#\s*type:\s*ignore\b/,
  /#\s*noqa\b/, /#\s*pylint:\s*disable\b/, /\/\/\s*nolint\b/, /#!?\[allow\(/, /@SuppressWarnings\b/, /\brubocop:disable\b/,
  /\bNOSONAR\b/, /\bistanbul ignore\b/, /\bc8 ignore\b/, /\bpragma:\s*no cover\b/,
]);

const ASSERTION = /\bassert\w*\s*[(.]|\bexpect\s*\(|\.should\b|\bt\.(Error|Fatal|Fail)|\bassertEquals|\bassertThat|\bXCTAssert|\bassert!/;
// Forms the pattern above misses: Rust's other assertion macros, and Python's
// bare `assert` statement, which is a statement only in Python.
const RUST_ASSERTION = /\b(?:assert_(?:eq|ne)|debug_assert(?:_eq|_ne)?)!/;
const PYTHON_ASSERTION = /^\s*assert\s/;

// The markers a workflow can gain. The `command` ones mean something only in a
// command, not in a name, a condition or an environment value.
const WORKFLOW_GAINS = Object.freeze([
  Object.freeze({ pattern: /\bcontinue-on-error:\s*true\b/, command: false }),
  Object.freeze({ pattern: /\|\|\s*true\b/, command: true }),
  Object.freeze({ pattern: /;\s*exit\s+0\b/, command: true }),
  Object.freeze({ pattern: /^\s*(?:-\s*)?if:\s*(?:false\b|\$\{\{\s*false\s*\}\})/, command: false }),
]);

// What a removed workflow command was checking. An added command covers it by
// checking the same kind of thing.
const COMMAND_KINDS = Object.freeze([
  /\b(?:tests?|pytest|vitest|jest|rspec|phpunit)\b/,
  /\b(?:lint|eslint|ruff)\b/,
  /\b(?:typecheck|type-check|tsc|mypy)\b/,
  /\bcheck\b/,
]);
const RUNNERS = /^(?:npm|pnpm|yarn|bun|bunx|npx|node|make|just|task|go|cargo|pytest|python3?|tox|nox|mvn|\.\/mvnw|gradle|\.\/gradlew|dotnet|bundle|rake|rspec|tsc|eslint|ruff|mypy|vitest|jest|deno|composer|phpunit|uv|poetry|pipenv|turbo|nx)(?=\s|$)/;

// What can stand before a command without changing what it runs.
const WRAPPER = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\$\{\{[^}]*\}\}|[^\s"']*)|sudo(?:\s+-\S+)*|xvfb-run(?:\s+-\S+)*|env|time|nice|nohup|exec|timeout(?:\s+-\S+)*\s+\d\S*|docker(?:\s+compose|-compose)\s+(?:run|exec)(?:\s+-\S+)*\s+[\w.-]+|(?:ba)?sh\s+-\w*c|then|do|else|[({!])(?:\s+|$)["']?/;

const SCRIPT = /^\s*"((?:test|lint|typecheck|type-check|check|verify)(?:[:._-][\w:.-]*)?)"\s*:\s*"((?:\\.|[^"\\])*)"/;
// The same names are also published packages; a dependency's value is a version.
const VERSION = /^(?:[\^~<>=*]|v?\d+(?:\.|$)|(?:workspace|npm|file|link|git|github|https?):|git\+|latest$)/;
const SCRIPT_GAINS = Object.freeze([/\|\|\s*true\b/, /\bexit\s+0\b/, /--passWithNoTests\b/]);
const NO_VERIFY = /--no-verify\b/;

const STRICT_OFF = /"((?:strict|noImplicit)\w*)"\s*:\s*false\b/;
const STRICT_ON = /"((?:strict|noImplicit)\w*)"\s*:\s*true\b/;

const COVERAGE = /(?<![\w-])(lines|branches|functions|statements|fail_under)["']?\s*[:=]\s*(\d+(?:\.\d+)?)|(--cov-fail-under)[=\s]+(\d+(?:\.\d+)?)/g;

const RULE_OFF = /["']?([\w@][\w@/-]*)["']?\s*:\s*\[?\s*(?:["'](?:off|warn)["']|0(?![\w.%]))/g;
const RULE_ERROR = /["']?([\w@][\w@/-]*)["']?\s*:\s*\[?\s*(?:["']error["']|2(?![\w.%]))/g;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const matchesAny = (matchers, file) => matchers.some((matcher) => matcher.test(file));
const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);
const isComment = (text) => /^\s*#/.test(text);

/** The first of `patterns` to match, as its match. */
function first(patterns, text) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match;
  }
  return null;
}

const hit = (row, match) => ({ row, matched: match[0].trim() });

/**
 * Added rows matching, leaving out each one that a removed row had word for
 * word (bar indentation): a line that moved is not a new loosening. With
 * `kept(before, after)`, also each one that a removed row of its hunk excuses.
 */
function addedHits(file, patterns, kept = null) {
  const spare = [...file.removed];
  const found = [];
  for (const row of file.added) {
    const match = first(patterns, row.text);
    if (!match) continue;
    const moved = spare.findIndex((old) => old.text.trim() === row.text.trim());
    if (moved >= 0) spare.splice(moved, 1);
    else found.push(hit(row, match));
  }
  if (!kept) return found;
  // A line edited in place that keeps a marker the line it replaced already had
  // (same hunk) adds nothing the base did not have.
  return found.filter(({ row }) => {
    const index = spare.findIndex((old) => old.hunk === row.hunk && kept(old.text, row.text));
    if (index >= 0) spare.splice(index, 1);
    return index < 0;
  });
}

// What a silencer names, read from the text after it. Each returns the codes
// (a list; empty when the marker is bare and silences everything), or null
// when the text there cannot be read as a list.
const CODE = /^[\w@/.:-]+$/;
const codesIn = (list) => {
  const codes = list.split(/[\s,]+/).map((code) => code.replace(/^["']|["']$/g, '')).filter(Boolean);
  return codes.every((code) => CODE.test(code)) ? codes : null;
};
/** A parenthesised argument list: `("a")`, `({"a", "b"})`, `(value = {"a"})`, `(a::b, c)`. */
const argumentsOf = (rest) => {
  const found = /^\s*\(\s*(?:value\s*=\s*)?(\{[^}]*\}|[^()]*)\s*\)/.exec(rest);
  if (!found) return null;
  const inner = found[1].replace(/^\{|\}$/g, '');
  if (!/^\s*(?:"[^"]*"|'[^']*'|[\w:@/.-]+)(?:\s*,\s*(?:"[^"]*"|'[^']*'|[\w:@/.-]+))*\s*$/.test(inner)) return null;
  const codes = codesIn(inner);
  return codes?.length ? codes : null;
};
const listUntil = (rest, stop) => {
  const text = rest.split(stop)[0].trim();
  return text === '' ? [] : codesIn(text);
};
const SCOPES = Object.freeze([
  { kind: /^@ts-/, read: () => [] },
  { kind: /^eslint-disable/, read: (rest) => (/^\s*\(/.test(rest) ? argumentsOf(rest) : listUntil(rest, /\s--\s|\s--$|\*\//)) },
  { kind: /^biome-ignore/, read: (rest) => { const code = /^\s+([\w/]+)/.exec(rest)?.[1]; return code ? [code] : null; } },
  { kind: /^#\s*type:/, read: (rest) => (/^\[/.test(rest) ? codesIn(/^\[([^\]]*)\]/.exec(rest)?.[1] ?? '\u0000') : []) },
  { kind: /^#\s*noqa/, read: (rest) => {
    if (!/^\s*:/.test(rest)) return [];
    const list = /^\s*:\s*([A-Z]+\d+(?:[\s,]+[A-Z]+\d+)*)/.exec(rest)?.[1];
    return list ? codesIn(list) : null;
  } },
  { kind: /^#\s*pylint:/, read: (rest) => (/^\s*=/.test(rest) ? listUntil(rest.replace(/^\s*=/, ''), /#/) : null) },
  { kind: /nolint/, read: (rest) => (/^:/.test(rest) ? codesIn(/^:(\S*)/.exec(rest)?.[1] ?? '') : []) },
  { kind: /allow\($/, read: (rest) => argumentsOf(`(${rest}`) },
  { kind: /^@SuppressWarnings/, read: (rest) => (/^\s*\(/.test(rest) ? argumentsOf(rest) : []) },
  { kind: /^rubocop/, read: (rest) => { const list = listUntil(rest, /#/); return list?.length ? list : null; } },
  { kind: /^(?:istanbul|c8) ignore/, read: (rest) => { const word = /^\s+(\w+)/.exec(rest)?.[1]; return word ? [word] : null; } },
  { kind: /./, read: () => [] },
]);

/**
 * The silencers on a line: the marker, the codes or rules it names (empty
 * when it is bare and silences everything; null when its list cannot be
 * read), and its text to the end of the line.
 */
function silencersOn(text) {
  const out = [];
  for (const pattern of SILENCERS) {
    const match = pattern.exec(text);
    if (!match) continue;
    let rest = text.slice(match.index + match[0].length);
    const variant = /^-(?:next-line|line)\b/.exec(rest)?.[0] ?? '';
    rest = rest.slice(variant.length);
    const kind = `${match[0].replace(/\s+/g, ' ').trim()}${variant}`;
    const codes = SCOPES.find((scope) => scope.kind.test(kind)).read(rest);
    out.push({ kind, codes, tail: text.slice(match.index).trim() });
  }
  return out;
}

/**
 * Whether every silencer on `after` was on `before` already, naming no code
 * `before`'s did not: both bare, or codes that are a subset sharing at least
 * one. A list that cannot be read is kept only when its text is the same.
 */
function silencersKept(before, after) {
  const had = silencersOn(before);
  return silencersOn(after).every(({ kind, codes, tail }) => had.some((old) => {
    if (old.kind !== kind) return false;
    if (codes === null || old.codes === null) return old.tail === tail;
    if (!codes.length || !old.codes.length) return !codes.length && !old.codes.length;
    return codes.every((code) => old.codes.includes(code));
  }));
}

/** A workflow line's command: a `run:` or `script:` value, or a line of a block. Null for any other key. */
function commandOf(text) {
  if (isComment(text)) return null;
  const command = text.trim().replace(/^-(?:\s+|$)/, '');
  const keyed = /^([\w.-]+):(?:\s+|$)/.exec(command);
  if (!keyed) return command.replace(/^["']/, '');
  if (keyed[1] !== 'run' && keyed[1] !== 'script') return null;
  return command.slice(keyed[0].length).replace(/^["']/, '');
}

/** Each command of a shell line, without its assignments and wrappers. */
function segments(command) {
  return command.split(/&&|\|\||[;|]/).map((part) => {
    let rest = part.trim();
    for (let next = rest.replace(WRAPPER, ''); next !== rest; next = rest.replace(WRAPPER, '')) rest = next;
    return rest;
  }).filter(Boolean);
}

/** The kinds of check a command segment runs; none unless it starts with a runner. */
const kindsOf = (segment) => (RUNNERS.test(segment)
  ? COMMAND_KINDS.map((pattern, index) => (pattern.test(segment) ? index : -1)).filter((index) => index >= 0)
  : []);

/** A workflow line's command and what it checks, or null when it runs no check. */
function checkCommand(text) {
  const command = commandOf(text);
  if (command === null) return null;
  const kinds = [...new Set(segments(command).flatMap(kindsOf))];
  return kinds.length ? { command, kinds } : null;
}

/** What a line runs once its marker is gone: the programs and the kinds of check. Empty when it runs nothing. */
function signature(text, pattern) {
  const bare = text.replace(pattern, '').trim().replace(/,$/, '');
  const script = /^"([^"]+)"\s*:\s*"(.*)"$/.exec(bare);
  const command = script ? script[2] : commandOf(bare);
  const parts = segments(command ?? '');
  if (!parts.length) return '';
  const programs = parts.map((part) => part.split(/\s+/)[0]);
  return [script?.[1] ?? '', programs.join(' '), ...new Set(parts.flatMap(kindsOf))].join('|');
}

/**
 * The added rows that gain a marker. A removed row excuses an added one when
 * it is the same command moved, or, in the same hunk, the line it replaced:
 * the same programs checking the same things, marker and all.
 */
function gains(added, removed, pattern) {
  const spare = removed.filter((row) => pattern.test(row.text));
  const excused = new Set();
  const excuse = (same) => {
    for (const row of added) {
      if (excused.has(row) || !pattern.test(row.text)) continue;
      const index = spare.findIndex((old) => same(old, row));
      if (index >= 0) { spare.splice(index, 1); excused.add(row); }
    }
  };
  excuse((old, row) => old.hunk === row.hunk && old.text.trim() === row.text.trim());
  // A bare marker such as `continue-on-error: true` reads the same under every
  // step, so the same words elsewhere are not the same line moved.
  excuse((old, row) => old.text.trim() === row.text.trim() && signature(row.text, pattern) !== '');
  excuse((old, row) => old.hunk === row.hunk && signature(old.text, pattern) === signature(row.text, pattern));
  return added.filter((row) => !excused.has(row) && pattern.test(row.text)).map((row) => hit(row, pattern.exec(row.text)));
}

/** The test script, lint script or the like a package.json line declares. */
function scriptOf(text) {
  const match = SCRIPT.exec(text);
  return match && !VERSION.test(match[2]) ? { name: match[1], value: match[2] } : null;
}

function skipped(file, { isTest }) {
  if (!isTest(file.path)) return [];
  const patterns = SKIPS.filter((entry) => entry.lang.test(file.path)).flatMap((entry) => entry.patterns);
  return addedHits(file, patterns);
}

function silenced(file) {
  return SOURCE_FILE.test(file.path) ? addedHits(file, SILENCERS, silencersKept) : [];
}

function assertions(file, { isTest }) {
  if (file.status !== 'modified' && file.status !== 'renamed') return [];
  if (!isTest(file.path) && !isTest(file.from ?? file.path)) return [];
  const patterns = [ASSERTION, RUST_ASSERTION, ...(/\.py$/i.test(file.path) ? [PYTHON_ASSERTION] : [])];
  const asserting = (rows) => rows.filter((row) => first(patterns, row.text));
  const removed = asserting(file.removed);
  if (removed.length <= asserting(file.added).length) return [];
  return removed.map((row) => ({ ...hit(row, first(patterns, row.text)), side: 'base' }));
}

function ciAdded(file) {
  if (!matchesAny(ciMatchers, file.path)) return [];
  const live = (rows) => rows.filter((row) => !isComment(row.text));
  const commands = (rows) => rows.filter((row) => commandOf(row.text) !== null);
  return WORKFLOW_GAINS.flatMap(({ pattern, command }) => {
    const read = command ? commands : live;
    return gains(read(file.added), read(file.removed), pattern);
  });
}

/** `covered` holds every kind of check some added workflow command still runs. */
function ciRemoved(file, { covered }) {
  if (!matchesAny(ciMatchers, file.from ?? file.path)) return [];
  const out = [];
  for (const row of file.removed) {
    const found = checkCommand(row.text);
    if (found && found.kinds.some((kind) => !covered.has(kind))) out.push({ row, matched: found.command, side: 'base' });
  }
  return out;
}

function scriptsAdded(file) {
  const out = [];
  const isManifest = baseName(file.path) === 'package.json';
  if (isManifest) {
    const before = new Map();
    for (const row of file.removed) {
      const script = scriptOf(row.text);
      if (script) before.set(script.name, script.value);
    }
    for (const row of file.added) {
      const script = scriptOf(row.text);
      if (!script) continue;
      for (const pattern of SCRIPT_GAINS) {
        const match = pattern.exec(script.value);
        if (match && !pattern.test(before.get(script.name) ?? '')) out.push(hit(row, match));
      }
    }
  }
  if (isManifest || matchesAny(hookMatchers, file.path)) out.push(...gains(file.added, file.removed, NO_VERIFY));
  return out;
}

function scriptsRemoved(file) {
  // A deleted manifest takes its tests with it; nothing was loosened in place.
  if (baseName(file.path) !== 'package.json' || file.status === 'deleted') return [];
  const kept = new Set(file.added.map((row) => scriptOf(row.text)?.name));
  return file.removed.flatMap((row) => {
    const script = scriptOf(row.text);
    return script && !kept.has(script.name) ? [{ row, matched: `"${script.name}"`, side: 'base' }] : [];
  });
}

function strictAdded(file) {
  if (!matchesAny(tsconfigMatchers, file.path)) return [];
  const wasOff = new Set(file.removed.map((row) => STRICT_OFF.exec(row.text)?.[1]));
  return file.added.flatMap((row) => {
    const match = STRICT_OFF.exec(row.text);
    return match && !wasOff.has(match[1]) ? [hit(row, match)] : [];
  });
}

function strictRemoved(file) {
  if (!matchesAny(tsconfigMatchers, file.path) || file.status === 'deleted') return [];
  const kept = new Set(file.added.flatMap((row) => [STRICT_ON.exec(row.text)?.[1], STRICT_OFF.exec(row.text)?.[1]]));
  return file.removed.flatMap((row) => {
    const match = STRICT_ON.exec(row.text);
    return match && !kept.has(match[1]) ? [{ ...hit(row, match), side: 'base' }] : [];
  });
}

const thresholds = (rows) => rows.flatMap((row) => [...row.text.matchAll(COVERAGE)].map((match) => ({
  row, key: match[1] ?? match[3], value: Number(match[2] ?? match[4]), matched: match[0].replace(/["']/g, ''),
})));

function coverageLowered(file) {
  if (!matchesAny(coverageMatchers, file.path) && !matchesAny(ciMatchers, file.path)) return [];
  const before = thresholds(file.removed);
  const after = thresholds(file.added);
  // Numbers that did not change pair off; what is left is compared in order.
  for (let index = after.length - 1; index >= 0; index -= 1) {
    const same = before.findIndex((old) => old.key === after[index].key && old.value === after[index].value);
    if (same >= 0) { before.splice(same, 1); after.splice(index, 1); }
  }
  const out = [];
  for (const now of after) {
    const same = before.findIndex((old) => old.key === now.key);
    if (same < 0) continue;
    const [old] = before.splice(same, 1);
    if (now.value < old.value) out.push({ row: now.row, matched: now.matched });
  }
  return out;
}

function rulesEased(file) {
  if (!matchesAny(eslintMatchers, file.path)) return [];
  const errors = file.removed.flatMap((row) => [...row.text.matchAll(RULE_ERROR)].map((match) => ({ rule: match[1], hunk: row.hunk })));
  return file.added.flatMap((row) => [...row.text.matchAll(RULE_OFF)].flatMap((match) => {
    const was = errors.findIndex((old) => old.rule === match[1] && old.hunk === row.hunk);
    if (was < 0) return [];
    errors.splice(was, 1);
    return [hit(row, match)];
  }));
}

// `added` needs only the new lines, so the guard can run it before an edit
// lands; `removed` needs the old lines too, and cites the side its item says.
const DETECTORS = Object.freeze({
  'test-skipped': { added: [skipped] },
  'assertions-removed': { removed: [assertions] },
  'checks-silenced': { added: [silenced] },
  'ci-loosened': { added: [ciAdded], removed: [ciRemoved] },
  'scripts-loosened': { added: [scriptsAdded], removed: [scriptsRemoved] },
  'config-loosened': { added: [strictAdded], removed: [strictRemoved, coverageLowered, rulesEased] },
});

// Whether a check reads this file, so that failing to read it leaves the check undone.
const READS = Object.freeze({
  'test-skipped': (file, { isTest }) => isTest(file.path) && SKIPS.some((entry) => entry.lang.test(file.path)),
  'assertions-removed': (file, { isTest }) => (file.status === 'modified' || file.status === 'renamed')
    && SOURCE_FILE.test(file.path) && (isTest(file.path) || isTest(file.from ?? file.path)),
  'checks-silenced': (file) => SOURCE_FILE.test(file.path),
  'ci-loosened': (file) => matchesAny(ciMatchers, file.path) || matchesAny(ciMatchers, file.from ?? file.path),
  'scripts-loosened': (file) => baseName(file.path) === 'package.json' || matchesAny(hookMatchers, file.path),
  'config-loosened': (file) => [tsconfigMatchers, coverageMatchers, ciMatchers, eslintMatchers]
    .some((matchers) => matchesAny(matchers, file.path)),
});

function testFiles(testPatterns) {
  const matchers = globs([...DEFAULT_TEST_PATTERNS, ...(testPatterns ?? [])]);
  return (file) => matchesAny(matchers, file);
}

/**
 * What a change loosens, one entry per check in WEAKENING_CHECKS order. An
 * item on the `base` side is a removed line, cited at the base. A check that
 * should have read a file `diffLines` could not is `checked: false`.
 *
 * @param {{files: Array<{path: string, from?: string, status: string,
 *   added: Array<{line: number, text: string}>, removed: Array<{line: number, text: string}>, unreadable?: string}>,
 *   baseSha: string, headSha: string, testPatterns?: string[]}} input `files` is `diffLines` output
 */
export function weakening({ files, baseSha, headSha, testPatterns = [] }) {
  const covered = new Set(files.filter((file) => matchesAny(ciMatchers, file.path))
    .flatMap((file) => file.added.flatMap((row) => checkCommand(row.text)?.kinds ?? [])));
  const context = { isTest: testFiles(testPatterns), covered };
  return WEAKENING_CHECKS.map((id) => {
    const { added = [], removed = [] } = DETECTORS[id];
    const items = files.flatMap((file) => [...added, ...removed].flatMap((detect) => detect(file, context)).map((found) => {
      const side = found.side ?? 'head';
      const where = side === 'base' ? file.from ?? file.path : file.path;
      const { line, text } = found.row;
      return { path: where, line, side, matched: found.matched, text, cite: autorunCite(where, line, side === 'base' ? baseSha : headSha) };
    }));
    items.sort((a, b) => compareText(a.path, b.path) || compareText(a.side, b.side) || a.line - b.line || compareText(a.matched, b.matched));
    const unread = files.filter((file) => file.unreadable && READS[id](file, context));
    if (!unread.length) return { id, checked: true, items };
    const reason = unread.map((file) => `could not read ${file.path}: ${file.unreadable}`).join('; ');
    return { id, checked: false, reason, items };
  });
}

/**
 * The checks that need only the text being added, for a guard that sees an
 * edit before there is a diff.
 *
 * @param {{path: string, text: string, testPatterns?: string[]}} input `path` relative to the repository, with `/`
 * @returns {Array<{id: string, line: number, matched: string}>} lines counted within `text`
 */
export function weakeningInText({ path, text, testPatterns = [] }) {
  const file = {
    path, status: 'modified', removed: [],
    added: String(text).split(/\r?\n/).map((row, index) => ({ line: index + 1, text: row })),
  };
  const context = { isTest: testFiles(testPatterns) };
  return WEAKENING_CHECKS.flatMap((id) => (DETECTORS[id].added ?? [])
    .flatMap((detect) => detect(file, context))
    .sort((a, b) => a.row.line - b.row.line)
    .map((found) => ({ id, line: found.row.line, matched: found.matched })));
}
