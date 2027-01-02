// The guard's side facing each coding agent: how its pre-edit and pre-shell
// hook events are shaped, how it is told no, and where its project hook
// configuration lives. The agent is always named (`--agent <x>`); a payload is
// never sniffed to guess which agent sent it.
//
// Field names follow each agent's hook reference, read 2027-01-01. Where a
// reference leaves a field out, every spelling seen is accepted, so a renamed
// field reads as the same edit rather than as nothing.
//
// Nothing here reads a file or runs a command.

/** The agents the guard reads, by the id `--agent` takes. */
export const AGENTS = Object.freeze(['claude', 'codex', 'cursor', 'gemini', 'copilot', 'antigravity']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' ? value : null);

function knownAgent(agent) {
  if (!AGENTS.includes(agent)) throw new TypeError(`unknown agent ${JSON.stringify(agent)}; the agents are ${AGENTS.join(', ')}`);
  return agent;
}

// --- Reading an event ---------------------------------------------------------

// What each tool does, by its name in lower case, across the agents.
const WRITE_TOOLS = new Set(['write', 'write_file', 'create', 'write_to_file']);
const EDIT_TOOLS = new Set(['edit', 'multiedit', 'replace', 'edit_file', 'str_replace_editor', 'notebookedit', 'replace_file_content', 'str_replace']);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'run_shell_command', 'run_command', 'shell', 'exec']);
const PATCH_TOOLS = new Set(['apply_patch']);
const DELETE_TOOLS = new Set(['delete', 'delete_file']);

const first = (input, keys) => {
  for (const key of keys) {
    const value = text(input[key]);
    if (value !== null) return value;
  }
  return null;
};
const PATH_KEYS = ['file_path', 'path', 'Path', 'notebook_path', 'TargetFile', 'filePath'];
const CONTENT_KEYS = ['content', 'Content', 'file_text', 'CodeContent', 'contents'];
const NEW_KEYS = ['new_string', 'new_str', 'Replacement', 'new_source', 'ReplacementContent', 'newString'];
const OLD_KEYS = ['old_string', 'old_str', 'Target', 'TargetContent', 'oldString'];
const COMMAND_KEYS = ['command', 'CommandLine', 'cmd'];

/**
 * The lines of `after` that `before` does not have, word for word bar
 * indentation, each other line left blank so the line numbers still count
 * within `after`. A line that moved is not new.
 */
export function newLines(before, after) {
  const had = new Map();
  for (const row of String(before ?? '').split(/\r?\n/)) {
    const key = row.trim();
    if (key) had.set(key, (had.get(key) ?? 0) + 1);
  }
  return String(after ?? '').split(/\r?\n/).map((row) => {
    const key = row.trim();
    const left = had.get(key) ?? 0;
    if (!key || left === 0) return row;
    had.set(key, left - 1);
    return '';
  }).join('\n');
}

/** A shell command given as an argument list: the script of `bash -lc <script>`, else the words joined. */
function commandText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value) || !value.every((part) => typeof part === 'string')) return null;
  if (value.length === 3 && /(?:^|[\\/])(?:ba|z|da)?sh(?:\.exe)?$|(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(value[0])
    && /^(?:-\w*c|-Command)$/i.test(value[1])) return value[2];
  return value.join(' ');
}

/**
 * The files a patch in the `*** Begin Patch` format touches, each as an event:
 * an added file is a write of its `+` lines, an updated one an edit of the `+`
 * lines its `-` lines do not have, a deleted one a delete. A move is an edit
 * at the new path, `from` the old one.
 */
