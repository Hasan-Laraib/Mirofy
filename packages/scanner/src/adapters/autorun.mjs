// The autorun reader (row 6.106): what a repository says runs by itself, and
// what it allows without asking, as cited facts.
//
// A checkout starts things nobody typed: a dev container's commands, an editor
// task set to run on folder open, an install script, a git hook, a CI event, a
// coding agent's hook or MCP server. Each is a statement in a file with a
// line, so each becomes one fact: `runs-automatically` (a trigger) or
// `grants-permission` (an allow-list, a mode, a token scope). Facts are
// statements of the file they cite, never a score and never a judgement.
//
// The reader opens files and nothing else: no command it finds is run, no
// network is touched. A file it cannot read (a YAML construct outside the
// subset, broken JSON, a file over MAX_AUTORUN_BYTES, a symbolic link) is a
// gap naming its line, and whatever else the file holds is still read.
//
// This adapter is deliberately NOT in ADAPTERS. It obeys the adapter contract
// and runs through `runAdapter`, but the default scan, its coverage file and
// every digest stay byte-identical; autorun is asked for explicitly.
import fs from 'node:fs';
import path from 'node:path';
import { posixPath } from '../adapter.mjs';
import { gitIgnored, repositoryFiles } from '../files.mjs';
import { parseYamlLines } from '../yaml-lines.mjs';
import { parseJsoncLines } from '../jsonc-lines.mjs';
import { hiddenUnicodeIn, isInstructionFile, visible } from '../hidden-unicode.mjs';

export const AUTORUN_ADAPTER_ID = 'autorun';
export const AUTORUN_LANES = Object.freeze(['open', 'install', 'commit-push', 'ci', 'agent', 'on-request', 'permission']);
export const AUTORUN_KINDS = Object.freeze({
  'trigger:editor-folder-open': 'open',
  'trigger:devcontainer-host': 'open',
  'trigger:devcontainer': 'open',
  'trigger:package-lifecycle': 'install',
  'trigger:package-test': 'on-request',
  'trigger:git-hook': 'commit-push',
  'trigger:workflow-event': 'ci',
  'trigger:workflow-run': 'ci',
  'trigger:workflow-uses': 'ci',
  'trigger:agent-hook': 'agent',
  'trigger:mcp-server': 'agent',
  'trigger:always-applied-rule': 'agent',
  'trigger:agent-session-command': 'agent',
  'permission:agent-allow': 'permission',
  'permission:agent-mode': 'permission',
  'permission:mcp-auto-enable': 'permission',
  'permission:editor-automatic-tasks': 'permission',
  'permission:workflow-token': 'permission',
});
export const MAX_AUTORUN_BYTES = 1048576;
export const GIT_HOOK_NAMES = Object.freeze([
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit',
  'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge',
  'pre-push', 'pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update',
  'reference-transaction', 'push-to-checkout', 'pre-auto-gc', 'post-rewrite', 'sendemail-validate',
  'fsmonitor-watchman', 'p4-changelist', 'p4-prepare-changelist', 'p4-post-changelist',
  'p4-pre-submit', 'post-index-change',
]);

const LINK_REASON = 'is a symbolic link; autorun does not follow links';
// What a bare `npm install` runs in the package root, in the order it runs them.
const LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
// `npm test` runs `pretest`, `test` and `posttest`.
const TEST_SCRIPTS = ['pretest', 'test', 'posttest'];
const DEVCONTAINER_COMMANDS = ['onCreateCommand', 'updateContentCommand', 'postCreateCommand', 'postStartCommand', 'postAttachCommand'];
const LEFTHOOK_FILES = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml'];
// Agent settings files that carry permissions and session commands as well as hooks.
const PERMISSION_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];
// Top-level keys of those files whose value is a command a session runs.
const SESSION_HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];

const DIRECTORY_LANES = Object.freeze({
  '.husky': ['commit-push'],
  '.githooks': ['commit-push'],
  '.github': ['ci', 'permission'],
  '.github/workflows': ['ci', 'permission'],
  '.claude': ['agent', 'permission'],
  '.gemini': ['agent', 'permission'],
  '.devcontainer': ['open'],
  '.vscode': ['open', 'permission'],
  '.cursor': ['agent'],
  '.cursor/rules': ['agent'],
});

