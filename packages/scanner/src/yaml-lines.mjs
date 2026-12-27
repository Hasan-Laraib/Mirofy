// A positional reader for the subset of YAML that workflows, hook managers and
// lint configs are written in (row 6.105).
//
// Autorun cites a line for every fact it reports, and a YAML library hands
// back values with the lines thrown away. This reader keeps the 1-based line
// of every node, and (like the compose adapter's parser) it reads a SUBSET on
// purpose, because the repository has no runtime dependencies:
//
//   block mappings and sequences; plain, single- and double-quoted scalars
//   (a quoted or plain one may continue over lines and is folded as YAML folds
//   it); literal and folded block scalars with chomping and indentation
//   indicators; flow sequences and mappings that open and close on one line;
//   comments; one leading `---`.
//
// Anchors, aliases, merge keys, tags, a second document, a flow collection
// over several lines, complex keys, tab indentation and nesting past
// YAML_MAX_DEPTH are each a gap naming their line, and the rest of the file is
// still read. A repeated key is a gap naming both lines. Nothing is guessed,
// and nothing here throws.
import { visible } from './hidden-unicode.mjs';

export const YAML_MAX_DEPTH = 256;

const SUFFIX = 'autorun reads a YAML subset and does not guess';

class FlowError extends Error {
  constructor(what, eof = false) {
    super(what);
    this.eof = eof;
  }
}

const isWs = (c) => c === ' ' || c === '\t';
const isMarker = (t) => /^(?:---|\.\.\.)(?:\s|$)/.test(t);
const isSeqItem = (t) => t === '-' || t.startsWith('- ') || t.startsWith('-\t');
const CONSTRUCT = { '&': 'anchor', '*': 'alias', '!': 'tag' };

const DOUBLE_ESCAPES = {
  0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1B',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\u0085', _: '\u00A0', L: '\u2028', P: '\u2029',
};

/** The index of a comment's `#` in a plain run of text, or -1. */
function commentAt(text) {
  const m = /(?:^|[ \t])#/.exec(text);
  return m ? m.index + m[0].length - 1 : -1;
}

/**
 * Read a quoted scalar that starts at `start[0]`. `nextRaw(k)` gives the k-th
 * line after this one (or undefined), for a scalar that continues. Returns
 * `{value, endOffset, rest}` or null when it never closes.
 */
function scanQuoted(start, nextRaw) {
  const quote = start[0];
  let out = '';
  let keep = 0;
  let offset = 0;
  let s = start;
  let i = 1;
  for (;;) {
    if (i >= s.length) {
      out = out.slice(0, keep);
      let blanks = 0;
      let k = offset + 1;
      let next = nextRaw(k);
      while (next !== undefined && /^[ \t]*$/.test(next)) { blanks += 1; k += 1; next = nextRaw(k); }
      if (next === undefined) return null;
      out += blanks ? '\n'.repeat(blanks) : ' ';
      keep = out.length;
      offset = k;
      s = next.replace(/^[ \t]+/, '');
      i = 0;
      continue;
    }
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") {
        if (s[i + 1] === "'") { out += "'"; i += 2; keep = out.length; continue; }
        return { value: out, endOffset: offset, rest: s.slice(i + 1) };
      }
      out += ch;
      i += 1;
      if (!isWs(ch)) keep = out.length;
      continue;
    }
    if (ch === '"') return { value: out, endOffset: offset, rest: s.slice(i + 1) };
    if (ch !== '\\') {
      out += ch;
      i += 1;
      if (!isWs(ch)) keep = out.length;
      continue;
    }
    const e = s[i + 1];
    if (e === undefined) {
      const next = nextRaw(offset + 1);
      if (next === undefined) return null;
      offset += 1;
      s = next.replace(/^[ \t]+/, '');
      i = 0;
      keep = out.length;
      continue;
    }
    const width = { x: 2, u: 4, U: 8 }[e];
    if (width) {
      const hex = s.slice(i + 2, i + 2 + width);
      const code = /^[0-9a-fA-F]+$/.test(hex) && hex.length === width ? parseInt(hex, 16) : NaN;
      if (Number.isNaN(code) || code > 0x10FFFF) { out += `\\${e}`; i += 2; } else { out += String.fromCodePoint(code); i += 2 + width; }
    } else if (Object.hasOwn(DOUBLE_ESCAPES, e)) {
      out += DOUBLE_ESCAPES[e];
      i += 2;
    } else {
      out += `\\${e}`;
      i += 2;
    }
    keep = out.length;
  }
}

