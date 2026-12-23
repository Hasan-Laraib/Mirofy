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

import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ChangeSetError, withRevisionCheckout } from './git-history.mjs';

export const DEFAULT_TIMEOUT_SECONDS = 600;
const TAIL_LINES = 40;
const TESTS_TOKEN = '{tests}';

/** @typedef {{command: string, setup?: string|null, share?: string[], timeoutSeconds?: number}} ProveOptions */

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
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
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
    const chunks = [];
    let timedOut = false;
    let settled = false;
    let child;
    const finish = (exitCode, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const lines = (Buffer.concat(chunks).toString('utf8') + extra).split(/\r?\n/);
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
    child.stdout.on('data', (data) => chunks.push(data));
    child.stderr.on('data', (data) => chunks.push(data));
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
 */
export async function runProof(dir, revision, options, { tests }, warnings = []) {
  const timeoutMs = Math.max(1, Number(options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)) * 1000;
  const wantsTests = usesTests(options.command);
  const shares = resolveShares(dir, options.share ?? []);
  if (wantsTests && !(tests ?? []).length) {
    return { outcome: 'skipped', exitCode: null, durationMs: 0, command: options.command, ran: false,
      tail: ['this state reaches no test files, so the command was not run'] };
  }
  const refused = (tests ?? []).map((file) => [file, unquotable(file)]).find(([, why]) => why);
  if (wantsTests && refused) {
    return { outcome: 'skipped', exitCode: null, durationMs: 0, command: options.command, ran: false,
      tail: [`not run: the test path ${JSON.stringify(refused[0])} cannot be passed to the shell safely (${refused[1]}), so this state is unproven`] };
  }
  const command = wantsTests ? expandTests(options.command, tests ?? []) : String(options.command);
  return withRevisionCheckout(dir, revision, async (root) => {
    const made = [];
    try {
      try {
        linkShares(root, shares, made);
      } catch (error) {
        return { outcome: 'setup-failed', exitCode: null, durationMs: 0, command, ran: true, tail: [String(error.message)] };
      }
      if (options.setup) {
        const setup = await runShell(options.setup, root, timeoutMs);
        if (setup.timedOut || setup.exitCode !== 0) {
          return { outcome: 'setup-failed', exitCode: setup.exitCode, durationMs: setup.durationMs, command, ran: true,
            tail: setup.timedOut ? [...setup.tail, `setup stopped after ${timeoutMs / 1000}s`].slice(-TAIL_LINES) : setup.tail };
        }
      }
      const run = await runShell(command, root, timeoutMs);
      const outcome = run.timedOut ? 'timeout' : run.exitCode === 0 ? 'pass' : 'fail';
      return { outcome, exitCode: run.exitCode, durationMs: run.durationMs, command, ran: true, tail: run.tail };
    } finally {
      unlinkAll(made, warnings);
    }
  }, warnings);
}