/** Which lanes a file can hold entries of (a gap in it may hide one of these). */
export function lanesOfAutorunFile(relPath) {
  const rel = posixPath(String(relPath));
  const base = rel.split('/').pop();
  // a gap on a linked DIRECTORY hides every file under it
  const subdir = (re, bad) => (re.test(rel) && !bad.test(rel) ? true : false);
  const dirLanes = DIRECTORY_LANES[rel]
    ?? (subdir(/^\.devcontainer\/[^/]+$/, /\.json$/) ? ['open'] : null)
    ?? (subdir(/^\.cursor\/rules\/[^/]+$/, /\.mdc$/) ? ['agent'] : null);
  if (dirLanes) return [...dirLanes];
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(rel)) return ['ci', 'permission'];
  if (base === 'package.json') return ['install', 'on-request'];
  if (/^\.claude\/settings[^/]*\.json$/.test(rel) || rel === '.gemini/settings.json') return ['agent', 'permission'];
  if (rel === '.mcp.json' || /^\.cursor\/rules\/.+\.mdc$/.test(rel)) return ['agent'];
  if (rel === '.vscode/tasks.json' || /^\.devcontainer\/(?:[^/]+\/)?devcontainer\.json$/.test(rel)) return ['open'];
  if (rel === '.vscode/settings.json') return ['permission'];
  if (/^\.(?:husky|githooks)\/[^/]+$/.test(rel) || LEFTHOOK_FILES.includes(rel) || rel === '.pre-commit-config.yaml') {
    return ['commit-push'];
  }
  return [];
}

// ---- small helpers over both readers' nodes ---------------------------------

const isMap = (n) => n?.kind === 'map' || n?.kind === 'object';
const isSeq = (n) => n?.kind === 'seq' || n?.kind === 'array';
const isStr = (n) => n?.kind === 'scalar' || n?.kind === 'string';
const itemsOf = (n) => n.items;
/** The last entry of a mapping with this key (a repeated key: the last wins). */
const ent = (node, key) => (isMap(node) ? node.entries.findLast((e) => e.key === key) : undefined);
const get = (node, key) => ent(node, key)?.value;
const str = (node) => (isStr(node) ? String(node.value) : null);
const trimEnd = (text) => text.replace(/\n+$/, '');
const quoteArg = (value) => (value === '' || /[\s"'\\]/.test(value) ? JSON.stringify(value) : value);
const WORD = { map: 'mapping', seq: 'sequence', str: 'string' };
/**
 * A key from the repository as a gap reason names it: as it is when it is
 * letters, digits, `_` and `-`, else JSON-quoted with every invisible
 * character written `\u{XXXX}`, so a reason is inert wherever it is printed.
 */
const keyText = (key) => (/^[A-Za-z0-9_-]+$/.test(String(key)) ? String(key) : visible(JSON.stringify(String(key))));

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const orEmpty = (v) => v ?? '';
// A quoted key is the repository's text, so an "at line" inside one is not the gap's line.
const lineOfReason = (reason) => {
  const m = /at line (\d+)/.exec(String(reason).replace(/"(?:[^"\\]|\\.)*"/g, '""'));
  return m ? Number(m[1]) : 0;
};

class Reading {
  constructor(root) {
    this.root = root;
    this.entries = [];
    this.gaps = [];
    this.inventory = new Set();
    this.ignored = [];
    this.linkGapped = new Set();
    this.dirStates = new Map();
    this.file = '';
  }

  abs(rel) {
    return path.join(this.root, ...rel.split('/'));
  }

  gap(rel, reason) {
    this.gaps.push({ path: rel, reason });
  }

  push(predicate, object, line, fields = {}) {
    this.entries.push({
      predicate,
      object,
      lane: AUTORUN_KINDS[object],
      path: this.file,
      line,
      event: fields.event ?? null,
      name: fields.name ?? null,
      detail: fields.detail ?? null,
      command: fields.command ?? null,
    });
  }

  trigger(kind, line, fields) {
    this.push('runs-automatically', `trigger:${kind}`, line, fields);
  }

  permission(kind, line, fields) {
    this.push('grants-permission', `permission:${kind}`, line, fields);
  }

  /** A known key must hold this shape; anything else is a gap and the file read goes on. */
  expect(node, type, what) {
    if (!node) return null;
    const kind = node.kind;
    if (kind === 'empty' || kind === 'unsupported' || kind === 'null') return null;
    const ok = type === 'map' ? isMap(node) : type === 'seq' ? isSeq(node) : isStr(node);
    if (ok) return node;
    this.gap(this.file, `${what} at line ${node.line} is not a ${WORD[type]}; autorun does not guess what it means`);
    return null;
  }

  /** The string a node holds, or a gap when it is something else. */
  text(node, what) {
    const ok = this.expect(node, 'str', what);
    return ok ? String(ok.value) : null;
  }

  /** The lstat of `rel` (a link is seen as a link, never followed), or null when nothing is there. */
  linkState(rel) {
    let st;
    try {
      st = fs.lstatSync(this.abs(rel));
    } catch {
      return null;
    }
    return st;
  }

  /** Every parent directory of `rel` inside the repository exists, is a directory, and is not a link. */
  ancestorsOk(rel) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (!this.dirStates.has(dir)) {
        const st = this.linkState(dir);
        let state = 'ok';
        if (!st) state = 'missing';
        else if (st.isSymbolicLink()) state = 'link';
        else if (!st.isDirectory()) state = 'missing';
        this.dirStates.set(dir, state);
        if (state === 'link') this.gap(dir, LINK_REASON);
      }
      if (this.dirStates.get(dir) !== 'ok') return false;
    }
    return true;
  }

  /** Names inside a directory, or [] when it is absent, a link, or its parents are. */
  list(rel) {
    if (!this.ancestorsOk(`${rel}/x`)) return [];
    try {
      return fs.readdirSync(this.abs(rel)).sort();
    } catch {
      return [];
    }
  }
}

