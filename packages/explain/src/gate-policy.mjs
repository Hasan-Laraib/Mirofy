// The gate's policy: which checks block or warn, which paths are protected,
// what a pull request must say, and the draft `gate init` makes from the
// repository's own contributing text.
//
// A policy that cannot be read exactly is refused, so that a typo never
// silently turns a check off. Nothing here reads a file or runs a command.
// Text taken from the repository is kept raw; the renderers make it inert.

import vm from 'node:vm';
import { autorunCite, inert, jsonQuote } from './autorun.mjs';
import { DEFAULT_TEST_PATTERNS, compileGlob } from './impact.mjs';
import { SOURCE_FILE, WEAKENING_CHECKS } from './weakening.mjs';

export const POLICY_FILE = 'mirofy-gate.json';

/** Every check the gate knows. */
export const GATE_CHECKS = Object.freeze([
  ...WEAKENING_CHECKS,
  'package-lookalike', 'package-not-locked', 'package-not-found', 'package-brand-new',
  'many-files', 'tests-deleted', 'ci-edited', 'new-packages', 'autorun-added', 'hidden-unicode-added',
  'protected-path', 'rule-violation', 'claim-contradicted', 'gate-edited',
  'tests-missing', 'linked-issue-missing', 'disclosure-missing',
]);

// The replay on 150 merged changes of 5 public repositories (docs/gate-replay.md)
// set these lists: a block-level check that fired on more than 5% of them warns.
// checks-silenced and autorun-added moved to warn that way.
const REPLAY_WARN = Object.freeze(['checks-silenced', 'autorun-added']);

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  block: Object.freeze([
    'tests-deleted', ...WEAKENING_CHECKS.filter((id) => !REPLAY_WARN.includes(id)), 'package-not-found', 'package-lookalike',
    'package-not-locked', 'hidden-unicode-added', 'protected-path', 'rule-violation', 'claim-contradicted', 'gate-edited',
  ]),
  warn: Object.freeze([
    'many-files', 'ci-edited', 'new-packages', 'package-brand-new', ...REPLAY_WARN,
    'tests-missing', 'linked-issue-missing', 'disclosure-missing',
  ]),
  off: Object.freeze([]),
  protect: Object.freeze([]),
  require: Object.freeze({ linkedIssue: false, disclosure: null, testsWithSource: false }),
  allow: Object.freeze([]),
  // The guard judges a coding agent's edit as it happens, where silencing a
  // check is the failure it exists to stop; so it denies these whatever their
  // level in the gate, as well as every block-level finding.
  guard: Object.freeze({
    failClosed: false, shellCommands: true,
    deny: Object.freeze([
      'test-skipped', 'checks-silenced', 'ci-loosened', 'scripts-loosened', 'config-loosened',
      'autorun-added', 'hidden-unicode-added', 'protected-path', 'package-lookalike', 'tests-deleted',
    ]),
  }),
});

export class PolicyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'PolicyError';
    this.exitCode = 2;
  }
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// --- The disclosure pattern ----------------------------------------------

/** The longest disclosure pattern compiled. */
export const MAX_PATTERN_LENGTH = 200;
// How much of a pull request's text a pattern from the repository is run over,
// and for how long: several quantifiers in a row pass the checks below and can
// still backtrack for minutes.
const MAX_BODY_LENGTH = 20000;
const MATCH_TIMEOUT_MS = 500;

const QUANTIFIER = /^(?:[*+?]|\{(\d+)(,(\d*))?\})\??/;

/**
 * Why a pattern could make a match take exponential time, or null. Refused:
 * backreferences, lookbehind, and a group that repeats while holding a
 * quantifier or alternatives (`(a+)+`, `(a|a)*`).
 */