/** The fold YAML applies to a `>` scalar's lines. */
function foldLines(lines) {
  let out = '';
  let blanks = 0;
  let started = false;
  let prevMore = false;
  for (const s of lines) {
    if (s === '') { blanks += 1; continue; }
    const more = isWs(s[0]);
    if (!started) out = '\n'.repeat(blanks) + s;
    else if (more || prevMore) out += '\n'.repeat(blanks + 1) + s;
    else out += blanks ? '\n'.repeat(blanks) + s : ` ${s}`;
    started = true;
    blanks = 0;
    prevMore = more;
  }
  return out;
}

function run(text, gaps) {
  const src = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  if (src[src.length - 1] === '') src.pop();
  const L = src.map((raw, k) => {
    let indent = 0;
    while (indent < raw.length && raw[indent] === ' ') indent += 1;
    let j = indent;
    while (j < raw.length && isWs(raw[j])) j += 1;
    const body = raw.slice(j);
    const tab = raw.slice(indent, j).includes('\t');
    return { n: k + 1, indent, text: tab ? body : raw.slice(indent), tab, blank: body === '' || body[0] === '#' };
  });
  let end = L.length;
  let pos = 0;
  let sawContent = false;
  let sawMarker = false;

  const gap = (line, what) => { gaps.push({ line, reason: `${what} at line ${line}; ${SUFFIX}` }); };
  const rawBlank = (k) => /^[ \t]*$/.test(src[k]);

  /** Index of the next line that carries content, or -1. Never consumes content. */
  // The first tab-indented line the latest peek skipped: where a value would sit.
  let skippedTab = null;

  function peek() {
    skippedTab = null;
    while (pos < end) {
      const l = L[pos];
      if (l.blank) { pos += 1; continue; }
      if (l.indent === 0 && !l.tab && isMarker(l.text)) {
        if (l.text.startsWith('...')) {
          // A document-end marker: anything after it is another document.
          const next = L.findIndex((later, k) => k > pos && k < end && !later.blank);
          if (next >= 0) gap(L[next].n, 'second document');
          end = pos;
          return -1;
        }
        if (!sawContent && !sawMarker) { sawMarker = true; pos += 1; continue; }
        gap(l.n, 'second document');
        end = pos;
        return -1;
      }
      if (l.tab) {
        gap(l.n, 'tab');
        skippedTab ??= l;
        pos += 1;
        continue;
      }
      sawContent = true;
      return pos;
    }
    return -1;
  }

  /** Skip the lines deeper than `ind` (children of a value that is not read). */
  function skipDeeper(ind) {
    const floor = Math.max(ind, 0);
    while (pos < end && (L[pos].blank || L[pos].indent > floor)) pos += 1;
  }

  function splitKey(t) {
    const c = t[0];
    if (c === '"' || c === "'") {
      const q = scanQuoted(t, () => undefined);
      if (!q) return null;
      const after = q.rest.replace(/^[ \t]+/, '');
      if (after[0] === ':' && (after.length === 1 || isWs(after[1]))) return { key: q.value, rest: after.slice(1) };
      return null;
    }
    if (c === '[' || c === '{') return null;
    for (let i = 0; i < t.length; i += 1) {
      if (t[i] === ':' && (i + 1 === t.length || isWs(t[i + 1]))) {
        return i === 0 ? null : { key: t.slice(0, i).trimEnd(), rest: t.slice(i + 1) };
      }
      if (t[i] === '#' && i > 0 && isWs(t[i - 1])) return null;
    }
    return null;
  }

  // ------------------------------------------------------------------ flow
  function parseFlow(s, lineNo, start, depth) {
    let i = start;
    const skip = () => { while (i < s.length && isWs(s[i])) i += 1; };
    const item = (d, inMap) => {
      skip();
      const c = s[i];
      if (c === undefined) throw new FlowError('flow collection', true);
      if (c === '[' || c === '{') return collection(d + 1);
      if (c === '"' || c === "'") {
        const q = scanQuoted(s.slice(i), () => undefined);
        if (!q) throw new FlowError('unterminated quote in a flow collection', true);
        i = s.length - q.rest.length;
        return { kind: 'scalar', line: lineNo, endLine: lineNo, value: q.value, style: c === '"' ? 'double' : 'single' };
      }
      if (CONSTRUCT[c]) throw new FlowError(CONSTRUCT[c]);
      let j = i;
      while (j < s.length) {
        const ch = s[j];
        if (ch === ',' || ch === ']' || ch === '}' || ch === '[' || ch === '{') break;
        if (ch === ':' && (inMap ? (j + 1 >= s.length || isWs(s[j + 1]) || ',]}'.includes(s[j + 1])) : (j + 1 >= s.length || isWs(s[j + 1])))) break;
        if (ch === '#' && j > i && isWs(s[j - 1])) break;
        j += 1;
      }
      const value = s.slice(i, j).trim();
      i = j;
      return { kind: 'scalar', line: lineNo, endLine: lineNo, value, style: 'plain' };
    };
    const collection = (d) => {
      if (d > YAML_MAX_DEPTH) throw new FlowError(`nesting deeper than ${YAML_MAX_DEPTH} levels`);
      const open = s[i];
      const closer = open === '[' ? ']' : '}';
      i += 1;
      const node = open === '[' ? { kind: 'seq', line: lineNo, items: [] } : { kind: 'map', line: lineNo, entries: [] };
      for (;;) {
        skip();
        if (i >= s.length) throw new FlowError('flow collection', true);
        if (s[i] === closer) { i += 1; return node; }
        if (s[i] === ',' ) throw new FlowError('flow collection that is not valid');
        if (open === '[') {
          node.items.push(item(d, false));
          skip();
          if (s[i] === ':') throw new FlowError('flow pair in a sequence');
        } else {
          const keyNode = item(d, true);
          if (keyNode.kind !== 'scalar') throw new FlowError('flow key that is not a scalar');
          skip();
          let value = { kind: 'empty', line: lineNo };
          if (s[i] === ':') {
            i += 1;
            skip();
            if (i < s.length && s[i] !== ',' && s[i] !== closer) value = item(d, true);
          }
          node.entries.push({ key: keyNode.value, line: lineNo, value });
        }
        skip();
        if (i >= s.length) throw new FlowError('flow collection', true);
        if (s[i] === ',') i += 1;
        else if (s[i] !== closer) throw new FlowError('flow collection that is not valid');
      }
    };
    const node = collection(depth);
    return { node, end: i };
  }

  function flowSpansLines(first) {
    let level = 0;
    let quote = null;
    for (let k = pos; k < end; k += 1) {
      const s = k === pos ? first : src[k];
      for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        if (quote) {
          if (c === '\\' && quote === '"') i += 1;
          else if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '#' && (i === 0 || isWs(s[i - 1]))) break;
        else if (c === '[' || c === '{') level += 1;
        else if (c === ']' || c === '}') { level -= 1; if (level <= 0) return k; }
      }
      quote = null;
    }
    return -1;
  }

  // ---------------------------------------------------------------- scalars
  function parseBlockScalar(m, l, parentIndent) {
    const folded = m[1] === '>';
    const explicit = Number(m[2] ?? m[5] ?? 0);
    const chomp = m[3] ?? m[4] ?? '';
    const base = Math.max(parentIndent, 0);
    const startPos = pos + 1;
    let contentIndent = 0;
    if (explicit) {
      contentIndent = base + explicit;
    } else {
      for (let k = startPos; k < end; k += 1) {
        if (rawBlank(k)) continue;
        contentIndent = L[k].indent > parentIndent ? L[k].indent : 0;
        break;
      }
    }
    let lastContent = -1;
    let stop = startPos;
    if (contentIndent > 0) {
      for (; stop < end; stop += 1) {
        if (rawBlank(stop)) continue;
        if (L[stop].indent < contentIndent) break;
        lastContent = stop;
      }
    }
    const lines = [];
    for (let k = startPos; k <= lastContent; k += 1) {
      lines.push(rawBlank(k) && src[k].length <= contentIndent ? '' : src[k].slice(contentIndent));
    }
    const trailing = lastContent === -1 ? 0 : stop - (lastContent + 1);
    let value = folded ? foldLines(lines) : lines.join('\n');
    const hasContent = lines.length > 0;
    if (chomp === '-') { /* strip */ } else if (chomp === '+') value += hasContent ? '\n'.repeat(trailing + 1) : '';
    else if (hasContent) value += '\n';
    pos = lastContent === -1 ? startPos : stop;
    return {
      kind: 'scalar', line: l.n, endLine: lastContent === -1 ? l.n : lastContent + 1, value, style: folded ? 'folded' : 'literal',
    };
  }

  function parseInline(t, parentIndent) {
    const l = L[pos];
    const c = t[0];
    if (CONSTRUCT[c]) {
      gap(l.n, CONSTRUCT[c]);
      pos += 1;
      skipDeeper(parentIndent);
      return { kind: 'unsupported', line: l.n };
    }
    const bs = /^([|>])(?:([1-9])([+-])?|([+-])([1-9])?)?[ \t]*(?:#.*)?$/.exec(t);
    if (bs) return parseBlockScalar(bs, l, parentIndent);
    if (c === '"' || c === "'") {
      const q = scanQuoted(t, (k) => src[pos + k]);
      if (!q) {
        gap(l.n, 'unterminated quoted scalar');
        pos += 1;
        return { kind: 'unsupported', line: l.n };
      }
      pos += q.endOffset + 1;
      if (!/^[ \t]*(?:#.*)?$/.test(q.rest)) {
        gap(l.n + q.endOffset, 'unexpected text after a quoted scalar');
        return { kind: 'unsupported', line: l.n };
      }
      return { kind: 'scalar', line: l.n, endLine: l.n + q.endOffset, value: q.value, style: c === '"' ? 'double' : 'single' };
    }
    if (c === '[' || c === '{') {
      try {
        const r = parseFlow(t, l.n, 0, depthNow);
        pos += 1;
        if (!/^[ \t]*(?:#.*)?$/.test(t.slice(r.end))) {
          gap(l.n, 'text after a flow collection');
          return { kind: 'unsupported', line: l.n };
        }
        return r.node;
      } catch (error) {
        if (!(error instanceof FlowError)) throw error;
        if (error.eof) {
          const last = flowSpansLines(t);
          gap(l.n, last === -1 ? 'flow collection that never closes' : 'flow collection over several lines');
          // An unclosed collection swallows the rest of the document, as it does
          // in YAML: one gap, and no rescan from every later line (linear time).
          pos = last === -1 ? end : last + 1;
        } else {
          gap(l.n, error.message);
          pos += 1;
        }
        return { kind: 'unsupported', line: l.n };
      }
    }
    // A plain scalar, which may continue on deeper lines.
    let cut = commentAt(t);
    let value = (cut === -1 ? t : t.slice(0, cut)).trimEnd();
    let endLine = l.n;
    pos += 1;
    let blanks = 0;
    let k = pos;
    while (cut === -1 && k < end) {
      if (rawBlank(k)) { blanks += 1; k += 1; continue; }
      const r = L[k];
      if (r.blank || r.tab || r.indent <= parentIndent || (r.indent === 0 && isMarker(r.text))) break;
      cut = commentAt(r.text);
      value += (blanks ? '\n'.repeat(blanks) : ' ') + (cut === -1 ? r.text : r.text.slice(0, cut)).trim();
      endLine = r.n;
      pos = k + 1;
      blanks = 0;
      k += 1;
    }
    return { kind: 'scalar', line: l.n, endLine, value, style: 'plain' };
  }

  // The depth of the block being read, for flow collections opened inside it.
  let depthNow = 1;

  // ----------------------------------------------------------------- blocks
  function parseBlock(parentIndent, depth) {
    const l = L[pos];
    if (depth > YAML_MAX_DEPTH) {
      gap(l.n, `nesting deeper than ${YAML_MAX_DEPTH} levels`);
      const floor = l.indent;
      pos += 1;
      while (pos < end && (L[pos].blank || L[pos].indent >= floor)) pos += 1;
      return { kind: 'unsupported', line: l.n };
    }
    depthNow = depth;
    if (isSeqItem(l.text)) return parseSeq(l.indent, depth);
    if (splitKey(l.text) || /^\?(?:[ \t]|$)/.test(l.text)) return parseMap(l.indent, depth);
    return parseInline(l.text.trimEnd(), parentIndent);
  }

  function parseValue(rest, l, ind, depth) {
    const t = rest.trim();
    if (t === '' || t[0] === '#') {
      pos += 1;
      const p = peek();
      const tab = skippedTab;
      if (p >= 0) {
        const next = L[p];
        if (next.indent > ind) return parseBlock(ind, depth + 1);
        if (next.indent === ind && isSeqItem(next.text)) return parseSeq(ind, depth + 1);
      }
      return tab ? { kind: 'unsupported', line: tab.n } : { kind: 'empty', line: l.n };
    }
    depthNow = depth + 1;
    return parseInline(t, ind);
  }

  function parseMap(ind, depth) {
    const node = { kind: 'map', line: L[pos].n, entries: [] };
    const seen = new Map();
    for (;;) {
      const p = peek();
      if (p < 0) break;
      const l = L[p];
      if (l.indent < ind) break;
      if (l.indent > ind) {
        gap(l.n, 'unexpected indentation');
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (isSeqItem(l.text)) {
        gap(l.n, 'sequence item where a key was expected');
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (/^\?(?:[ \t]|$)/.test(l.text)) {
        gap(l.n, 'complex key');
        node.entries.push({ key: '?', line: l.n, value: { kind: 'unsupported', line: l.n } });
        pos += 1;
        skipDeeper(ind);
        const q = peek();
        if (q >= 0 && L[q].indent === ind && /^:(?:[ \t]|$)/.test(L[q].text)) { pos += 1; skipDeeper(ind); }
        continue;
      }
      const k = splitKey(l.text);
      if (!k) {
        gap(l.n, 'line that is not a mapping entry');
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (CONSTRUCT[k.key[0]] && !/^["']/.test(l.text)) {
        gap(l.n, CONSTRUCT[k.key[0]]);
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (k.key === '<<' && !/^["']/.test(l.text)) {
        gap(l.n, 'merge key');
        node.entries.push({ key: '<<', line: l.n, value: { kind: 'unsupported', line: l.n } });
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (seen.has(k.key)) {
        gaps.push({ line: l.n, reason: `repeated key ${visible(JSON.stringify(k.key))} at line ${l.n}, first at line ${seen.get(k.key)}; ${SUFFIX}` });
      } else {
        seen.set(k.key, l.n);
      }
      const value = parseValue(k.rest, l, ind, depth);
      node.entries.push({ key: k.key, line: l.n, value });
    }
    return node;
  }

  function parseSeq(ind, depth) {
    const node = { kind: 'seq', line: L[pos].n, items: [] };
    for (;;) {
      const p = peek();
      if (p < 0) break;
      const l = L[p];
      if (l.indent < ind) break;
      if (l.indent > ind) {
        gap(l.n, 'unexpected indentation');
        pos += 1;
        skipDeeper(ind);
        continue;
      }
      if (!isSeqItem(l.text)) break;
      const after = l.text.slice(1);
      const trimmed = after.replace(/^[ \t]+/, '');
      const itemCol = l.indent + 1 + (after.length - trimmed.length);
      if (trimmed.trimEnd() === '' || trimmed[0] === '#') {
        pos += 1;
        const q = peek();
        node.items.push(q >= 0 && L[q].indent > ind ? parseBlock(ind, depth + 1) : { kind: 'empty', line: l.n });
        continue;
      }
      L[pos] = { ...l, indent: itemCol, text: trimmed, blank: false, tab: false };
      node.items.push(parseBlock(ind, depth + 1));
    }
    return node;
  }

  let root = null;
  if (peek() >= 0) {
    root = parseBlock(-1, 1);
    for (let p = peek(); p >= 0; p = peek()) {
      gap(L[p].n, 'unexpected indentation');
      const floor = L[p].indent;
      pos += 1;
      skipDeeper(floor);
    }
  }
  return root;
}

/**
 * Read the YAML subset. Returns `{root, gaps}`: `root` is null for an empty
 * document, each gap is `{line, reason}` with `at line <n>` in the reason.
 * Never throws.
 */
export function parseYamlLines(text) {
  const gaps = [];
  let root = null;
  try {
    root = run(typeof text === 'string' ? text : String(text ?? ''), gaps);
  } catch {
    root = null;
    gaps.push({ line: 1, reason: `the document could not be read at line 1; ${SUFFIX}` });
  }
  gaps.sort((a, b) => a.line - b.line);
  return { root, gaps };
}

/** A map's entry with this key (the last, when it is repeated), or undefined. */
export function yamlGet(node, key) {
  if (!node || node.kind !== 'map') return undefined;
  for (let k = node.entries.length - 1; k >= 0; k -= 1) {
    if (node.entries[k].key === key) return node.entries[k].value;
  }
  return undefined;
}

/** A scalar's text, or null for anything else. */
export function yamlScalar(node) {
  return node && node.kind === 'scalar' ? node.value : null;
}