// ---- readers per file -------------------------------------------------------

function parseJsonFile(r, text) {
  const { root, error } = parseJsoncLines(text);
  // Empty, blank or comments only: an empty object, so nothing runs and nothing is unread.
  if (error?.empty) return null;
  if (error) {
    r.gap(r.file, error.reason);
    return null;
  }
  if (!root) return null;
  if (!isMap(root)) {
    r.gap(r.file, `the file at line ${root.line} is not a mapping; autorun does not guess what it means`);
    return null;
  }
  return root;
}

function parseYamlFile(r, text) {
  const { root, gaps } = parseYamlLines(text.replace(/^\uFEFF/, ''));
  for (const g of gaps) r.gap(r.file, g.reason);
  if (!root || root.kind === 'empty' || root.kind === 'unsupported') return null;
  if (!isMap(root)) {
    r.gap(r.file, `the file at line ${root.line} is not a mapping; autorun does not guess what it means`);
    return null;
  }
  return root;
}

function joinCommand(command, args) {
  if (command == null) return null;
  return [command, ...args.map(quoteArg)].join(' ');
}

function stringItems(r, node, what) {
  const seq = r.expect(node, 'seq', what);
  if (!seq) return [];
  const out = [];
  for (const item of itemsOf(seq)) {
    const value = r.text(item, `${what} item`);
    if (value !== null) out.push({ value, line: item.line });
  }
  return out;
}

/**
 * Hooks, and, in a settings file that carries them (`permissions`), the
 * allow-list, the mode, MCP auto-enabling and the session commands.
 */
function readAgentSettings(r, root, { permissions }) {
  if (permissions) {
    const perms = r.expect(get(root, 'permissions'), 'map', 'permissions');
    if (perms) {
      for (const item of stringItems(r, get(perms, 'allow'), 'permissions.allow')) {
        r.permission('agent-allow', item.line, { detail: item.value });
      }
      const mode = ent(perms, 'defaultMode');
      const modeText = mode ? r.text(mode.value, 'permissions.defaultMode') : null;
      if (modeText !== null && modeText !== 'default' && modeText !== 'plan') {
        r.permission('agent-mode', mode.line, { detail: modeText });
      }
    }
    const all = ent(root, 'enableAllProjectMcpServers');
    if (all && all.value.kind === 'boolean' && all.value.value === true) {
      r.permission('mcp-auto-enable', all.line, { detail: 'enableAllProjectMcpServers' });
    }
    for (const item of stringItems(r, get(root, 'enabledMcpjsonServers'), 'enabledMcpjsonServers')) {
      r.permission('mcp-auto-enable', item.line, { detail: item.value });
    }
    // Commands a session runs while it is open: the status line, and the helpers that print an API key,
    // refresh or export cloud credentials, and make telemetry headers.
    const statusLine = r.expect(get(root, 'statusLine'), 'map', 'statusLine');
    const statusCommand = statusLine ? ent(statusLine, 'command') : null;
    const status = statusCommand ? r.text(statusCommand.value, 'statusLine.command') : null;
    if (status) r.trigger('agent-session-command', statusCommand.line, { event: 'statusLine', command: status });
    for (const key of SESSION_HELPERS) {
      const helper = ent(root, key);
      const helperCommand = helper ? r.text(helper.value, key) : null;
      if (helperCommand) r.trigger('agent-session-command', helper.line, { event: key, command: helperCommand });
    }
  }
  const hooks = r.expect(get(root, 'hooks'), 'map', 'hooks');
  if (!hooks) return;
  for (const event of hooks.entries) {
    const groups = r.expect(event.value, 'seq', `hooks.${keyText(event.key)}`);
    if (!groups) continue;
    for (const groupNode of itemsOf(groups)) {
      const group = r.expect(groupNode, 'map', `hooks.${keyText(event.key)} item`);
      if (!group) continue;
      const matcher = str(get(group, 'matcher'));
      const inner = r.expect(get(group, 'hooks'), 'seq', `hooks.${keyText(event.key)} hooks`);
      if (!inner) continue;
      for (const hookNode of itemsOf(inner)) {
        const hook = r.expect(hookNode, 'map', `hooks.${keyText(event.key)} hook`);
        if (!hook) continue;
        const type = str(get(hook, 'type')) ?? 'command';
        const body = ent(hook, 'command') ?? ent(hook, 'prompt');
        if (!body) {
          r.gap(r.file, `hooks.${keyText(event.key)} hook at line ${hook.line} has neither command nor prompt; `
            + 'autorun does not guess what it means');
          continue;
        }
        const command = r.text(body.value, `hook ${body.key}`);
        if (command === null || command === '') continue;
        r.trigger('agent-hook', body.line, { event: event.key, name: type, detail: matcher, command });
      }
    }
  }
}

