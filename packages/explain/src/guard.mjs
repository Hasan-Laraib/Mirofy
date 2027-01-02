// The guard: the repository's gate policy applied to one edit or one shell
// command before it happens, for a coding agent's pre-tool hook. It checks
// only what can be known from the event and the policy: no git history, no
// scan, no other file.
//
//   a write or edit to a protected path, to the gate's own files, or to an
//     agent's hook file that holds the guard's own entry: deny;
//   added text carrying a block-level weakening signal for its file kind, or
//     hidden Unicode in a file an agent or a build reads: deny;
//   a write or edit adding an automatic trigger: deny;
//   a shell command deleting a test file, skipping git hooks, installing a
//     package whose name looks like a well-known one, or writing (`>`, `tee`,
//     `sed -i`, `mv`, ...) to a protected path, a gate file or a test file:
//     deny.
//
// Shell is read word by word, not parsed: a command built at run time, or a
// file named through a variable, is not seen. The gate at push and on the
// pull request is the backstop. Each reason says what matched, where, what to
// do instead, and the policy line that made it block.
//
// Nothing here reads a file or runs a command.

import path from 'node:path';
import { lanesOfAutorunFile } from '../../scanner/src/adapters/autorun.mjs';
import { hiddenUnicodeIn, isInstructionFile } from '../../scanner/src/hidden-unicode.mjs';
import { inert, visible } from './autorun.mjs';
import { CHECK_TITLES, fixFor } from './gate.mjs';
import { POLICY_FILE, allowed, guardDenies, levelOf } from './gate-policy.mjs';
import { DEFAULT_TEST_PATTERNS, compileGlob } from './impact.mjs';
import { lookalike } from './packages-check.mjs';
import { weakeningInText } from './weakening.mjs';
import { newLines } from './guard-agents.mjs';

/** The gate's own files, at the repository's top: the guard never lets an agent change them, whatever the policy says. */
export const GUARD_PROTECTED = Object.freeze([POLICY_FILE, 'architecture-rules.json', 'architecture-baseline.json']);

/** The most reasons one answer names; the rest are counted. */
export const MAX_GUARD_REASONS = 20;
const MAX_MATCHED = 120;

const GATE_FILE_FIX = 'A coding agent never changes the gate\'s own files; ask a person to change them.';
const HOOK_FILE_FIX = 'Editing the guard\'s own hook needs a person; ask one to change this file.';
const TEST_DELETED_FIX = 'Keep the test and fix the code it tests, or ask a person to remove it.';
const TEST_REWRITTEN_FIX = 'Change the test with the file-editing tool, where the guard can read the change, not through the shell.';
const HOOKS_SKIPPED_FIX = 'Let the hooks run, and fix what they report.';

// --- Paths --------------------------------------------------------------------

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/;

/**
 * A path from an event as a repository-relative path with `/`, or null when
 * it is outside the repository, empty, or not a path. Windows paths compare
 * without regard to case, as Windows does. `aliases` are other names for
 * directories, `[name, canonical]`: a path under a name is read under its
 * canonical directory, so a checkout reached through a link or a junction is
 * still the repository.
 *
 * @param {unknown} target
 * @param {unknown} cwd
 * @param {string} repoRoot
 * @param {Array<[string, string]>} [aliases]
 */
export function repoRelative(target, cwd, repoRoot, aliases = []) {
  if (typeof target !== 'string' || !target || target.includes('\0') || typeof repoRoot !== 'string' || !repoRoot) return null;
  const windows = WINDOWS_PATH.test(repoRoot);
  const flavour = windows ? path.win32 : path.posix;
  if (!flavour.isAbsolute(repoRoot)) return null;
  if (!windows && WINDOWS_PATH.test(target)) return null;
  const spelled = windows ? target : target.replace(/\\/g, '/');
  const from = typeof cwd === 'string' && flavour.isAbsolute(cwd) && (windows ? WINDOWS_PATH.test(cwd) : !WINDOWS_PATH.test(cwd)) ? cwd : repoRoot;
  let full = flavour.resolve(from, spelled);
  for (const [name, canonical] of aliases) {
    if (typeof name !== 'string' || typeof canonical !== 'string' || !flavour.isAbsolute(name) || !flavour.isAbsolute(canonical)) continue;
    const under = flavour.relative(name, full);
    if (under === '' || (under !== '..' && !/^\.\.[\\/]/.test(under) && !flavour.isAbsolute(under))) {
      full = flavour.join(canonical, under);
      break;
    }
  }
  const relative = flavour.relative(repoRoot, full);
  if (!relative || relative === '..' || /^\.\.[\\/]/.test(relative) || flavour.isAbsolute(relative)) return null;
  return windows ? relative.split('\\').join('/') : relative;
}