export function patchEvents(patch, cwd) {
  const out = [];
  let current = null;
  const close = () => {
    if (!current) return;
    const { kind, path, plus, minus, moveTo } = current;
    if (kind === 'Add') out.push({ action: 'write', path, added: plus.join('\n'), command: null, cwd });
    else if (kind === 'Delete') out.push({ action: 'delete', path, added: '', command: null, cwd });
    else {
      out.push({ action: 'edit', path: moveTo ?? path, added: newLines(minus.join('\n'), plus.join('\n')), command: null, cwd,
        ...(moveTo ? { from: path } : {}) });
    }
    current = null;
  };
  for (const line of String(patch).split(/\r?\n/)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      close();
      current = { kind: header[1], path: header[2].trim(), plus: [], minus: [], moveTo: null };
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && current) { current.moveTo = move[1].trim(); continue; }
    if (/^\*\*\* End Patch/.test(line)) { close(); continue; }
    if (!current || line.startsWith('***')) continue;
    if (line.startsWith('+')) current.plus.push(line.slice(1));
    else if (line.startsWith('-')) current.minus.push(line.slice(1));
  }
  close();
  return out;
}

const PATCH_START = /^\s*\*\*\* Begin Patch\b/m;

/** The envelope of one agent's event: the tool's name, its input, the directory, and the format it answers in. */
function envelope(agent, payload) {
  if (agent === 'antigravity') {
    const call = isObject(payload.toolCall) ? payload.toolCall : {};
    const cwd = text(payload.cwd) ?? (Array.isArray(payload.workspacePaths) ? text(payload.workspacePaths[0]) : null);
    return { tool: text(call.name), input: isObject(call.args) ? call.args : {}, cwd };
  }
  if (agent === 'copilot' && payload.tool_name === undefined && payload.toolName !== undefined) {
    let input = payload.toolArgs;
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { input = {}; }
    }
    return { tool: text(payload.toolName), input: isObject(input) ? input : {}, cwd: text(payload.cwd), camelCase: true };
  }
  if (agent === 'cursor' && payload.hook_event_name === 'beforeShellExecution') {
    return { tool: 'shell', input: { command: payload.command }, cwd: text(payload.cwd)
      ?? (Array.isArray(payload.workspace_roots) ? text(payload.workspace_roots[0]) : null) };
  }
  const cwd = text(payload.cwd) ?? (Array.isArray(payload.workspace_roots) ? text(payload.workspace_roots[0]) : null);
  return { tool: text(payload.tool_name), input: isObject(payload.tool_input) ? payload.tool_input : {}, cwd, camelCase: agent === 'copilot' ? false : undefined };
}

const joinDir = (cwd, dir) => {
  if (!dir) return cwd;
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(dir) || !cwd) return dir;
  return `${cwd.replace(/[\\/]+$/, '')}${/\\/.test(cwd) && !cwd.includes('/') ? '\\' : '/'}${dir}`;
};

/**
 * Every file or command one hook event touches, in order. An event the guard
 * does not read is one event with action `other` and the tool's name.
 *
 * @param {string} agent one of AGENTS
 * @param {string|object} json the event: its JSON text, or parsed. Text that is not JSON throws.
 * @returns {Array<{action: string, path: string|null, added: string, command: string|null,
 *   cwd: string|null, from?: string, tool?: string|null, camelCase?: boolean}>} `action` is write, edit, delete, shell or other
 */