function readMcpServers(r, root) {
  const servers = r.expect(get(root, 'mcpServers'), 'map', 'mcpServers');
  if (!servers) return;
  for (const server of servers.entries) {
    const body = r.expect(server.value, 'map', `mcpServers.${keyText(server.key)}`);
    if (!body) continue;
    const command = str(get(body, 'command'));
    const args = isSeq(get(body, 'args')) ? itemsOf(get(body, 'args')).map(str).filter((a) => a !== null) : [];
    r.trigger('mcp-server', server.line, {
      name: server.key,
      detail: str(get(body, 'url')) ?? str(get(body, 'httpUrl')),
      command: joinCommand(command, args),
    });
  }
}

function readTasks(r, root) {
  const tasks = r.expect(get(root, 'tasks'), 'seq', 'tasks');
  if (!tasks) return;
  for (const taskNode of itemsOf(tasks)) {
    const task = r.expect(taskNode, 'map', 'tasks item');
    if (!task) continue;
    const options = r.expect(get(task, 'runOptions'), 'map', 'runOptions');
    const runOn = options ? ent(options, 'runOn') : null;
    if (!runOn || str(runOn.value) !== 'folderOpen') continue;
    let command;
    if (str(get(task, 'type')) === 'npm') {
      const script = str(get(task, 'script'));
      command = script === null ? null : `npm run ${script}`;
    } else {
      const args = isSeq(get(task, 'args'))
        ? itemsOf(get(task, 'args')).map((a) => (isMap(a) ? str(get(a, 'value')) : str(a))).filter((a) => a !== null)
        : [];
      command = joinCommand(str(get(task, 'command')), args);
    }
    r.trigger('editor-folder-open', runOn.line, { event: 'folderOpen', name: str(get(task, 'label')), command });
  }
}

function devcontainerCommand(r, node, what) {
  if (isStr(node)) return String(node.value);
  if (isSeq(node)) {
    const parts = [];
    for (const item of itemsOf(node)) {
      const value = r.text(item, `${what} item`);
      if (value !== null) parts.push(quoteArg(value));
    }
    return parts.join(' ');
  }
  r.expect(node, 'str', what);
  return null;
}

function readDevcontainer(r, root) {
  const readProperty = (property, kind) => {
    const entry = ent(root, property);
    if (!entry) return;
    const value = entry.value;
    if (isMap(value)) {
      for (const sub of value.entries) {
        const command = devcontainerCommand(r, sub.value, `${property}.${keyText(sub.key)}`);
        if (command) r.trigger(kind, sub.line, { event: property, name: sub.key, command });
      }
      return;
    }
    if (value.kind === 'empty' || value.kind === 'unsupported' || value.kind === 'null') return;
    const command = devcontainerCommand(r, value, property);
    if (command) r.trigger(kind, value.line, { event: property, command });
  };
  readProperty('initializeCommand', 'devcontainer-host');
  for (const property of DEVCONTAINER_COMMANDS) readProperty(property, 'devcontainer');
}