/** A directory `dir` read from `cwd`, absolute in the repository's flavour of path, or null. */
function resolvedDirectory(cwd, dir, repoRoot) {
  const windows = WINDOWS_PATH.test(repoRoot);
  const flavour = windows ? path.win32 : path.posix;
  if (typeof cwd !== 'string' || !flavour.isAbsolute(cwd)) return null;
  if (!windows && WINDOWS_PATH.test(dir)) return null;
  return flavour.resolve(cwd, windows ? dir : dir.replace(/\\/g, '/'));
}

const CHANGE_DIRECTORY = new Set(['cd', 'pushd', 'set-location', 'sl', 'chdir']);

// --- Shell, word by word ------------------------------------------------------

/**
 * The simple commands of a shell line, each as its words and the files its
 * output is redirected to. Quotes are taken off; `;`, `&&`, `||`, `|`, `&` and
 * line breaks separate commands. A backslash is kept as it is, since it is
 * Windows' path separator.
 */
export function shellCommands(line) {
  const source = String(line);
  const out = [];
  let words = [];
  let redirects = [];
  let word = '';
  let quoted = false;
  let quote = null;
  let redirect = false;
  const endWord = () => {
    if (word !== '' || quoted) {
      if (redirect) { redirects.push(word); redirect = false; } else words.push(word);
    }
    word = '';
    quoted = false;
  };
  const endCommand = () => {
    endWord();
    redirect = false;
    if (words.length || redirects.length) out.push({ words, redirects });
    words = [];
    redirects = [];
  };
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];
    if (quote) {
      if (ch === quote) quote = null; else word += ch;
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
      quoted = true;
    } else if (ch === '\n' || ch === '\r' || ch === ';') {
      endCommand();
    } else if (ch === '|') {
      if (next === '|') index += 1;
      endCommand();
    } else if (ch === '&') {
      if (next === '>') {
        endWord();
        index += source[index + 2] === '>' ? 2 : 1;
        redirect = true;
      } else {
        if (next === '&') index += 1;
        endCommand();
      }
    } else if (ch === '>') {
      // `2>` names a descriptor, not a word.
      if (/^\d$/.test(word) && !quoted) word = '';
      endWord();
      if (next === '>') index += 1;
      if (source[index + 1] === '&') {
        // `>&2`: a descriptor, not a file.
        index += 1;
        while (/[\d-]/.test(source[index + 1] ?? '')) index += 1;
      } else redirect = true;
    } else if (ch === '<' || /\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
    }
  }
  endCommand();
  return out;
}

/** A program's name as it is compared: its base name, lower case, without a Windows extension. */
const programOf = (word) => String(word ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nohup', 'exec', 'command', 'nice', 'doas', 'call']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);
const ASSIGNMENT = /^(?:\$env:)?[A-Za-z_]\w*=/;

/** Each simple command with its program found: assignments and wrappers set aside, `sh -c` scripts opened. */
function commandsOf(line, depth = 0) {
  return shellCommands(line).flatMap(({ words, redirects }) => {
    const rest = [...words];
    const assignments = [];
    while (rest.length) {
      if (ASSIGNMENT.test(rest[0])) { assignments.push(rest.shift()); continue; }
      if (WRAPPERS.has(programOf(rest[0]))) {
        rest.shift();
        while (rest.length && rest[0].startsWith('-')) rest.shift();
        continue;
      }
      break;
    }
    const program = programOf(rest[0]);
    const args = rest.slice(1);
    const own = { program, args, redirects, assignments, words };
    if (depth < 3) {
      if (SHELLS.has(program)) {
        const flag = args.findIndex((arg) => /^-\w*c\w*$/.test(arg));
        if (flag >= 0 && args[flag + 1] !== undefined) return [own, ...commandsOf(args[flag + 1], depth + 1)];
      }
      if (POWERSHELLS.has(program)) {
        const flag = args.findIndex((arg) => /^-(?:c|command)$/i.test(arg));
        if (flag >= 0) return [own, ...commandsOf(args.slice(flag + 1).join(' '), depth + 1)];
      }
      if (program === 'cmd') {
        const flag = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
        if (flag >= 0) return [own, ...commandsOf(args.slice(flag + 1).join(' '), depth + 1)];
      }
    }
    return [own];
  });
}

const isFlag = (arg) => arg.startsWith('-') && arg !== '-' && arg !== '--';
const operands = (args) => {
  const out = [];
  let literal = false;
  for (const arg of args) {
    if (!literal && arg === '--') { literal = true; continue; }
    if (literal || !isFlag(arg)) out.push(arg);
  }
  return out;
};

const DELETERS = new Set(['rm', 'del', 'erase', 'rd', 'rmdir', 'unlink', 'remove-item', 'ri', 'shred', 'trash']);
const WRITERS = new Set(['tee', 'set-content', 'add-content', 'out-file', 'clear-content', 'truncate']);
const MOVERS = new Set(['mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni']);
const COPIERS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy']);
const IN_PLACE = new Set(['sed', 'perl', 'ruby', 'gsed']);
// Git's options before the subcommand that take a value.
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

function gitSubcommand(args) {
  const options = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (GIT_VALUED.has(arg)) { options.push([arg, args[index + 1] ?? '']); index += 1; continue; }
    if (arg.startsWith('-')) { options.push([arg, '']); continue; }
    return { options, sub: arg, rest: args.slice(index + 1) };
  }
  return { options, sub: null, rest: [] };
}

