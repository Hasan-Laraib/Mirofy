// A positional reader for JSON with comments (row 6.105).
//
// Editors write `.claude/settings.json`, `devcontainer.json` and
// `.vscode/tasks.json` with `//` and `/* */` comments, trailing commas and a
// byte-order mark, none of which `JSON.parse` accepts, and it throws the line
// of every key away. Autorun cites a line for every fact, so this reader keeps
// the 1-based line each key and value is written on.
//
// It never throws: anything that is not JSON-with-comments is ONE error
// `JSON syntax error at line <n>: <what>`, and nesting is counted with an
// explicit stack so ten thousand `[` cannot overflow the call stack.

export const JSONC_MAX_DEPTH = 256;

class JsoncError extends Error {
  constructor(line, what, empty = false) {
    super(what);
    this.line = line;
    this.empty = empty;
  }
}

/** A character as it may appear in a reason: printable ASCII, else U+XXXX. */
function shown(char) {
  const code = char.codePointAt(0);
  if (code >= 0x20 && code < 0x7F) return JSON.stringify(char);
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

function read(source) {
  const s = source.charCodeAt(0) === 0xFEFF ? source.slice(1) : source;
  let i = 0;
  let line = 1;
  /** @type {Array<{node: any, pendingKey: string|null, keyLine: number}>} */
  const stack = [];
  let root;
  let done = false;
  // value | arrayValue (value or ]) | keyFirst (key or }) | key (after a comma)
  // | colon | after
  let state = 'value';

  const skipSpace = () => {
    for (;;) {
      const c = s[i];
      if (c === '\n') { line += 1; i += 1; } else if (c === ' ' || c === '\t' || c === '\r') { i += 1; } else if (c === '/') {
        const n = s[i + 1];
        if (n === '/') {
          while (i < s.length && s[i] !== '\n') i += 1;
        } else if (n === '*') {
          const opened = line;
          i += 2;
          for (;;) {
            if (i >= s.length) throw new JsoncError(opened, 'unterminated comment');
            if (s[i] === '*' && s[i + 1] === '/') { i += 2; break; }
            if (s[i] === '\n') line += 1;
            i += 1;
          }
        } else {
          throw new JsoncError(line, 'unexpected "/"');
        }
      } else {
        return;
      }
    }
  };

  const readString = () => {
    const opened = line;
    i += 1;
    let out = '';
    let from = i;
    for (;;) {
      if (i >= s.length) throw new JsoncError(opened, 'unterminated string');
      const c = s[i];
      if (c === '"') { out += s.slice(from, i); i += 1; return out; }
      if (c === '\n') throw new JsoncError(opened, 'unterminated string');
      if (c < ' ') throw new JsoncError(line, `control character ${shown(c)} in a string`);
      if (c === '\\') {
        out += s.slice(from, i);
        const e = s[i + 1];
        if (e === 'u') {
          const hex = s.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new JsoncError(line, 'invalid \\u escape');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else if (e !== undefined && Object.hasOwn(ESCAPES, e)) {
          out += ESCAPES[e];
          i += 2;
        } else {
          throw new JsoncError(opened, 'invalid escape in a string');
        }
        from = i;
      } else {
        i += 1;
      }
    }
  };

  const emit = (node) => {
    const top = stack[stack.length - 1];
    if (!top) {
      root = node;
      done = true;
    } else if (top.node.kind === 'array') {
      top.node.items.push(node);
    } else {
      top.node.entries.push({ key: top.pendingKey, line: top.keyLine, value: node });
    }
    state = 'after';
  };

  const open = (kind) => {
    if (stack.length >= JSONC_MAX_DEPTH) {
      throw new JsoncError(line, `nesting deeper than ${JSONC_MAX_DEPTH} levels at line ${line}`);
    }
    const node = kind === 'array' ? { kind, line, items: [] } : { kind, line, entries: [] };
    stack.push({ node, pendingKey: null, keyLine: line });
    i += 1;
    state = kind === 'array' ? 'arrayValue' : 'keyFirst';
  };

  const close = () => {
    const { node } = stack.pop();
    i += 1;
    emit(node);
  };

  const value = (c) => {
    if (c === '{') return open('object');
    if (c === '[') return open('array');
    if (c === '"') {
      const at = line;
      return emit({ kind: 'string', line: at, value: readString() });
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(s);
      if (!m) throw new JsoncError(line, 'invalid number');
      i += m[0].length;
      return emit({ kind: 'number', line, value: Number(m[0]) });
    }
    for (const word of ['true', 'false', 'null']) {
      if (s.startsWith(word, i)) {
        i += word.length;
        return emit({ kind: word === 'null' ? 'null' : 'boolean', line, value: word === 'null' ? null : word === 'true' });
      }
    }
    throw new JsoncError(line, `unexpected character ${shown(String.fromCodePoint(s.codePointAt(i)))}`);
  };

  while (!done || i < s.length) {
    skipSpace();
    if (i >= s.length) {
      if (done) break;
      // Nothing but whitespace and comments: no value at all, which a settings
      // file an editor created and never filled in is.
      throw new JsoncError(line, 'unexpected end of input', root === undefined && stack.length === 0);
    }
    const c = s[i];
    if (done) throw new JsoncError(line, 'unexpected content after the JSON value');
    const top = stack[stack.length - 1];
    switch (state) {
      case 'value':
        value(c);
        break;
      case 'arrayValue':
        if (c === ']') close(); else value(c);
        break;
      case 'keyFirst':
      case 'key':
        if (c === '}') { close(); break; }
        if (c !== '"') throw new JsoncError(line, `expected a string key, found ${shown(String.fromCodePoint(s.codePointAt(i)))}`);
        top.keyLine = line;
        top.pendingKey = readString();
        state = 'colon';
        break;
      case 'colon':
        if (c !== ':') throw new JsoncError(line, 'expected ":" after a key');
        i += 1;
        state = 'value';
        break;
      default: // after a value
        if (c === ',') {
          i += 1;
          state = top.node.kind === 'array' ? 'arrayValue' : 'key';
        } else if (c === '}' && top.node.kind === 'object') {
          close();
        } else if (c === ']' && top.node.kind === 'array') {
          close();
        } else {
          throw new JsoncError(line, `expected "," or "${top.node.kind === 'array' ? ']' : '}'}"`);
        }
    }
  }
  return root;
}

/**
 * Read JSON that may hold comments, trailing commas and a leading byte-order
 * mark. Returns `{root, error}`: `root` is null exactly when `error` is set.
 * `error.empty` is true when the text holds no value at all (empty, blank, or
 * comments only). Never throws.
 */
export function parseJsoncLines(text) {
  try {
    return { root: read(typeof text === 'string' ? text : String(text ?? '')), error: null };
  } catch (error) {
    const line = error instanceof JsoncError ? error.line : 1;
    const what = error instanceof JsoncError ? error.message : 'could not be read';
    const reason = `JSON syntax error at line ${line}: ${what}`;
    return { root: null, error: error instanceof JsoncError && error.empty ? { line, reason, empty: true } : { line, reason } };
  }
}

/** An object's entry with this key (the last, as `JSON.parse` keeps), or undefined. */
export function jsonGet(node, key) {
  if (!node || node.kind !== 'object') return undefined;
  for (let k = node.entries.length - 1; k >= 0; k -= 1) {
    if (node.entries[k].key === key) return node.entries[k].value;
  }
  return undefined;
}