function readPackage(r, root) {
  const name = str(get(root, 'name')) || null;
  const scripts = r.expect(get(root, 'scripts'), 'map', 'scripts');
  if (!scripts) return;
  for (const key of [...LIFECYCLE_SCRIPTS, ...TEST_SCRIPTS]) {
    const entry = ent(scripts, key);
    if (!entry) continue;
    const command = r.text(entry.value, `scripts.${key}`);
    if (command === null) continue;
    r.trigger(TEST_SCRIPTS.includes(key) ? 'package-test' : 'package-lifecycle', entry.line, { event: key, name, command });
  }
}

function readHookFile(r, text, hook) {
  const kept = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r/g, '').trimEnd();
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    if (/^(?:\.|source)\s+.*_\/husky\.sh/.test(trimmed)) return;
    kept.push({ line: index + 1, text: line });
  });
  if (!kept.length) return;
  r.trigger('git-hook', kept[0].line, { event: hook, command: kept.map((k) => k.text).join('\n') });
}

/** What lefthook runs for a script: `[<runner> ].lefthook/<hook>/<file>`. */
function scriptCommand(hook, file, body) {
  const runner = body ? str(get(body, 'runner')) : null;
  return `${runner ? `${runner} ` : ''}.lefthook/${hook}/${file}`;
}

function readLefthook(r, root) {
  for (const hook of GIT_HOOK_NAMES) {
    const node = r.expect(get(root, hook), 'map', hook);
    if (!node) continue;
    const commands = r.expect(get(node, 'commands'), 'map', `${hook}.commands`);
    if (commands) {
      for (const cmd of commands.entries) {
        const body = r.expect(cmd.value, 'map', `${hook}.commands.${keyText(cmd.key)}`);
        const run = body ? ent(body, 'run') : null;
        const command = run ? r.text(run.value, `${hook}.commands.${keyText(cmd.key)}.run`) : null;
        if (command) r.trigger('git-hook', run.line, { event: hook, name: cmd.key, command: trimEnd(command) });
      }
    }
    // `<hook>.scripts.<file>`: lefthook runs .lefthook/<hook>/<file>, through `runner` when one is named.
    const scripts = r.expect(get(node, 'scripts'), 'map', `${hook}.scripts`);
    if (scripts) {
      for (const script of scripts.entries) {
        const empty = ['empty', 'null'].includes(script.value.kind);
        const body = empty ? null : r.expect(script.value, 'map', `${hook}.scripts.${keyText(script.key)}`);
        if (!empty && !body) continue;
        r.trigger('git-hook', script.line, { event: hook, name: script.key, command: scriptCommand(hook, script.key, body) });
      }
    }
    const jobs = r.expect(get(node, 'jobs'), 'seq', `${hook}.jobs`);
    if (jobs) {
      for (const jobNode of itemsOf(jobs)) {
        const job = r.expect(jobNode, 'map', `${hook}.jobs item`);
        if (!job) continue;
        const run = ent(job, 'run');
        const script = ent(job, 'script');
        if (!run && !script) {
          // a group of jobs (or anything else) can hold commands autorun does not read
          r.gap(r.file, `${hook}.jobs item at line ${job.line} has neither run nor script; autorun does not guess what it means`);
          continue;
        }
        const name = str(get(job, 'name'));
        const command = run ? r.text(run.value, `${hook}.jobs run`) : null;
        if (command) r.trigger('git-hook', run.line, { event: hook, name, command: trimEnd(command) });
        const file = script ? r.text(script.value, `${hook}.jobs script`) : null;
        if (file) r.trigger('git-hook', script.line, { event: hook, name, command: scriptCommand(hook, file, job) });
      }
    }
  }
}

function readPreCommit(r, root) {
  const defaults = stringItems(r, get(root, 'default_stages'), 'default_stages').map((s) => s.value);
  const repos = r.expect(get(root, 'repos'), 'seq', 'repos');
  if (!repos) return;
  for (const repoNode of itemsOf(repos)) {
    const repo = r.expect(repoNode, 'map', 'repos item');
    if (!repo) continue;
    const url = str(get(repo, 'repo'));
    const rev = str(get(repo, 'rev'));
    const local = url === 'local';
    const hooks = r.expect(get(repo, 'hooks'), 'seq', 'repos hooks');
    if (!hooks) continue;
    for (const hookNode of itemsOf(hooks)) {
      const hook = r.expect(hookNode, 'map', 'repos hooks item');
      const idEntry = hook ? ent(hook, 'id') : null;
      const id = idEntry ? str(idEntry.value) : null;
      if (!id) continue;
      const own = isSeq(get(hook, 'stages')) ? stringItems(r, get(hook, 'stages'), 'stages').map((s) => s.value) : [];
      const stages = own.length ? own : defaults.length ? defaults : ['pre-commit'];
      const entry = local ? ent(hook, 'entry') : null;
      const entryText = entry ? str(entry.value) : null;
      r.trigger('git-hook', entryText ? entry.line : idEntry.line, {
        event: stages.join(','),
        name: id,
        detail: local || !url ? null : rev ? `${url}@${rev}` : url,
        command: entryText ? trimEnd(entryText) : null,
      });
    }
  }
}