export function readEvents(agent, json) {
  knownAgent(agent);
  let payload = json;
  if (typeof json === 'string') {
    if (!json.trim()) throw new SyntaxError('the hook event is empty');
    payload = JSON.parse(json.replace(/^\uFEFF/, ''));
  }
  const other = (tool = null, cwd = null) => [{ action: 'other', path: null, added: '', command: null, cwd, tool }];
  if (!isObject(payload)) return other();
  const { tool, input, cwd, camelCase } = envelope(agent, payload);
  const shaped = (events) => events.map((event) => (camelCase === undefined ? event : { ...event, camelCase }));
  if (tool === null) return shaped(other(null, cwd));
  const name = tool.toLowerCase();
  const path = first(input, PATH_KEYS);
  const command = commandText(COMMAND_KEYS.map((key) => input[key]).find((value) => value !== undefined));

  if (PATCH_TOOLS.has(name) || (SHELL_TOOLS.has(name) && command !== null && PATCH_START.test(command))) {
    const patch = command ?? first(input, ['input', 'patch']);
    return shaped(patch === null ? other(tool, cwd) : patchEvents(patch, cwd));
  }
  if (SHELL_TOOLS.has(name)) {
    if (command === null) return shaped(other(tool, cwd));
    return shaped([{ action: 'shell', path: null, added: '', command, cwd: joinDir(cwd, first(input, ['dir_path', 'cwd', 'Cwd'])) }]);
  }
  if (DELETE_TOOLS.has(name)) {
    return shaped(path === null ? other(tool, cwd) : [{ action: 'delete', path, added: '', command: null, cwd }]);
  }
  if (path === null) return shaped(other(tool, cwd));
  if (Array.isArray(input.edits)) {
    const added = input.edits.filter(isObject).map((edit) => newLines(first(edit, OLD_KEYS), first(edit, NEW_KEYS))).join('\n');
    return shaped([{ action: 'edit', path, added, command: null, cwd }]);
  }
  const replacement = first(input, NEW_KEYS);
  if (EDIT_TOOLS.has(name) || (WRITE_TOOLS.has(name) && replacement !== null)) {
    const added = replacement ?? first(input, CONTENT_KEYS);
    if (added === null) return shaped(other(tool, cwd));
    const old = first(input, OLD_KEYS);
    // The text replaced, so the caller can count the edit's lines from the file's.
    return shaped([{ action: 'edit', path, added: newLines(old, added), command: null, cwd, ...(typeof old === 'string' && old ? { old } : {}) }]);
  }
  if (WRITE_TOOLS.has(name)) {
    const content = first(input, CONTENT_KEYS);
    return shaped(content === null ? other(tool, cwd) : [{ action: 'write', path, added: content, command: null, cwd }]);
  }
  return shaped(other(tool, cwd));
}

/** The first file or command an event touches; see readEvents. */
export function readEvent(agent, json) {
  return readEvents(agent, json)[0];
}

// --- Saying no --------------------------------------------------------------

/**
 * What the guard writes to deny, in the agent's own format. Every agent reads
 * a JSON answer with exit 0; one agent reads only that.
 *
 * @param {string} agent
 * @param {string} reasonText
 * @param {{camelCase?: boolean}} [options] the event came in the camelCase form (one agent has two)
 * @returns {{stdout: string, exitCode: number}}
 */
export function denyOutput(agent, reasonText, { camelCase = false } = {}) {
  knownAgent(agent);
  const reason = String(reasonText);
  let answer;
  if (agent === 'cursor') answer = { permission: 'deny', user_message: reason, agent_message: reason };
  else if (agent === 'gemini' || agent === 'antigravity') answer = { decision: 'deny', reason };
  else if (agent === 'copilot' && camelCase) answer = { permissionDecision: 'deny', permissionDecisionReason: reason };
  else answer = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  return { stdout: JSON.stringify(answer), exitCode: 0 };
}

// --- Installing -------------------------------------------------------------

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a hook command is the guard's own for this agent: it runs Mirofy's `guard --agent <x>`. */
export function isGuardCommand(agent, command) {
  return typeof command === 'string'
    && new RegExp(`mirofy[\\w.-]*(?:@[\\w.-]+)?["']?\\s+guard\\s+--agent\\s+${escapeRegExp(agent)}(?![\\w-])`, 'i').test(command);
}

const COMMAND_FIELDS = ['command', 'commandWindows', 'bash', 'powershell'];
const ours = (agent, entry) => isObject(entry) && COMMAND_FIELDS.some((field) => isGuardCommand(agent, entry[field]));