function unsafePattern(pattern) {
  if (pattern.length > MAX_PATTERN_LENGTH) return `is over ${MAX_PATTERN_LENGTH} characters`;
  // One entry per open group: whether it holds a quantifier or alternatives.
  const open = [false];
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const ch = pattern[index];
    if (ch === '\\') {
      if (!inClass && /^(?:[1-9]|k<)/.test(pattern.slice(index + 1))) return 'uses a backreference';
      index += 1;
    } else if (inClass) {
      inClass = ch !== ']';
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === '(') {
      const head = /^\(\?(?:<[=!]|<[^>]*>|[:=!])?/.exec(pattern.slice(index))?.[0] ?? '(';
      if (head === '(?<=' || head === '(?<!') return 'uses a lookbehind';
      open.push(false);
      index += head.length - 1;
    } else if (ch === ')') {
      const complex = open.pop() ?? false;
      const next = QUANTIFIER.exec(pattern.slice(index + 1));
      const repeats = next && (next[0][0] === '*' || next[0][0] === '+'
        || (next[1] !== undefined && (next[3] === '' || Number(next[3] ?? next[1]) > 1)));
      if (complex && repeats) return 'repeats a group that holds a quantifier or alternatives';
      open[open.length - 1] ||= complex;
    } else if (ch === '|') {
      open[open.length - 1] = true;
    } else {
      const quantifier = QUANTIFIER.exec(pattern.slice(index));
      if (quantifier) {
        open[open.length - 1] = true;
        index += quantifier[0].length - 1;
      }
    }
  }
  return null;
}

// --- Reading the file ------------------------------------------------------

/**
 * The line of each entry of a file already known to be valid JSON: `block:<id>`,
 * `warn:<id>`, `protect:<i>`, `allow:<i>` and `require.<key>`.
 */