function readPermissions(r, node, job) {
  const entry = ent(node, 'permissions');
  if (!entry) return;
  const value = entry.value;
  if (isStr(value)) {
    if (String(value.value) === 'write-all') r.permission('workflow-token', entry.line, { name: job, detail: 'write-all' });
    return;
  }
  const scopes = r.expect(value, 'map', 'permissions');
  if (!scopes) return;
  for (const scope of scopes.entries) {
    if (str(scope.value) === 'write') r.permission('workflow-token', scope.line, { name: job, detail: `${scope.key}: write` });
  }
}

function readWorkflow(r, root) {
  const on = ent(root, 'on');
  if (on) {
    const value = on.value;
    if (isStr(value)) {
      r.trigger('workflow-event', value.line, { event: String(value.value) });
    } else if (isSeq(value)) {
      for (const item of itemsOf(value)) {
        const name = r.text(item, 'on item');
        if (name) r.trigger('workflow-event', item.line, { event: name });
      }
    } else if (isMap(value)) {
      for (const event of value.entries) {
        if (event.key === 'schedule') {
          const crons = isSeq(event.value) ? itemsOf(event.value) : [];
          let any = false;
          for (const item of crons) {
            const cron = isMap(item) ? ent(item, 'cron') : null;
            const text = cron ? str(cron.value) : null;
            if (text === null) continue;
            any = true;
            r.trigger('workflow-event', cron.line, { event: 'schedule', detail: text });
          }
          if (!any) r.trigger('workflow-event', event.line, { event: 'schedule' });
        } else {
          r.trigger('workflow-event', event.line, { event: event.key });
        }
      }
    } else {
      r.expect(value, 'map', 'on');
    }
  }
  readPermissions(r, root, null);
  const jobs = r.expect(get(root, 'jobs'), 'map', 'jobs');
  if (!jobs) return;
  for (const job of jobs.entries) {
    const body = r.expect(job.value, 'map', `jobs.${keyText(job.key)}`);
    if (!body) continue;
    readPermissions(r, body, job.key);
    const uses = ent(body, 'uses');
    const jobUses = uses ? r.text(uses.value, `jobs.${keyText(job.key)}.uses`) : null;
    if (jobUses) r.trigger('workflow-uses', uses.line, { name: job.key, detail: jobUses });
    const steps = r.expect(get(body, 'steps'), 'seq', `jobs.${keyText(job.key)}.steps`);
    if (!steps) continue;
    for (const stepNode of itemsOf(steps)) {
      const step = r.expect(stepNode, 'map', `jobs.${keyText(job.key)}.steps item`);
      if (!step) continue;
      const stepUses = ent(step, 'uses');
      const action = stepUses ? r.text(stepUses.value, 'uses') : null;
      if (action) r.trigger('workflow-uses', stepUses.line, { name: job.key, detail: action });
      const run = ent(step, 'run');
      if (!stepUses && !run) {
        // a nested group of steps (or anything else) can hold commands autorun does not read
        r.gap(r.file, `jobs.${keyText(job.key)}.steps item at line ${step.line} has neither run nor uses; autorun does not guess what it means`);
        continue;
      }
      const text = run ? r.text(run.value, 'run') : null;
      if (text !== null && trimEnd(text) !== '') {
        r.trigger('workflow-run', run.line, { name: job.key, detail: str(get(step, 'name')), command: trimEnd(text) });
      }
    }
  }
}

/**
 * `.cursor/rules` front matter is not strict YAML (`globs: *.ts` is an alias to a
 * YAML reader), so `alwaysApply` is read by a scan of the lines between the
 * opening `---` and the next one.
 */
