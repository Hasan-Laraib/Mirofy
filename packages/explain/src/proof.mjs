// Proof mode for `lanes`: run the user's own command where the claim is made.
//
// A pair can read "independent" from the imports and still fail when run. With
// --prove the command the user named runs on lane A, on lane B and on their
// merge, each in a temporary checkout, and the three outcomes are reported
// side by side. Nothing runs in the user's own checkout, and nothing runs that
// the user did not pass: the command and the optional setup are theirs, run
// verbatim (with `{tests}` expanded) through the platform shell.
//
// --share names directories (node_modules, a vendor cache) to link into each
// checkout instead of installing again. The links are removed before the
// checkout is, and only ever as links, so removing the checkout can never
// reach the shared contents.

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';
import { ChangeSetError, onInterrupt, withRevisionCheckout } from './git-history.mjs';

export const DEFAULT_TIMEOUT_SECONDS = 600;
const TAIL_LINES = 40;
const TESTS_TOKEN = '{tests}';
// More than the last 40 lines can ever need; older output is dropped while it is collected.
const KEEP_CHARS = 64 * 1024;

/** @typedef {{command: string, setup?: string|null, share?: string[], timeoutSeconds?: number}} ProveOptions */

/**
 * @typedef {{outcome: string, skip?: 'no-tests'|'unquotable', exitCode: number|null, durationMs: number, command: string,
 *   ran: boolean, setup?: {command: string, ran: boolean, exitCode: number|null}, tail: string[]}} ProofResult
 */

/** What a run's output says in place of the temporary checkout's path. */
export const CHECKOUT_PLACEHOLDER = '<checkout>';

/** Why a run was skipped: the state reaches no test file, or a test path the shell cannot take. */
export const SKIPPED = Object.freeze({ noTests: 'no-tests', unquotable: 'unquotable' });

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lines of a run's output with the temporary checkout's path replaced by
 * CHECKOUT_PLACEHOLDER, in every spelling a command may print it: as made, as
 * the file system resolves it, with '/' for the platform's separator, and as a
 * file URL encodes it. A test runner prints absolute paths, and this one is a
 * scratch directory under the user's home on Windows, which would otherwise go
 * into a pull-request body. Case-insensitive on Windows, where the path is.
 *
 * @param {string[]} lines
 * @param {string} tree the checkout's root
 */
export function withoutCheckoutPath(lines, tree) {
  const spellings = new Set();
  const real = (fn) => { try { return fn(tree); } catch { return null; } };
  for (const base of [tree, real(fs.realpathSync), real(fs.realpathSync.native)]) {
    if (!base) continue;
    spellings.add(base);
    spellings.add(base.split(path.sep).join('/'));
    spellings.add(base.split('\\').join('/'));
    const encoded = real(() => pathToFileURL(base).pathname);
    if (encoded) spellings.add(encoded.replace(/^\/(?=[A-Za-z]:)/, ''));
  }
  const ordered = [...spellings].filter((spelling) => spelling.length > 1).sort((a, b) => b.length - a.length);
  if (!ordered.length) return lines;
  const pattern = new RegExp(ordered.map(escapeRegExp).join('|'), process.platform === 'win32' ? 'gi' : 'g');
  return lines.map((line) => String(line).replace(pattern, CHECKOUT_PLACEHOLDER));
}

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Why a path cannot be passed to the platform shell safely, or null. cmd.exe
 * has no escape for a double quote inside quotes, and expands %NAME% (and, with
 * delayed expansion, !NAME!) even inside them, so on Windows such a path is
 * refused rather than escaped. POSIX single quoting has no such gap, so nothing is refused there.
 */