function entryLines(text) {
  const lines = new Map();
  const token = /"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+|\n/g;
  let line = 1;
  const next = () => {
    let match = token.exec(text);
    while (match && match[0] === '\n') { line += 1; match = token.exec(text); }
    return match ? match[0] : null;
  };
  const value = (first, path) => {
    const [top, key] = path;
    if (path.length === 2 && (top === 'block' || top === 'warn' || top === 'off') && first[0] === '"') lines.set(`${top}:${JSON.parse(first)}`, line);
    if (path.length === 2 && (top === 'protect' || top === 'allow')) lines.set(`${top}:${key}`, line);
    if (path.length === 3 && top === 'guard' && key === 'deny' && first[0] === '"') lines.set(`guard.deny:${JSON.parse(first)}`, line);
    if (first === '[') {
      let index = 0;
      for (let item = next(); item !== ']' && item !== null; item = next()) {
        if (item !== ',') value(item, [...path, index++]);
      }
    } else if (first === '{') {
      for (let name = next(); name !== '}' && name !== null; name = next()) {
        if (name === ',') continue;
        const member = JSON.parse(name);
        if (path.length === 1 && top === 'require') lines.set(`require.${member}`, line);
        next();
        value(next(), [...path, member]);
      }
    }
  };
  value(next(), []);
  return lines;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A fresh, changeable copy of the default policy. */
const defaults = () => /** @type {any} */ (globalThis.structuredClone(DEFAULT_POLICY));

/**
 * The policy of a file's text, or the default when there is no file. A check
 * the file names in `block`, `warn` or `off` takes that level; every other
 * check keeps its default level. `gate-edited` always blocks.
 *
 * @param {string|null} text the file's contents, or null when there is none
 * @param {string} where how to name the file in an error
 * @returns {{policy: any, source: 'file'|'default', lines: Map<string, number>}}
 */
export function readPolicy(text, where) {
  if (text == null) return { policy: defaults(), source: 'default', lines: new Map() };
  const fail = (message) => { throw new PolicyError(`${where}: ${message}`); };
  const source = String(text).replace(/^\uFEFF/, '');
  let file;
  try {
    file = JSON.parse(source);
  } catch (error) {
    fail(`not valid JSON: ${inert(error.message)}`);
  }
  if (!isObject(file)) fail('the policy must be a JSON object');

  const known = (object, keys, prefix = '') => {
    for (const key of Object.keys(object)) if (!keys.includes(key)) fail(`unknown key ${jsonQuote(prefix + key)}`);
  };
  const section = (name) => {
    const value = file[name] ?? {};
    if (!isObject(value)) fail(`${name} must be an object`);
    known(value, Object.keys(DEFAULT_POLICY[name]), `${name}.`);
    return value;
  };
  const list = (name) => {
    const value = file[name];
    if (value !== undefined && !Array.isArray(value)) fail(`${name} must be a list`);
    return value;
  };
  const checkId = (id) => {
    if (!GATE_CHECKS.includes(id)) fail(`unknown check ${jsonQuote(id)}`);
    return id;
  };
  const words = (entry, field, at) => {
    if (typeof entry?.[field] !== 'string' || !entry[field].trim()) fail(`${at} needs a "${field}"`);
  };
  const glob = (entry, at) => {
    words(entry, 'path', at);
    try {
      compileGlob(entry.path);
    } catch (error) {
      fail(`${at}: ${error.message}`);
    }
  };

  known(file, [...Object.keys(DEFAULT_POLICY), 'drafted', '$schema', '$suggest']);
  if (file.version !== undefined && file.version !== 1) fail('version must be 1');
  // An id the file names takes that level; every other id keeps its default.
  const named = new Map();
  for (const level of ['block', 'warn', 'off']) {
    for (const id of list(level)?.map(checkId) ?? []) {
      if (named.has(id) && named.get(id) !== level) fail(`${jsonQuote(id)} is in both ${named.get(id)} and ${level}`);
      if (id === 'gate-edited' && level !== 'block') fail(`"gate-edited" cannot be in ${level}: a change to the gate's own files always blocks`);
      named.set(id, level);
    }
  }
  const levelled = (level) => [...new Set([
    ...DEFAULT_POLICY[level].filter((id) => (named.get(id) ?? level) === level),
    ...[...named].filter(([, at]) => at === level).map(([id]) => id),
  ])];

  const protect = list('protect') ?? [];
  protect.forEach((entry, index) => {
    const at = `protect[${index}]`;
    glob(entry, at);
    words(entry, 'because', at);
    known(entry, ['path', 'because'], `${at}.`);
  });
  const allow = list('allow') ?? [];
  allow.forEach((entry, index) => {
    const at = `allow[${index}]`;
    words(entry, 'check', at);
    if (checkId(entry.check) === 'gate-edited') fail(`${at} cannot name "gate-edited"; pass --allow-gate-changes for the run`);
    glob(entry, at);
    words(entry, 'because', at);
    known(entry, ['check', 'path', 'because'], `${at}.`);
  });

  const require = { ...DEFAULT_POLICY.require, ...section('require') };
  for (const key of ['linkedIssue', 'testsWithSource']) {
    if (typeof require[key] !== 'boolean') fail(`require.${key} must be true or false`);
  }
  const { disclosure } = require;
  if (disclosure !== null) {
    const at = 'require.disclosure';
    if (!isObject(disclosure)) fail(`${at} must be null or {"pattern", "because"}`);
    known(disclosure, ['pattern', 'flags', 'because'], `${at}.`);
    words(disclosure, 'pattern', at);
    words(disclosure, 'because', at);
    if (disclosure.flags !== undefined && disclosure.flags !== 'i') fail(`${at}: flags can only be "i"`);
    const unsafe = unsafePattern(disclosure.pattern);
    if (unsafe) fail(`${at}: the pattern ${unsafe}`);
    try {
      new RegExp(disclosure.pattern, disclosure.flags);
    } catch (error) {
      fail(`${at}: ${inert(error.message)}`);
    }
  }

  const guard = { ...DEFAULT_POLICY.guard, ...section('guard') };
  for (const [key, value] of Object.entries(guard)) {
    if (key !== 'deny' && typeof value !== 'boolean') fail(`guard.${key} must be true or false`);
  }
  if (!Array.isArray(guard.deny)) fail('guard.deny must be a list');
  guard.deny = guard.deny.map(checkId);

  const policy = {
    version: 1,
    block: levelled('block'),
    warn: levelled('warn'),
    off: levelled('off'),
    protect, require, allow, guard,
  };
  return { policy, source: 'file', lines: entryLines(source) };
}

// --- Using it ----------------------------------------------------------------

/** How hard a check bites. A change to the gate's own files always blocks. */
export function levelOf(policy, id) {
  if (id === 'gate-edited' || policy.block.includes(id)) return 'block';
  return policy.warn.includes(id) ? 'warn' : 'off';
}

/**
 * Whether the guard denies a finding of this check at edit time: the gate's
 * own files always, a block-level check, and every check in `guard.deny`
 * whatever its level in the gate.
 */
export function guardDenies(policy, id) {
  return levelOf(policy, id) === 'block' || (policy.guard?.deny ?? []).includes(id);
}

/**
 * The first `allow` entry exempting a check on a path, or null. A finding
 * about no file, as one about the pull-request text is, has a null path, and
 * only an entry for `**` exempts it.
 *
 * @returns {{because: string, index: number}|null}
 */
export function allowed(policy, id, path) {
  if (id === 'gate-edited') return null;
  const covers = (glob) => (path == null ? glob === '**' : compileGlob(glob).test(path));
  const index = policy.allow.findIndex((entry) => entry.check === id && covers(entry.path));
  return index < 0 ? null : { because: policy.allow[index].because, index };
}

const result = (id, items) => ({ id, checked: true, applicable: true, reason: null, items });
const inapplicable = (id, reason) => ({ id, checked: true, applicable: false, reason, items: [] });
const undecided = (id, reason) => ({ id, checked: false, applicable: true, reason, items: [] });

/** Text without its HTML comments, which a pull request template fills with the very words asked for. */
function written(body) {
  let out = '';
  let from = 0;
  for (let open = body.indexOf('<!--'); open >= 0; open = body.indexOf('<!--', from)) {
    out += `${body.slice(from, open)} `;
    const close = body.indexOf('-->', open + 4);
    // Never closed: drop the marker alone, so the text after it is still read.
    if (close < 0) return out + body.slice(open + 4);
    from = close + 3;
  }
  return out + body.slice(from);
}

const ISSUE_LINKS = Object.freeze([
  /(^|\s)#\d+\b/, /(?<![\w.-])[\w.-]+\/[\w.-]+#\d+\b/, /https:\/\/github\.com\/[^\s]+\/issues\/\d+/,
]);

/** Whether the pattern matches, or null when it was not decided in time. */
function matchesInTime({ pattern, flags }, text) {
  try {
    return vm.runInNewContext('new RegExp(pattern, flags).test(text)', { pattern, flags, text }, { timeout: MATCH_TIMEOUT_MS });
  } catch (error) {
    if (error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return null;
    throw error;
  }
}

/** Source files changed while no test file was added or modified. */
function untested(changes, testPatterns) {
  const matchers = [...DEFAULT_TEST_PATTERNS, ...(testPatterns ?? [])].map(compileGlob);
  const isTest = (file) => matchers.some((matcher) => matcher.test(file));
  const kept = changes.filter((change) => change.status !== 'deleted');
  if (kept.some((change) => isTest(change.path))) return [];
  return kept.filter((change) => SOURCE_FILE.test(change.path))
    .sort((a, b) => compareText(a.path, b.path))
    .map((change) => ({ path: change.path, line: null, status: change.status, cite: autorunCite(change.path, null, null) }));
}

/**
 * What the policy requires of a change and its pull-request text.
 *
 * @param {{policy: any, body: string|null, changes: Array<{status: string, path: string, from?: string}>,
 *   testPatterns?: string[]}} input `body` null when no text was given
 */
export function bodyChecks({ policy, body, changes, testPatterns = [] }) {
  const { linkedIssue, disclosure, testsWithSource } = policy.require;
  const text = body == null ? null : written(String(body));
  const aboutText = (id, required, met, detail) => {
    if (!required) return inapplicable(id, 'not required by the policy');
    if (text === null) return inapplicable(id, 'no pull-request text given');
    const found = met();
    if (found === null) return undecided(id, `the disclosure pattern took over ${MATCH_TIMEOUT_MS} ms; not decided`);
    return result(id, found ? [] : [{ path: null, line: null, detail }]);
  };
  return [
    aboutText('linked-issue-missing', linkedIssue, () => ISSUE_LINKS.some((pattern) => pattern.test(text)),
      'the pull-request text links no issue'),
    aboutText('disclosure-missing', disclosure,
      () => matchesInTime(disclosure, text.slice(0, MAX_BODY_LENGTH)),
      `the pull-request text has no disclosure: ${disclosure?.because}`),
    testsWithSource ? result('tests-missing', untested(changes, testPatterns)) : inapplicable('tests-missing', 'not required by the policy'),
  ];
}

/**
 * Changed paths the policy protects. A rename counts at either end.
 *
 * @param {{policy: any, changes: Array<{status: string, path: string, from?: string}>}} input
 */
export function protectedPaths({ policy, changes }) {
  if (!policy.protect.length) return inapplicable('protected-path', 'no protected paths in the policy');
  const entries = policy.protect.map((entry) => ({ matcher: compileGlob(entry.path), because: entry.because }));
  const items = changes.flatMap((change) => [change.path, change.from].flatMap((path) => {
    if (path == null) return [];
    const index = entries.findIndex((entry) => entry.matcher.test(path));
    if (index < 0) return [];
    return [{ path, line: null, status: change.status, because: entries[index].because, index, cite: autorunCite(path, null, null) }];
  }));
  return result('protected-path', items.sort((a, b) => compareText(a.path, b.path)));
}

// --- Drafting -----------------------------------------------------------------

/** The files a draft is read from, in the order their sentences are preferred. */
export const DRAFT_SOURCES = Object.freeze([
  'CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'AI_POLICY.md', 'AGENTS.md',
  '.github/PULL_REQUEST_TEMPLATE.md', '.github/pull_request_template.md',
]);

const DISCLOSURE = Object.freeze({ pattern: '(generated|assisted|written) (by|with)|\\bai\\b|\\bagent\\b', flags: 'i' });

const PHRASINGS = Object.freeze([
  Object.freeze({ field: 'require.linkedIssue', patterns: Object.freeze([
    /\b(?:link|reference|open)\s+(?:an?\s+|the\s+)?(?:related\s+)?issue\b/i, /\b(?:fixes|closes) #/i,
  ]) }),
  Object.freeze({ field: 'require.disclosure', patterns: Object.freeze([
    /\b(?:disclose|state|mention)\b.{0,60}\b(?:ai\b|llms?\b|generated|assist|agent)/i,
  ]) }),
  Object.freeze({ field: 'require.testsWithSource', patterns: Object.freeze([/\b(?:include|add|write|must have)\b.{0,30}\btests?\b/i]) }),
  Object.freeze({ field: '$suggest.protect', patterns: Object.freeze([/workflow.{0,60}(?:maintainer|review|approval)/i]) }),
]);

// A sentence saying something is not asked for must not draft a demand for it.
const NOT_ASKED = /\b(?:no need|not (?:necessary|required|needed)|(?:do not|don['’]t|does not|doesn['’]t) (?:need|have) to|needn['’]t)\b/i;

// Nor must one against opening an issue.
const NEVER_ISSUE = /\b(?:do not|don['’]t|never)\s+open\s+(?:an?\s+|the\s+)?(?:new\s+|related\s+)?issue\b/i;
// "Found a bug? Open an issue." invites a report; it asks nothing of a pull request.
const OPEN_ISSUE = /\bopen\s+(?:an?\s+|the\s+)?(?:related\s+)?issue\b/i;
const REPORTABLE = /\b(?:bug|problem|question|idea|suggestion)\b/i;
const FOUND_ONE = /\b(?:found|find|spot|spotted|notice|noticed|have|has|got)\b.{0,40}\b(?:bug|problem|question|idea|suggestion)\b/i;

/** Whether a sentence, after the one before it, invites a report. */
const invitesReport = (plain, before) => OPEN_ISSUE.test(plain)
  && (FOUND_ONE.test(plain) || (before.endsWith('?') && REPORTABLE.test(before)));

const FENCE = /^\s*(?:```|~~~)/;
const BLOCK_START = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/;

/** Each sentence of a Markdown text with the line it starts on. Fenced code is left out. */
function sentences(text) {
  const blocks = [];
  let block = null;
  let fenced = false;
  String(text).split(/\r?\n/).forEach((row, index) => {
    if (FENCE.test(row)) { fenced = !fenced; block = null; return; }
    if (fenced) return;
    const plain = row.replace(/<!--|-->/g, ' ').trim();
    if (!plain) { block = null; return; }
    if (!block || BLOCK_START.test(row)) blocks.push(block = []);
    block.push({ text: plain.replace(/^(?:#{1,6}|[-*+]|\d+[.)]|>)\s+(?:\[[ xX]\]\s+)?/, ''), line: index + 1 });
    if (/^\s*#/.test(row)) block = null;
  });
  return blocks.flatMap((rows) => {
    const joined = rows.map((row) => row.text).join(' ');
    let offset = 0;
    const starts = rows.map((row) => { const start = offset; offset += row.text.length + 1; return start; });
    return [...joined.matchAll(/[^\s](?:.*?[.!?](?=\s|$)|.*$)/g)].map((match) => ({
      sentence: match[0], line: rows[starts.findLastIndex((start) => start <= match.index)].line,
    }));
  });
}

/** A sentence without the Markdown that splits its words. */
const unmarked = (sentence) => sentence.replace(/\[([^[\]]*)\]\([^()]*\)/g, '$1').replace(/[*`]|__/g, '');

/**
 * A policy drafted from the repository's contributing text: the default, with
 * the requirements its sentences ask for, each citing the first that does.
 * Only `require` is switched on; a protected path is only suggested.
 *
 * @param {Array<{path: string, text: string}>} files
 */
export function draftPolicy(files) {
  const policy = defaults();
  const found = new Map();
  for (const source of DRAFT_SOURCES) {
    const file = files.find((entry) => entry.path === source);
    if (!file) continue;
    let before = '';
    for (const { sentence, line } of sentences(file.text)) {
      const plain = unmarked(sentence);
      const noIssue = NEVER_ISSUE.test(plain) || invitesReport(plain, before);
      before = plain;
      if (NOT_ASKED.test(plain)) continue;
      for (const { field, patterns } of PHRASINGS) {
        if (noIssue && field === 'require.linkedIssue') continue;
        if (!found.has(field) && patterns.some((pattern) => pattern.test(plain))) {
          found.set(field, { field, from: `${source}:${line}`, sentence });
        }
      }
    }
  }
  const drafted = PHRASINGS.flatMap(({ field }) => found.get(field) ?? []);
  for (const { field, from, sentence } of drafted) {
    if (field === 'require.linkedIssue') policy.require.linkedIssue = true;
    if (field === 'require.testsWithSource') policy.require.testsWithSource = true;
    if (field === 'require.disclosure') policy.require.disclosure = { ...DISCLOSURE, because: sentence };
    if (field === '$suggest.protect') policy.$suggest = [{ protect: { path: '.github/workflows/**', because: sentence }, from }];
  }
  // The draft writes an `off` list only when it switches a check off.
  if (!policy.off.length) delete policy.off;
  if (drafted.length) policy.drafted = drafted.map(({ field, from }) => ({ field, from }));
  return { policy, drafted };
}