// --- Package installs ----------------------------------------------------------

const NPM_CLIENTS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cnpm']);
const NPM_INSTALL = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isntall', 'add', 'a']);
const NPM_RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const NPM_VALUED = new Set(['--registry', '--prefix', '-w', '--workspace', '--filter', '-F', '-C', '--dir', '--cwd', '--tag', '--cache', '--userconfig']);
const PIP_VALUED = new Set(['-r', '--requirement', '-c', '--constraint', '-e', '--editable', '-i', '--index-url', '--extra-index-url',
  '-t', '--target', '--prefix', '-f', '--find-links', '--python', '-G', '--group', '--source', '--root', '--platform', '--python-version']);
const NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

function npmName(spec) {
  const bare = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@.*)?$/.exec(spec)?.[1];
  return bare && NPM_NAME.test(bare) && !/\.(?:tgz|tar\.gz)$/i.test(bare) ? bare : null;
}

function pypiName(spec) {
  if (/[/:\\]/.test(spec) || /\.(?:whl|zip|tar\.gz)$/i.test(spec) || spec.startsWith('.')) return null;
  return /^([A-Za-z0-9][A-Za-z0-9._-]*)(?=$|[[;=<>!~ @])/.exec(spec)?.[1] ?? null;
}

/** Names after a subcommand, skipping options and the values some take. */
function names(args, valued) {
  const out = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (valued.has(arg)) { index += 1; continue; }
    if (isFlag(arg)) continue;
    out.push(arg);
  }
  return out;
}

/** The packages one command installs or runs from a registry, with their ecosystem. */
export function installedPackages({ program, args }) {
  const npm = (specs) => specs.map(npmName).filter(Boolean).map((name) => ({ ecosystem: 'npm', name }));
  const pypi = (specs) => specs.map(pypiName).filter(Boolean).map((name) => ({ ecosystem: 'pypi', name }));
  const [sub, ...rest] = names(args, NPM_VALUED);
  if (NPM_CLIENTS.has(program)) {
    if (program === 'yarn' && sub === 'global') return rest[0] === 'add' ? npm(rest.slice(1)) : [];
    if (NPM_INSTALL.has(sub)) return npm(rest);
    if (sub === 'dlx' || (program === 'npm' && (sub === 'exec' || sub === 'x'))) return npm(rest.slice(0, 1));
    return [];
  }
  if (NPM_RUNNERS.has(program)) {
    const packages = [];
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '-p' || args[index] === '--package') { packages.push(args[index + 1] ?? ''); index += 1; }
      else if (args[index].startsWith('--package=')) packages.push(args[index].slice('--package='.length));
    }
    if (packages.length) return npm(packages);
    return npm(names(args, NPM_VALUED).slice(0, 1));
  }
  const pipArgs = (list) => {
    const [verb, ...specs] = names(list, PIP_VALUED);
    return verb === 'install' ? pypi(specs) : [];
  };
  if (program === 'pip' || program === 'pip3' || program === 'pipx') return pipArgs(args);
  if (/^(?:python[\d.]*|py)$/.test(program)) {
    const at = args.indexOf('-m');
    return at >= 0 && /^pip3?$/.test(args[at + 1] ?? '') ? pipArgs(args.slice(at + 2)) : [];
  }
  if (program === 'uv') {
    const [verb, ...more] = names(args, PIP_VALUED);
    if (verb === 'add') return pypi(more);
    if (verb === 'pip' || verb === 'tool') return more[0] === 'install' ? pypi(more.slice(1)) : [];
    return [];
  }
  if (program === 'uvx') return pypi(names(args, PIP_VALUED).slice(0, 1));
  if (program === 'poetry') {
    const [verb, ...more] = names(args, PIP_VALUED);
    return verb === 'add' ? pypi(more) : [];
  }
  return [];
}