function readRuleFrontMatter(r, text) {
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  if (lines[0]?.trim() !== '---') return;
  const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (close < 0) {
    r.gap(r.file, 'front matter at line 1 is not closed; autorun does not guess what it means');
    return;
  }
  let flag = null;
  for (let i = 1; i < close; i += 1) {
    const m = /^alwaysApply[ \t]*:(.*)$/.exec(lines[i]);
    if (m) flag = { line: i + 1, value: m[1].replace(/(?:^|[ \t])#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2') };
  }
  if (!flag) return;
  if (/^(?:true|false)$/i.test(flag.value)) {
    if (flag.value.toLowerCase() === 'true') r.trigger('always-applied-rule', flag.line);
    return;
  }
  r.gap(r.file, `alwaysApply at line ${flag.line} is not a boolean; autorun does not guess what it means`);
}

// ---- the read -----------------------------------------------------------------

function dispatch(r, kind, rel, text) {
  r.file = rel;
  switch (kind) {
    case 'agent-settings': {
      const root = parseJsonFile(r, text);
      if (root) readAgentSettings(r, root, { permissions: true });
      break;
    }
    case 'agent-settings-with-servers': {
      const root = parseJsonFile(r, text);
      if (root) {
        readAgentSettings(r, root, { permissions: false });
        readMcpServers(r, root);
      }
      break;
    }
    case 'mcp': {
      const root = parseJsonFile(r, text);
      if (root) readMcpServers(r, root);
      break;
    }
    case 'tasks': {
      const root = parseJsonFile(r, text);
      if (root) readTasks(r, root);
      break;
    }
    case 'editor-settings': {
      const root = parseJsonFile(r, text);
      const entry = root ? ent(root, 'task.allowAutomaticTasks') : null;
      const value = entry ? r.text(entry.value, 'task.allowAutomaticTasks') : null;
      if (value !== null && value !== 'off') r.permission('editor-automatic-tasks', entry.line, { detail: value });
      break;
    }
    case 'devcontainer': {
      const root = parseJsonFile(r, text);
      if (root) readDevcontainer(r, root);
      break;
    }
    case 'package': {
      const root = parseJsonFile(r, text);
      if (root) readPackage(r, root);
      break;
    }
    case 'workflow': {
      const root = parseYamlFile(r, text);
      if (root) readWorkflow(r, root);
      break;
    }
    case 'lefthook': {
      const root = parseYamlFile(r, text);
      if (root) readLefthook(r, root);
      break;
    }
    case 'pre-commit': {
      const root = parseYamlFile(r, text);
      if (root) readPreCommit(r, root);
      break;
    }
    case 'rule':
      readRuleFrontMatter(r, text);
      break;
    case 'instruction':
      break;
    default: {
      // a git hook file: the kind is `hook:<name>`
      readHookFile(r, text, kind.slice('hook:'.length));
    }
  }
}

/** The files autorun reads: known paths, then every package.json the walk finds. */
function candidatesOf(r, walked) {
  const found = new Map();
  const add = (rel, kind, { ancestors = true } = {}) => {
    if (found.has(rel)) return;
    if (ancestors && !r.ancestorsOk(rel)) return;
    found.set(rel, kind);
  };
  for (const rel of PERMISSION_SETTINGS) add(rel, 'agent-settings');
  add('.gemini/settings.json', 'agent-settings-with-servers');
  add('.mcp.json', 'mcp');
  add('.vscode/tasks.json', 'tasks');
  add('.vscode/settings.json', 'editor-settings');
  add('.devcontainer/devcontainer.json', 'devcontainer');
  for (const name of r.list('.devcontainer')) {
    const dir = `.devcontainer/${name}`;
    const st = r.linkState(dir);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      if (!r.linkGapped.has(dir)) {
        r.linkGapped.add(dir);
        r.gap(dir, LINK_REASON);
      }
      continue;
    }
    if (st.isDirectory()) add(`${dir}/devcontainer.json`, 'devcontainer');
  }
  // a directory read recursively: a link is a gap, a directory is entered
  const collect = (dir, accept, kindOf) => {
    for (const name of r.list(dir)) {
      if (name === 'node_modules' || name === '.git') continue;
      const rel = `${dir}/${name}`;
      const st = r.linkState(rel);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        if (accept(name) || fs.existsSync(r.abs(rel))) r.gap(rel, LINK_REASON);
      } else if (st.isDirectory()) {
        // a nested checkout or worktree is another repository, not this one's instructions
        if (fs.existsSync(r.abs(`${rel}/.git`))) continue;
        collect(rel, accept, kindOf);
      } else if (accept(name)) {
        add(rel, kindOf(name));
      }
    }
  };
  collect('.cursor/rules', () => true, (name) => (name.endsWith('.mdc') ? 'rule' : 'instruction'));
  collect('.claude', (name) => name.endsWith('.md'), () => 'instruction');
  collect('.github/instructions', (name) => name.endsWith('.md'), () => 'instruction');
  for (const rel of ['.cursorrules', '.windsurfrules', '.github/copilot-instructions.md']) add(rel, 'instruction');
  for (const name of r.list('.github/workflows')) {
    if (/\.ya?ml$/.test(name)) add(`.github/workflows/${name}`, 'workflow');
  }
  for (const dir of ['.husky', '.githooks']) {
    const names = new Set(r.list(dir));
    for (const hook of GIT_HOOK_NAMES) if (names.has(hook)) add(`${dir}/${hook}`, `hook:${hook}`);
  }
  for (const rel of LEFTHOOK_FILES) add(rel, 'lefthook');
  add('.pre-commit-config.yaml', 'pre-commit');
  for (const rel of walked) {
    if (rel === 'package.json' || rel.endsWith('/package.json')) add(rel, 'package', { ancestors: false });
    else if (isInstructionFile(rel)) add(rel, 'instruction', { ancestors: false });
  }
  return found;
}