// Each agent's file and the entries it gets. `grouped`: each event holds
// groups of {matcher, hooks: [...]}; otherwise each event holds the entries
// themselves. `keyed`: the whole entry is one top-level key.
const SPECS = Object.freeze({
  claude: { file: '.claude/settings.json', grouped: true, events: {
    PreToolUse: (command) => ({ matcher: 'Write|Edit|NotebookEdit|Bash|PowerShell', hooks: [{ type: 'command', command, timeout: 30 }] }),
  } },
  codex: { file: '.codex/hooks.json', grouped: true, events: {
    PreToolUse: (command) => ({ matcher: '^(Bash|apply_patch)$', hooks: [{ type: 'command', command, commandWindows: command, timeout: 30 }] }),
  } },
  cursor: { file: '.cursor/hooks.json', version: 1, grouped: false, events: {
    preToolUse: (command) => ({ command, matcher: 'Write|Delete', timeout: 30 }),
    beforeShellExecution: (command) => ({ command, timeout: 30 }),
  } },
  gemini: { file: '.gemini/settings.json', grouped: true, events: {
    BeforeTool: (command) => ({ matcher: 'write_file|replace|run_shell_command',
      hooks: [{ name: 'mirofy-guard', type: 'command', command, timeout: 30000 }] }),
  } },
  copilot: { file: '.github/hooks/mirofy-guard.json', version: 1, grouped: false, events: {
    preToolUse: (command) => ({ type: 'command', matcher: 'create|edit|bash|powershell', bash: command, powershell: command, timeoutSec: 30 }),
  } },
  antigravity: { file: '.agents/hooks.json', keyed: 'mirofy-guard', value: (command) => ({
    enabled: true, PreToolUse: [{ matcher: 'write_file|edit_file|run_command', hooks: [{ type: 'command', command, timeout: 30 }] }],
  }) },
});

/** A config file's text as an object, with how it was written, so it is written back the same way. */
function parseConfig(existing, file) {
  if (existing == null) return { object: {}, indent: 2, bom: false, newline: '\n', trailing: true };
  const source = String(existing);
  const bom = source.startsWith('\uFEFF');
  const body = bom ? source.slice(1) : source;
  let object;
  try {
    object = body.trim() ? JSON.parse(body) : {};
  } catch (error) {
    throw new SyntaxError(`${file} is not plain JSON (${error.message}); add the entry by hand`);
  }
  if (!isObject(object)) throw new TypeError(`${file} must hold a JSON object`);
  const indented = /^([ \t]+)"/m.exec(body);
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  return { object, indent: indented ? indented[1] : 2, bom, newline, trailing: /\n\s*$/.test(body) || !body.trim() };
}

function printConfig({ object, indent, bom, newline, trailing }) {
  const json = JSON.stringify(object, null, indent).split('\n').join(newline);
  return `${bom ? '\uFEFF' : ''}${json}${trailing ? newline : ''}`;
}

/** The list at `holder[key]`, made when absent; anything else there is refused. */
function listAt(holder, key, where) {
  if (holder[key] === undefined) holder[key] = [];
  if (!Array.isArray(holder[key])) throw new TypeError(`${where}.${key} is not a list; add the entry by hand`);
  return holder[key];
}

/** Takes the agent's entries out of a parsed config; a container is deleted only when this emptied it. */
function removeFrom(agent, spec, object) {
  if (spec.keyed) {
    const commands = [];
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (isObject(value)) {
        for (const [key, inner] of Object.entries(value)) {
          if (COMMAND_FIELDS.includes(key) && typeof inner === 'string') commands.push(inner);
          else walk(inner);
        }
      }
    };
    walk(object[spec.keyed]);
    if (commands.length && commands.every((line) => isGuardCommand(agent, line))) delete object[spec.keyed];
    return;
  }
  const hooks = object.hooks;
  if (!isObject(hooks)) return;
  let emptiedHooks = false;
  for (const event of Object.keys(spec.events)) {
    const list = hooks[event];
    if (!Array.isArray(list)) continue;
    let changed = false;
    const kept = [];
    for (const item of list) {
      if (spec.grouped && isObject(item) && Array.isArray(item.hooks)) {
        const inner = item.hooks.filter((hook) => !ours(agent, hook));
        if (inner.length === item.hooks.length) { kept.push(item); continue; }
        changed = true;
        if (inner.length) kept.push({ ...item, hooks: inner });
      } else if (!spec.grouped && ours(agent, item)) {
        changed = true;
      } else kept.push(item);
    }
    if (!changed) continue;
    if (kept.length) hooks[event] = kept;
    else { delete hooks[event]; emptiedHooks = true; }
  }
  if (emptiedHooks && !Object.keys(hooks).length) delete object.hooks;
}