export function unquotable(value, platform = process.platform) {
  const text = String(value);
  if (platform !== 'win32') return null;
  if (CONTROL.test(text)) return 'it contains a control character';
  if (/["%!]/.test(text)) return 'it contains a quote, % or ! that cmd.exe cannot be told to take literally';
  return null;
}

/** One path as a single shell word for the platform's shell; throws for a path `unquotable` refuses. */
export function quoteForShell(value, platform = process.platform) {
  const text = String(value);
  const why = unquotable(text, platform);
  if (why) throw new TypeError(`cannot quote ${JSON.stringify(text)}: ${why}`);
  if (platform === 'win32') return `"${text}"`;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export const usesTests = (command) => String(command).includes(TESTS_TOKEN);

/**
 * Refuse a command that puts `{tests}` inside quotes. Each path is quoted as
 * one word when it is substituted; inside the user's own quotes that quoting
 * is undone (a path with `$(...)` runs under POSIX double quotes, and a `&`
 * ends the command under cmd.exe's), so the token must stand unquoted.
 */
export function assertTestsUnquoted(command, platform = process.platform) {
  const text = String(command);
  let state = null;
  for (let i = 0; i < text.length; i += 1) {
    if (text.startsWith(TESTS_TOKEN, i)) {
      const before = text.slice(0, i);
      const escape = platform === 'win32' ? (/\^/.test(before) ? 'a cmd escape (^)' : null)
        : /\\/.test(before) ? 'a backslash' : /\$\(|\$'|\$"|`/.test(before) ? 'a command substitution or $-quote' : null;
      if (escape) {
        throw new ChangeSetError(`--prove: {tests} must be a plain unquoted word and no shell substitution may precede it, but the command has ${escape} before it. `
          + 'That syntax can change how the quoting of each test path is read, so the command is refused; write it as: node test/run.js {tests}');
      }
      if (state) {
        throw new ChangeSetError(`--prove: {tests} sits inside ${state === '"' ? 'double' : 'single'} quotes. Each test path is already quoted as one word, `
          + 'and quotes around it would undo that, so write it unquoted: node test/run.js {tests}');
      }
      i += TESTS_TOKEN.length - 1;
      continue;
    }
    const ch = text[i];
    if (platform === 'win32') {
      if (ch === '"') state = state ? null : '"';
    } else if (state === "'") {
      if (ch === "'") state = null;
    } else if (state === '"') {
      if (ch === '"') state = null;
    } else if (ch === '"' || ch === "'") {
      state = ch;
    }
  }
}

/** The timeout in seconds, or a ChangeSetError for anything but a positive finite number. */
export function checkedTimeoutSeconds(value) {
  if (value === undefined || value === null) return DEFAULT_TIMEOUT_SECONDS;
  const seconds = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new ChangeSetError(`--timeout wants a positive number of seconds, not ${JSON.stringify(value)}`);
  return seconds;
}

/** `{tests}` replaced by the quoted paths, space separated. */
export function expandTests(command, tests, platform = process.platform) {
  const words = (tests ?? []).map((file) => quoteForShell(file, platform)).join(' ');
  return String(command).split(TESTS_TOKEN).join(words);
}

/**
 * The share paths, checked against the user's directory: each must exist and
 * stay inside it. Returns `{rel, target}` pairs.
 */
export function resolveShares(dir, share = []) {
  const root = path.resolve(dir);
  return share.map((entry) => {
    const text = String(entry);
    const target = path.resolve(root, text);
    const rel = path.relative(root, target);
    // Outside is `..` or `../...`; a directory named `..cache` is inside.
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new ChangeSetError(`--share ${JSON.stringify(text)} is outside the repository and is refused`);
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new ChangeSetError(`--share ${JSON.stringify(text)} is not an existing directory at ${root}`);
    }
    return { rel, target: fs.realpathSync(target) };
  });
}

function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/** Run one shell command to completion or timeout; resolves, never rejects. */
function runShell(command, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const decoder = new StringDecoder('utf8');
    let kept = '';
    let unhook = () => {};
    let timedOut = false;
    let settled = false;
    let child;
    const finish = (exitCode, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unhook();
      const lines = (kept + decoder.end() + extra).split(/\r?\n/);
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      resolve({ exitCode, timedOut, durationMs: Date.now() - started, tail: lines.slice(-TAIL_LINES) });
    };
    let timer;
    try {
      child = spawn(command, { shell: true, cwd, env: process.env, detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ exitCode: null, timedOut: false, durationMs: 0, tail: [String(error.message)] });
      return;
    }
    const collect = (data) => {
      kept += decoder.write(data);
      if (kept.length > 2 * KEEP_CHARS) kept = kept.slice(-KEEP_CHARS);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    // Ctrl-C reaches this process, not the detached child; the checkout cleanup asks for it first.
    unhook = onInterrupt(() => killTree(child));
    child.on('error', (error) => finish(null, `\n${error.message}`));
    child.on('close', (code) => finish(code));
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // A grandchild that survives would hold the pipes open; do not wait on it forever.
      setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(null); }, 3000).unref();
    }, timeoutMs);
  });
}