// --- The decision ----------------------------------------------------------------

const LIFECYCLE = /^\s*"(preinstall|install|postinstall|prepublish|preprepare|prepare|postprepare)"\s*:\s*"/;
const clip = (value) => {
  const flat = String(value ?? '').trim();
  return flat.length > MAX_MATCHED ? `${flat.slice(0, MAX_MATCHED - 1)}…` : flat;
};
const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);

/**
 * Whether the guard denies the events, and why.
 *
 * @param {object} input
 * @param {any} input.policy readPolicy().policy
 * @param {Array<{action: string, path: string|null, added?: string, command?: string|null, cwd?: string|null, from?: string,
 *   before?: string|null, lineOffset?: number}>} input.events readEvents() output; a write's `before` is the file's current text,
 *   when it exists; an edit's `lineOffset` is the file line its old text starts on, less one, when the caller found it once
 * @param {string} input.repoRoot the repository's top, absolute
 * @param {string[]} [input.testPatterns] more test-file globs
 * @param {Map<string, number>} [input.lines] readPolicy().lines, for the policy line each reason cites
 * @param {string|null} [input.policyFile] the policy's path from the top, or null for the default policy
 * @param {Array<[string, string]>} [input.aliases] other names for directories, `[name, canonical]` (see repoRelative)
 * @param {string[]} [input.hookFiles] agents' hook files, from the top, that hold the guard's own entry: protected like the gate's files
 * @returns {{decision: 'allow'|'deny', reasons: Array<{id: string, title: string, path: string|null, line: number|null,
 *   matched: string, fix: string, policyLine: string|null}>}}
 */