/**
 * Read everything autorun reads under `repoRoot`.
 *
 * @param {string} repoRoot
 * @returns {{entries: object[], unicode: object[], gaps: Array<{path: string, reason: string}>,
 *            inventory: string[], ignored: string[]}}
 */
export function readAutorun(repoRoot) {
  const r = new Reading(repoRoot);
  const walked = repositoryFiles(repoRoot);
  const candidates = candidatesOf(r, walked);

  const present = [];
  for (const [rel, kind] of candidates) {
    const st = r.linkState(rel);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      r.inventory.add(rel);
      r.gap(rel, LINK_REASON);
      continue;
    }
    if (st.isFile()) present.push({ rel, kind, size: st.size });
  }

  // A known-path file git ignores is the user's machine, not the repository:
  // it is listed, not read. (Walked package.json files are never ignored.)
  const unicode = [];
  const ignoredSet = gitIgnored(repoRoot, present.map((p) => p.rel));
  for (const { rel, kind, size } of present) {
    if (ignoredSet.has(rel)) {
      r.ignored.push(rel);
      continue;
    }
    r.inventory.add(rel);
    if (size > MAX_AUTORUN_BYTES) {
      r.gap(rel, `is ${size} bytes, over the ${MAX_AUTORUN_BYTES}-byte limit autorun reads`);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(r.abs(rel), 'utf8');
    } catch (error) {
      r.gap(rel, `could not read: ${error.message}`);
      continue;
    }
    for (const run of hiddenUnicodeIn(text)) unicode.push({ path: rel, ...run });
    dispatch(r, kind, rel, text);
  }

  const entries = r.entries.sort((a, b) => compare(a.path, b.path) || a.line - b.line
    || compare(a.object, b.object) || compare(orEmpty(a.event), orEmpty(b.event))
    || compare(orEmpty(a.name), orEmpty(b.name)) || compare(orEmpty(a.detail), orEmpty(b.detail))
    || compare(orEmpty(a.command), orEmpty(b.command)));
  const seen = new Set();
  const gaps = r.gaps.filter((g) => {
    const key = `${g.path}\0${g.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => compare(a.path, b.path) || lineOfReason(a.reason) - lineOfReason(b.reason) || compare(a.reason, b.reason));
  return {
    entries,
    unicode: unicode.sort((a, b) => compare(a.path, b.path) || a.line - b.line || a.column - b.column),
    gaps,
    inventory: [...r.inventory].sort(),
    ignored: r.ignored.sort(),
  };
}

/** One config-derived fact per entry, in the entries' order. */
export function autorunFacts(read) {
  return {
    facts: read.entries.map((e) => ({
      subject: e.path,
      predicate: e.predicate,
      object: e.object,
      provenance: 'config-derived',
      location: { path: e.path, lines: [e.line, e.line] },
    })).concat(read.unicode.map((u) => ({
      subject: u.path,
      predicate: 'contains-hidden-unicode',
      object: `unicode:${u.codePoints[0]}`,
      provenance: 'config-derived',
      location: { path: u.path, lines: [u.line, u.line] },
    }))),
    gaps: read.gaps.map((g) => ({ path: g.path, reason: g.reason })),
    inventory: [...read.inventory],
  };
}

export const autorunAdapter = Object.freeze({
  id: AUTORUN_ADAPTER_ID,
  scan: async ({ repoRoot }) => autorunFacts(readAutorun(repoRoot)),
});