/** Each agent's project hook file, the one `installSpec` writes, by agent. */
export const GUARD_HOOK_FILES = Object.freeze(Object.fromEntries(Object.entries(SPECS).map(([agent, spec]) => [agent, spec.file])));

/**
 * Whether a hook file's text holds the guard's entry for the agent: parsed as
 * `installSpec` reads it, or, for a file that is not plain JSON, by the text of
 * a command that runs Mirofy's `guard --agent <agent>` anywhere in it.
 */
export function holdsGuardEntry(agent, text) {
  knownAgent(agent);
  if (typeof text !== 'string') return false;
  try {
    const config = parseConfig(text, SPECS[agent].file);
    const before = JSON.stringify(config.object);
    removeFrom(agent, SPECS[agent], config.object);
    if (JSON.stringify(config.object) !== before) return true;
  } catch { /* not plain JSON: read as text below */ }
  return isGuardCommand(agent, text.replace(/\\(["'])/g, '$1'));
}

/**
 * Where an agent's project hook configuration is, and how the guard's entry
 * goes in and comes out. `merge` keeps every other hook, and run twice gives
 * the same text; `remove` takes out only entries whose command runs Mirofy's
 * `guard --agent <agent>`. Both keep the file's indentation and line endings,
 * and refuse a file that is not a plain JSON object rather than lose it.
 *
 * @param {string} agent one of AGENTS
 * @param {{command: string}} options how the hook runs Mirofy, e.g. `npx -y mirofy-cli`; ` guard --agent <agent>` is added
 * @returns {{file: string, command: string, merge: (existingText: string|null) => string, remove: (existingText: string) => string}}
 */
export function installSpec(agent, { command }) {
  knownAgent(agent);
  const spec = SPECS[agent];
  const runs = `${String(command).trim()} guard --agent ${agent}`;
  if (!isGuardCommand(agent, runs)) throw new TypeError(`the command must run Mirofy (its text names mirofy), not ${JSON.stringify(command)}`);
  return {
    file: spec.file,
    command: runs,
    merge(existingText) {
      const config = parseConfig(existingText, spec.file);
      const { object } = config;
      removeFrom(agent, spec, object);
      if (spec.keyed) {
        if (object[spec.keyed] !== undefined) throw new TypeError(`${spec.file} already has a "${spec.keyed}" entry that is not Mirofy's; add the entry by hand`);
        object[spec.keyed] = spec.value(runs);
      } else {
        if (spec.version !== undefined && object.version === undefined) {
          // The version goes first, as the agent's own examples write it.
          const rest = { ...object };
          for (const key of Object.keys(object)) delete object[key];
          Object.assign(object, { version: spec.version }, rest);
        }
        if (object.hooks === undefined) object.hooks = {};
        if (!isObject(object.hooks)) throw new TypeError(`${spec.file}: hooks is not an object; add the entry by hand`);
        for (const [event, make] of Object.entries(spec.events)) listAt(object.hooks, event, `${spec.file}: hooks`).push(make(runs));
      }
      return printConfig(config);
    },
    remove(existingText) {
      const config = parseConfig(existingText, spec.file);
      removeFrom(agent, spec, config.object);
      return printConfig(config);
    },
  };
}