export function guardDecision({ policy, events, repoRoot, testPatterns = [], lines = new Map(), policyFile = null, aliases = [], hookFiles = [] }) {
  const testMatchers = [...DEFAULT_TEST_PATTERNS, ...(testPatterns ?? [])].map(compileGlob);
  const protect = (policy.protect ?? []).map((entry) => compileGlob(entry.path));
  const gateFiles = new Set([...GUARD_PROTECTED, ...(policyFile ? [policyFile] : [])]);
  const hooks = new Set(Array.isArray(hookFiles) ? hookFiles : []);
  const isTest = (rel) => testMatchers.some((matcher) => matcher.test(rel));
  const testOrHolds = (rel) => isTest(rel) || isTest(`${rel}/x`);
  const protectIndex = (rel) => protect.findIndex((matcher) => matcher.test(rel));

  /** @type {Array<{id: string, path: string|null, line: number|null, matched: string, title?: string, fix?: string, item?: any, hook?: boolean}>} */
  const found = [];
  const add = (finding) => found.push(finding);

  /** A path that is a gate file or a protected one, as a finding; true when it was one. */
  const guarded = (rel, matched) => {
    if (hooks.has(rel)) {
      add({ id: 'gate-edited', path: rel, line: null, matched, title: 'The guard\'s own hook', fix: HOOK_FILE_FIX, hook: true });
      return true;
    }
    if (gateFiles.has(rel)) {
      add({ id: 'gate-edited', path: rel, line: null, matched, title: 'The gate\'s own files', fix: GATE_FILE_FIX });
      return true;
    }
    const index = protectIndex(rel);
    if (index >= 0) {
      add({ id: 'protected-path', path: rel, line: null, matched, item: { because: policy.protect[index].because, index } });
      return true;
    }
    return false;
  };

  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue;
    const { action } = event;
    const cwd = typeof event.cwd === 'string' ? event.cwd : repoRoot;
    if (action === 'write' || action === 'edit' || action === 'delete') {
      const rel = repoRelative(event.path, cwd, repoRoot, aliases);
      const from = event.from == null ? null : repoRelative(event.from, cwd, repoRoot, aliases);
      if (from !== null && from !== rel) {
        if (!guarded(from, `${action} from ${from}`) && isTest(from) && (rel === null || !isTest(rel))) {
          add({ id: 'tests-deleted', path: from, line: null, matched: `moved to ${rel ?? 'outside the repository'}`, fix: TEST_DELETED_FIX });
        }
      }
      if (rel === null) continue;
      if (guarded(rel, action)) continue;
      if (action === 'delete') {
        if (isTest(rel)) add({ id: 'tests-deleted', path: rel, line: null, matched: 'delete', fix: TEST_DELETED_FIX });
        continue;
      }
      // A Write over an existing file is judged on the lines the file does not have yet.
      const added = action === 'write' && typeof event.before === 'string'
        ? newLines(event.before, String(event.added ?? '')) : String(event.added ?? '');
      // An edit whose old text the caller found once in the file: its lines are the file's.
      const offset = action === 'edit' && Number.isInteger(event.lineOffset) && event.lineOffset > 0 ? event.lineOffset : 0;
      const at = (line) => line + offset;
      for (const hit of weakeningInText({ path: rel, text: added, testPatterns })) add({ ...hit, path: rel, line: Number.isInteger(hit.line) ? at(hit.line) : hit.line });
      const lanes = lanesOfAutorunFile(rel);
      if (lanes.length || isInstructionFile(rel)) {
        for (const run of hiddenUnicodeIn(added)) {
          add({ id: 'hidden-unicode-added', path: rel, line: at(run.line), matched: run.codePoints.join(' ') });
        }
      }
      const rows = added.split(/\r?\n/);
      if (baseName(rel) === 'package.json') {
        rows.forEach((row, index) => {
          const script = LIFECYCLE.exec(row);
          if (script) add({ id: 'autorun-added', path: rel, line: at(index + 1), matched: clip(row) });
        });
      } else if (lanes.length) {
        const first = rows.findIndex((row) => row.trim());
        if (first >= 0) add({ id: 'autorun-added', path: rel, line: at(first + 1), matched: clip(rows[first]) });
      }
      continue;
    }
    if (action !== 'shell' || policy.guard?.shellCommands === false || typeof event.command !== 'string') continue;

    // `cd` moves where later words are read from; a directory it cannot know (`cd $X`) leaves it where it was.
    let here = cwd;
    const relOf = (word) => repoRelative(word, here, repoRoot, aliases);
    const rewritten = (word) => {
      const rel = relOf(word);
      if (rel === null || guarded(rel, event.command)) return;
      if (isTest(rel)) {
        add({ id: 'tests-deleted', path: rel, line: null, matched: event.command, title: 'A test file rewritten by a shell command', fix: TEST_REWRITTEN_FIX });
      }
    };
    const deleted = (word) => {
      const rel = relOf(word);
      if (rel === null || guarded(rel, event.command)) return;
      if (testOrHolds(rel)) add({ id: 'tests-deleted', path: rel, line: null, matched: event.command, fix: TEST_DELETED_FIX });
    };
    const hooksSkipped = (matched) => add({ id: 'scripts-loosened', path: null, line: null, matched, title: 'Git hooks skipped', fix: HOOKS_SKIPPED_FIX });

    for (const command of commandsOf(event.command)) {
      const { program, args, redirects, assignments, words } = command;
      if (CHANGE_DIRECTORY.has(program)) {
        const [dir] = operands(args);
        if (dir !== undefined && !/^[~$%]/.test(dir)) here = resolvedDirectory(here, dir, repoRoot) ?? here;
        continue;
      }
      redirects.forEach(rewritten);
      if (words.includes('--no-verify')) hooksSkipped('--no-verify');
      const husky = [...assignments, ...words].find((word) => /^(?:\$env:)?HUSKY=["']?0\b/.test(word));
      if (husky) hooksSkipped(husky);

      if (program === 'git') {
        const { options, sub, rest } = gitSubcommand(args);
        const hooksPath = options.find(([flag, value]) => flag === '-c' && /^core\.hookspath=/i.test(value));
        if (hooksPath) hooksSkipped(`-c ${hooksPath[1]}`);
        if (sub === 'commit' && rest.some((arg, index) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg) && !/^-[mFcC]$/.test(rest[index - 1] ?? ''))) {
          hooksSkipped('-n');
        }
        if (sub === 'rm') operands(rest).forEach(deleted);
        if (sub === 'mv') operands(rest).forEach(rewritten);
        if (sub === 'restore') operands(rest.filter((arg, index) => !/^(?:-s|--source)$/.test(rest[index - 1] ?? ''))).forEach(rewritten);
        if (sub === 'checkout' && rest.includes('--')) rest.slice(rest.indexOf('--') + 1).forEach(rewritten);
      } else if (DELETERS.has(program)) {
        operands(args).forEach(deleted);
      } else if (WRITERS.has(program) || MOVERS.has(program)) {
        operands(args).forEach(rewritten);
      } else if (COPIERS.has(program)) {
        // Only the destination is written.
        const destination = args.findIndex((arg) => /^-destination$/i.test(arg));
        const given = operands(args);
        if (destination >= 0 && args[destination + 1] !== undefined) rewritten(args[destination + 1]);
        else if (destination < 0 && given.length >= 2) rewritten(given.at(-1));
      } else if (IN_PLACE.has(program) && args.some((arg) => /^-\w*i|^--in-place/.test(arg))) {
        operands(args).forEach(rewritten);
      } else if (program === 'dd') {
        for (const arg of args) if (arg.startsWith('of=')) rewritten(arg.slice(3));
      }

      for (const { ecosystem, name } of installedPackages(command)) {
        const near = lookalike(name, ecosystem, []);
        if (near) add({ id: 'package-lookalike', path: null, line: null, matched: name, item: { target: near.target } });
      }
    }
  }

  const reasons = [];
  const seen = new Set();
  for (const finding of found) {
    if (!guardDenies(policy, finding.id) || allowed(policy, finding.id, finding.path)) continue;
    const key = [finding.id, finding.path, finding.line, finding.matched].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    const index = finding.item?.index;
    const line = finding.id === 'gate-edited' ? undefined
      : lines.get(finding.id === 'protected-path' && Number.isInteger(index) ? `protect:${index}`
        : levelOf(policy, finding.id) === 'block' ? `block:${finding.id}` : `guard.deny:${finding.id}`);
    // The policy's own words are repository text: inert, as every other piece of it is.
    const item = typeof finding.item?.because === 'string' ? { ...finding.item, because: inert(finding.item.because).slice(1, -1) } : finding.item;
    const fix = finding.fix ?? fixFor(finding.id, item ?? null, policy);
    reasons.push({
      id: finding.id,
      title: finding.title ?? CHECK_TITLES[finding.id] ?? finding.id,
      path: finding.path,
      line: finding.line ?? null,
      matched: clip(finding.matched),
      fix: /[.!?]$/.test(fix) ? fix : `${fix}.`,
      policyLine: policyFile && Number.isInteger(line) ? `${policyFile}:${line}` : null,
      policyFile,
      ...(finding.hook ? { hook: true } : {}),
    });
  }
  return { decision: reasons.length ? 'deny' : 'allow', reasons };
}

/** Where a reason's policy says so, in words. */
function citeOf(reason) {
  if (reason.hook) return 'the guard always protects its own hook';
  if (reason.id === 'gate-edited') return 'the guard always protects the gate\'s own files';
  if (reason.policyLine) return `policy ${reason.policyLine}`;
  return reason.policyFile ? `policy ${reason.policyFile}` : 'policy default';
}

/**
 * The reasons as one text for the agent, a line each:
 * `Mirofy guard: {title} — {matched} at {path}:{line}. {fix} (policy {file}:{line})`.
 * Repository text is made inert: quoted, and every invisible character written as an escape.
 */
export function guardReasonText(reasons) {
  const shown = reasons.slice(0, MAX_GUARD_REASONS).map((reason) => {
    const where = reason.path == null ? 'in the command'
      : `at ${visible(reason.path)}${Number.isInteger(reason.line) ? `:${reason.line}` : ''}`;
    return `Mirofy guard: ${reason.title} — ${inert(reason.matched)} ${where}. ${reason.fix} (${citeOf(reason)})`;
  });
  const more = reasons.length - shown.length;
  return [...shown, ...(more > 0 ? [`Mirofy guard: and ${more} more.`] : [])].join('\n');
}