function linkShares(root, shares, made) {
  for (const { rel, target } of shares) {
    const link = path.join(root, rel);
    if (fs.existsSync(link)) throw new Error(`--share ${rel}: the checkout already has a file at that path`);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    made.push(link);
  }
}

/** Remove links, never their contents; a refusal is reported, not swallowed. */
function unlinkAll(made, warnings) {
  while (made.length) {
    const link = made.pop();
    try {
      fs.unlinkSync(link);
    } catch {
      try { fs.rmdirSync(link); } catch (error) {
        warnings.push(`could not remove the shared link ${path.basename(link)} (${error.code ?? error}); it is a link, delete it by hand`);
      }
    }
  }
}

/**
 * Run the command at `revision`.
 *
 * @param {string} dir the user's directory (never run in)
 * @param {string} revision a full sha
 * @param {ProveOptions} options
 * @param {{tests: string[]|null}} given the test paths this state reaches
 * @param {string[]} [warnings]
 * @returns {Promise<ProofResult>}
 */
export async function runProof(dir, revision, options, { tests }, warnings = []) {
  const timeoutMs = checkedTimeoutSeconds(options.timeoutSeconds) * 1000;
  const wantsTests = usesTests(options.command);
  if (wantsTests) assertTestsUnquoted(options.command);
  const shares = resolveShares(dir, options.share ?? []);
  if (wantsTests && !(tests ?? []).length) {
    return { outcome: 'skipped', skip: SKIPPED.noTests, exitCode: null, durationMs: 0, command: options.command, ran: false,
      tail: ['this state reaches no test files, so the command was not run'] };
  }
  const refused = (tests ?? []).map((file) => [file, unquotable(file)]).find(([, why]) => why);
  if (wantsTests && refused) {
    return { outcome: 'skipped', skip: SKIPPED.unquotable, exitCode: null, durationMs: 0, command: options.command, ran: false,
      tail: [`not run: the test path ${JSON.stringify(refused[0])} cannot be passed to the shell safely (${refused[1]}), so this state is unproven`] };
  }
  const command = wantsTests ? expandTests(options.command, tests ?? []) : String(options.command);
  const setupText = options.setup ? String(options.setup) : null;
  const setupRecord = (ran, exitCode) => (setupText ? { setup: { command: setupText, ran, exitCode } } : {});
  /** The run in the checkout at `root`: shares linked, setup, the command, links removed. */
  const runIn = async (root) => {
    const made = [];
    try {
      try {
        linkShares(root, shares, made);
      } catch (error) {
        return { outcome: 'setup-failed', exitCode: null, durationMs: 0, command, ran: false, ...setupRecord(false, null), tail: [String(error.message)] };
      }
      if (options.setup) {
        const setup = await runShell(options.setup, root, timeoutMs);
        if (setup.timedOut || setup.exitCode !== 0) {
          return { outcome: 'setup-failed', exitCode: null, durationMs: setup.durationMs, command, ran: false,
            ...setupRecord(true, setup.exitCode),
            tail: setup.timedOut ? [...setup.tail, `setup stopped after ${timeoutMs / 1000}s`].slice(-TAIL_LINES) : setup.tail };
        }
      }
      const run = await runShell(command, root, timeoutMs);
      const outcome = run.timedOut ? 'timeout' : run.exitCode === 0 ? 'pass' : 'fail';
      return { outcome, exitCode: run.exitCode, durationMs: run.durationMs, command, ran: true, ...setupRecord(true, 0), tail: run.tail };
    } finally {
      unlinkAll(made, warnings);
    }
  };
  return withRevisionCheckout(dir, revision, async (root, tree = root) => {
    const result = await runIn(root);
    // The output leaves with the checkout's path replaced, while that path still resolves.
    return { ...result, tail: withoutCheckoutPath(result.tail, tree) };
  }, warnings);
}
