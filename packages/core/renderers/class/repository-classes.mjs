// A repository's class hierarchy, as a class document, read from source.
//
// WHAT IT READS. Type declarations and their supertype clauses, lexically, in
// four language families: TypeScript/JavaScript (`class A extends B
// implements C`, `interface I extends J`), Java (`class`, `interface`, `enum`,
// `record`), Kotlin (`class A : B(), C`) and C# (`class A : B, IC`). Comments
// and string literals are blanked first by the scanner's own per-language
// strippers, which the CLI hands in, so a declaration inside a comment or a
// string is never read as one.
//
// WHAT IT CLAIMS. Each class is a declaration found at a file and line; each
// relation is a supertype named in that declaration's header. Both are
// `statically-derived`, and when the run is pinned to a revision both cite
// the line they were read from.
//
// WHAT IT REFUSES TO GUESS, each recorded as a Gap in the document:
//   - a supertype that names more than one declaration in the repository;
//   - in Kotlin and C#, whether an unresolved supertype is a class or an
//     interface (the syntax does not say: `: Base` is either);
//   - a supertype written as an expression (`extends mixin(Base)`);
//   - members: method and field lists are not read (a lexer that tells a
//     field from a local or a call from a declaration is a parser), so every
//     class is drawn with empty compartments and the gap says so;
//   - files in languages this does not read, counted per language;
//   - classes beyond the node cap.
// A supertype that resolves to nothing in the repository, where the syntax
// does say what it is (TS/JS and Java keywords, a Kotlin constructor call),
// becomes an EXTERNAL class: drawn dashed, with no members, and never
// presented as declared here.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The schema's caps. */
const MAX_GAPS = 200;
export const DEFAULT_MAX_CLASSES = 200;

const FAMILY_OF_EXTENSION = Object.freeze({
  '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.js': 'ts', '.jsx': 'ts', '.mjs': 'ts', '.cjs': 'ts',
  '.java': 'java',
  '.kt': 'kotlin', '.kts': 'kotlin',
  '.cs': 'csharp',
});

// Languages with classes this does not read, named so the gap can say which.
const UNREAD_LANGUAGES = Object.freeze({
  '.py': 'Python', '.rb': 'Ruby', '.php': 'PHP', '.swift': 'Swift', '.scala': 'Scala',
  '.cpp': 'C++', '.cc': 'C++', '.cxx': 'C++', '.hpp': 'C++', '.hh': 'C++', '.dart': 'Dart', '.go': 'Go', '.rs': 'Rust',
});

const FAMILY_NAME = Object.freeze({ ts: 'TypeScript/JavaScript', java: 'Java', kotlin: 'Kotlin', csharp: 'C#' });

/** The language family a path is read as, or null. */
export function familyOf(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return FAMILY_OF_EXTENSION[name.slice(dot).toLowerCase()] ?? null;
}

const NOT_A_NAME = new Set(['extends', 'implements', 'where', 'new', 'class', 'interface', 'enum', 'object', 'struct', 'record']);

// Declaration heads per family. Each is anchored so a member access
// (`Foo.class`), an annotation (`@interface` aside) or a longer word cannot
// match: the keyword must stand alone.
const DECLARATION = {
  ts: /(?<![\w$.])(?:(abstract)\s+)?(class|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
  java: /(?<![\w$.@])((?:(?:public|protected|private|abstract|static|final|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/g,
  kotlin: /(?<![\w$.@])((?:(?:public|private|protected|internal|abstract|final|open|sealed|data|value|inner|annotation|enum|expect|actual|external|fun|companion)\s+)*)(class|interface|object)\s+([A-Za-z_]\w*)/g,
  csharp: /(?<![\w$.@])((?:(?:public|private|protected|internal|abstract|sealed|static|partial|readonly|ref|unsafe|new|file)\s+)*)(class|interface|struct|enum|record(?:\s+(?:class|struct))?)\s+@?([A-Za-z_]\w*)/g,
};

const OPEN = { '<': '>', '(': ')', '[': ']', '{': '}' };
const CLOSE = new Set(['>', ')', ']', '}']);

/** Index just past the bracket group opening at `i`, or -1 if it never closes. */
function skipGroup(code, i, limit) {
  const stack = [];
  for (let k = i; k < Math.min(code.length, limit); k += 1) {
    const ch = code[k];
    if (OPEN[ch]) stack.push(OPEN[ch]);
    else if (CLOSE.has(ch)) {
      // `=>` inside a generic is an arrow, not a closing bracket.
      if (ch === '>' && code[k - 1] === '=') continue;
      if (stack[stack.length - 1] !== ch) return -1;
      stack.pop();
      if (!stack.length) return k + 1;
    }
  }
  return -1;
}

function skipSpace(code, i) {
  while (i < code.length && /\s/.test(code[i])) i += 1;
  return i;
}

/**
 * The header text from `i` up to the first of `stops` at bracket depth zero.
 * Returns null when no stop comes within reach: a header that never ends is
 * not one this can read.
 */
function headerUntil(code, i, stops, { kotlin = false } = {}) {
  const limit = Math.min(code.length, i + 4000);
  let depth = 0;
  for (let k = i; k < limit; k += 1) {
    const ch = code[k];
    if (depth === 0 && stops.includes(ch)) return { text: code.slice(i, k), end: k };
    if (ch === '<' || ch === '(' || ch === '[' || (ch === '{' && depth > 0)) depth += 1;
    else if ((ch === '>' && code[k - 1] !== '=') || ch === ')' || ch === ']' || (ch === '}' && depth > 0)) depth = Math.max(0, depth - 1);
    // A Kotlin supertype list may end at a line break: the statement ends
    // there unless the line, or the next one, continues the list.
    if (kotlin && depth === 0 && ch === '\n') {
      const before = code.slice(i, k).trimEnd();
      const after = code.slice(k).trimStart();
      if (!before.endsWith(',') && !before.endsWith(':') && !after.startsWith(',') && !after.startsWith('{')) {
        return { text: code.slice(i, k), end: k };
      }
    }
  }
  return kotlin ? { text: code.slice(i, limit), end: limit } : null;
}

/** Split on commas at bracket depth zero. */
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < text.length; k += 1) {
    const ch = text[k];
    if (ch === '<' || ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if ((ch === '>' && text[k - 1] !== '=') || ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push({ text: text.slice(start, k), offset: start });
      start = k + 1;
    }
  }
  parts.push({ text: text.slice(start), offset: start });
  return parts.filter((part) => part.text.trim());
}

/**
 * A supertype reference as written, reduced to the name it resolves by:
 * generics, a constructor call and a namespace prefix removed. Null when it
 * is not a type name at all (a call expression, a mixin).
 */
export function typeName(written) {
  let text = written.trim().replace(/^global::/, '').replace(/\s+by\s+[\s\S]*$/, '');
  const call = text.endsWith(')');
  if (call) {
    const open = text.indexOf('(');
    text = text.slice(0, open).trim();
  }
  const generic = text.indexOf('<');
  if (generic !== -1) text = text.slice(0, generic).trim();
  text = text.replace(/\?$/, '');
  if (!/^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*$/.test(text)) return null;
  const qualified = text.replace(/\s+/g, '');
  return { qualified, simple: qualified.slice(qualified.lastIndexOf('.') + 1), call };
}

/** Find `word` at bracket depth zero in a header; -1 if absent. */
function wordAt(text, word) {
  let depth = 0;
  const re = new RegExp(`^${word}\\b`);
  for (let k = 0; k < text.length; k += 1) {
    const ch = text[k];
    if (ch === '<' || ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if ((ch === '>' && text[k - 1] !== '=') || ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (depth === 0 && (k === 0 || !/[\w$]/.test(text[k - 1])) && re.test(text.slice(k))) return k;
  }
  return -1;
}

function lineIndex(code) {
  const starts = [0];
  for (let k = 0; k < code.length; k += 1) if (code[k] === '\n') starts.push(k + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/**
 * Every type declaration in one file's code (comments and strings already
 * blanked), with its supertype references.
 *
 * @returns {Array<{name: string, kind: string, stereotype?: string, line: number, partial: boolean,
 *   supers: Array<{written: string, keyword: 'extends'|'implements'|'unknown', line: number}>}>}
 */
export function declarationsIn(code, family) {
  const lineOf = lineIndex(code);
  const found = [];
  const re = new RegExp(DECLARATION[family].source, 'g');
  for (const match of code.matchAll(re)) {
    const [whole, modifiers = '', keyword, name] = match;
    if (NOT_A_NAME.has(name)) continue;
    const mods = modifiers.split(/\s+/).filter(Boolean);
    if (family === 'kotlin' && mods.includes('companion')) continue;
    let i = match.index + whole.length;
    // Type parameters.
    let k = skipSpace(code, i);
    if (code[k] === '<') {
      const end = skipGroup(code, k, k + 2000);
      if (end === -1) continue;
      i = end;
    }
    const decl = { name, line: lineOf(match.index), partial: mods.includes('partial'), supers: [], kind: 'class', stereotype: undefined };
    if (keyword === 'interface' || keyword === '@interface') decl.kind = 'interface';
    else if (keyword === 'enum' || mods.includes('enum')) decl.kind = 'enum';
    else if (modifiers.includes('abstract') || (family === 'ts' && match[1] === 'abstract')) decl.kind = 'abstract';
    if (family === 'kotlin' && mods.includes('fun') && keyword !== 'interface') continue;
    if (keyword === 'object') decl.stereotype = 'object';
    if (keyword.startsWith('record')) decl.stereotype = 'record';
    if (keyword === 'struct' || keyword === 'record struct') decl.stereotype = keyword === 'struct' ? 'struct' : 'record';
    if (keyword === '@interface') decl.stereotype = 'annotation';

    if (family === 'ts' || family === 'java') {
      // Java records carry their components in parentheses before the header.
      k = skipSpace(code, i);
      if (family === 'java' && keyword === 'record' && code[k] === '(') {
        const end = skipGroup(code, k, k + 4000);
        if (end === -1) continue;
        i = end;
      }
      const header = headerUntil(code, i, ['{', ';']);
      if (!header || code[header.end] !== '{') continue;
      let text = header.text;
      const permits = wordAt(text, 'permits');
      if (permits !== -1) text = text.slice(0, permits);
      const ext = wordAt(text, 'extends');
      const imp = wordAt(text, 'implements');
      const clause = (start, stop, keywordName) => {
        if (start === -1) return;
        const from = start + keywordName.length;
        const to = stop > start ? stop : text.length;
        for (const part of splitTop(text.slice(from, to))) {
          decl.supers.push({
            written: part.text.trim(),
            keyword: keywordName === 'extends' ? 'extends' : 'implements',
            line: lineOf(i + from + part.offset + (part.text.length - part.text.trimStart().length)),
          });
        }
      };
      clause(ext, imp, 'extends');
      clause(imp, ext, 'implements');
    } else if (family === 'kotlin') {
      k = skipSpace(code, i);
      // Optional visibility/annotations and `constructor` before a primary
      // constructor: `class A private constructor(x: Int) : B(x)`.
      const ctor = /^(?:(?:@\w+\s*)*(?:public|private|protected|internal)?\s*constructor\s*)?\(/.exec(code.slice(k, k + 200));
      if (ctor) {
        const open = k + ctor[0].length - 1;
        const end = skipGroup(code, open, open + 8000);
        if (end === -1) continue;
        i = end;
      }
      k = skipSpace(code, i);
      if (code[k] === ':') {
        const header = headerUntil(code, k + 1, ['{', ';', '='], { kotlin: true });
        let text = header.text;
        const where = wordAt(text, 'where');
        if (where !== -1) text = text.slice(0, where);
        for (const part of splitTop(text)) {
          const written = part.text.trim();
          decl.supers.push({
            written,
            // Interfaces extend interfaces; a constructor call is a class;
            // anything else is decided by what it resolves to, or not at all.
            keyword: decl.kind === 'interface' ? 'extends' : typeName(written)?.call ? 'extends' : 'unknown',
            line: lineOf(k + 1 + part.offset + (part.text.length - part.text.trimStart().length)),
          });
        }
      }
    } else {
      k = skipSpace(code, i);
      if (code[k] === '(') {
        const end = skipGroup(code, k, k + 8000);
        if (end === -1) continue;
        i = end;
        k = skipSpace(code, i);
      }
      // An enum's `: int` is its underlying type, not a supertype.
      if (code[k] === ':' && decl.kind !== 'enum') {
        const header = headerUntil(code, k + 1, ['{', ';']);
        if (!header) continue;
        let text = header.text;
        const where = wordAt(text, 'where');
        if (where !== -1) text = text.slice(0, where);
        for (const part of splitTop(text)) {
          decl.supers.push({
            written: part.text.trim(),
            // Only a class takes constructor arguments (`record R(x) : Base(x)`).
            keyword: decl.kind === 'interface' || typeName(part.text)?.call ? 'extends' : 'unknown',
            line: lineOf(k + 1 + part.offset + (part.text.length - part.text.trimStart().length)),
          });
        }
      }
    }
    found.push(decl);
  }
  return found;
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * @param {string[]} files repo-relative POSIX paths, filtered as the scanner filters them
 * @param {{
 *   name: string,
 *   read: (file: string) => string|null,
 *   strippers: Record<'ts'|'java'|'kotlin'|'csharp', (source: string) => string>,
 *   repository?: {url: string, revision: string},
 *   maxClasses?: number,
 * }} options
 * @returns {{document: any, omitted: number, declared: number, read: number}}
 */
export function repositoryClasses(files, { name, read, strippers, repository, maxClasses = DEFAULT_MAX_CLASSES }) {
  /** @type {Array<{kind: string, path: string, detail: string}>} */
  const gaps = [];
  const unread = new Map();
  const declarations = [];
  let readCount = 0;
  for (const file of files) {
    const family = familyOf(file);
    if (!family) {
      const dot = file.lastIndexOf('.');
      const language = dot > file.lastIndexOf('/') ? UNREAD_LANGUAGES[file.slice(dot).toLowerCase()] : undefined;
      if (language) unread.set(language, (unread.get(language) ?? 0) + 1);
      continue;
    }
    // Type declaration files describe someone else's code.
    if (file.endsWith('.d.ts')) continue;
    const source = read(file);
    if (source === null) {
      gaps.push({ kind: 'unreadable', path: file, detail: 'could not be read as text' });
      continue;
    }
    readCount += 1;
    const code = strippers[family](source);
    for (const decl of declarationsIn(code, family)) declarations.push({ ...decl, family, file });
  }

  // C# partial classes are one class declared in several places: merge them
  // into the first declaration, keeping every header's supertypes.
  const merged = [];
  const partialOf = new Map();
  for (const decl of declarations) {
    if (decl.family === 'csharp' && decl.partial) {
      const key = `${decl.name}`;
      const first = partialOf.get(key);
      if (first) {
        first.supers.push(...decl.supers.map((s) => ({ ...s, file: decl.file })));
        continue;
      }
      partialOf.set(key, decl);
    }
    merged.push(decl);
  }

  const bySimple = new Map();
  for (const decl of merged) {
    if (!bySimple.has(decl.name)) bySimple.set(decl.name, []);
    bySimple.get(decl.name).push(decl);
  }
  merged.forEach((decl, index) => { decl.id = `c${index}`; });

  const externals = new Map();
  const relations = [];
  /** @type {Map<string, string[]>} */
  const parentsOf = new Map();
  // Whether `to` already has `from` among its ancestors (or is it).
  const reachesUp = (start, goal) => {
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const id = stack.pop();
      if (id === goal) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(parentsOf.get(id) ?? []));
    }
    return false;
  };
  const cite = (file, line, label) => (repository ? { sources: [{ path: file, line, label }] } : {});
  for (const decl of merged) {
    for (const ref of decl.supers) {
      const file = ref.file ?? decl.file;
      const where = `${file}:${ref.line}`;
      // In TS/JS and Java a supertype with parentheses is an expression
      // (`extends mixin(Base)`); only Kotlin and C# write constructor calls there.
      const parsed = (decl.family === 'ts' || decl.family === 'java') && ref.written.includes('(') ? null : typeName(ref.written);
      if (!parsed) {
        gaps.push({ kind: 'unresolved-parent', path: where, detail: `${decl.name}: supertype "${ref.written.slice(0, 60)}" is an expression, not a type name` });
        continue;
      }
      // Same family first: a Java class does not extend a TypeScript one.
      const candidates = (bySimple.get(parsed.simple) ?? []).filter((c) => c.family === decl.family && c !== decl);
      if (candidates.length > 1) {
        gaps.push({ kind: 'unresolved-parent', path: where, detail: `${decl.name}: supertype ${parsed.simple} names ${candidates.length} declarations in the repository; not chosen` });
        continue;
      }
      let target;
      let kind = ref.keyword;
      if (candidates.length === 1) {
        target = candidates[0].id;
        if (kind === 'unknown') kind = candidates[0].kind === 'interface' ? 'implements' : 'extends';
      } else {
        if (kind === 'unknown') {
          gaps.push({ kind: 'unresolved-parent', path: where, detail: `${decl.name}: supertype ${parsed.qualified} is not in the repository, and ${FAMILY_NAME[decl.family]} syntax does not say if it is a class or an interface` });
          continue;
        }
        const key = `${decl.family}\u0000${parsed.qualified}`;
        if (!externals.has(key)) {
          externals.set(key, {
            id: `x${externals.size}`,
            label: parsed.qualified,
            kind: kind === 'implements' || decl.kind === 'interface' ? 'interface' : 'class',
            external: true,
            file,
            line: ref.line,
          });
        }
        target = externals.get(key).id;
      }
      // A supertype that is already a descendant would close an inheritance
      // cycle (code that does not compile, or two same-named types read as
      // one): recorded, never drawn, so the renderer is not handed a model it
      // must refuse.
      if (reachesUp(target, decl.id)) {
        gaps.push({ kind: 'inheritance-cycle', path: where, detail: `${decl.name}: supertype ${parsed.simple} would close an inheritance cycle; not drawn` });
        continue;
      }
      parentsOf.set(decl.id, [...(parentsOf.get(decl.id) ?? []), target]);
      relations.push({ from: decl.id, to: target, kind, file, line: ref.line });
    }
  }

  const unknownLanguages = [...unread].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [language, count] of unknownLanguages) {
    gaps.push({ kind: 'unsupported-language', path: '.', detail: `${plural(count, `${language} file`, `${language} files`)} not read: classes are read from TS/JS, Java, Kotlin and C#` });
  }

  // The cap. Classes in the hierarchy first, the most connected first, so a
  // cut drops leaves and loners rather than the supertypes that hold the
  // picture together; declaration order breaks ties.
  const all = [
    ...merged.map((decl, index) => ({ id: decl.id, order: index })),
    ...[...externals.values()].map((ext, index) => ({ id: ext.id, order: merged.length + index })),
  ];
  const degree = new Map(all.map((entry) => [entry.id, 0]));
  for (const r of relations) {
    degree.set(r.from, degree.get(r.from) + 1);
    degree.set(r.to, degree.get(r.to) + 1);
  }
  const ranked = [...all].sort((a, b) => degree.get(b.id) - degree.get(a.id) || a.order - b.order);
  const kept = new Set(ranked.slice(0, maxClasses).map((entry) => entry.id));
  const omitted = all.length - kept.size;
  const keptRelations = relations.filter((r) => kept.has(r.from) && kept.has(r.to));
  if (omitted) {
    gaps.unshift({
      kind: 'node-cap',
      path: '.',
      detail: `${plural(omitted, 'class', 'classes')} and ${plural(relations.length - keptRelations.length, 'relation', 'relations')} not drawn: a class diagram holds at most ${maxClasses} classes`,
    });
  }
  gaps.unshift({
    kind: 'members-not-read',
    path: '.',
    detail: 'fields and methods are not read from source, so every compartment is empty; only declarations and supertypes are',
  });
  if (gaps.length > MAX_GAPS) {
    const rest = gaps.length - (MAX_GAPS - 1);
    gaps.splice(MAX_GAPS - 1, gaps.length, { kind: 'truncated', path: '.', detail: `${rest} more gaps of the kinds above, not listed` });
  }

  const classes = [
    ...merged.filter((decl) => kept.has(decl.id)).map((decl) => ({
      id: decl.id,
      label: decl.name.slice(0, 120),
      kind: decl.kind,
      ...(decl.stereotype ? { stereotype: decl.stereotype } : {}),
      provenance: 'statically-derived',
      ...cite(decl.file, decl.line, 'declaration'),
    })),
    ...[...externals.values()].filter((ext) => kept.has(ext.id)).map((ext) => ({
      id: ext.id,
      label: ext.label.slice(0, 120),
      kind: ext.kind,
      external: true,
      provenance: 'statically-derived',
      ...cite(ext.file, ext.line, 'named here'),
    })),
  ];
  const where = repository ? `at ${repository.revision.slice(0, 7)}` : 'in the working tree (not cited: pass --revision to cite lines)';
  const document = {
    schema_version: 1,
    diagram_type: 'class',
    meta: {
      title: `${name} class hierarchy`,
      subtitle: `Type declarations and their supertypes ${where}${omitted ? `; ${plural(omitted, 'class', 'classes')} not drawn (at most ${maxClasses})` : ''}.`,
      ...(repository ? { repository } : {}),
    },
    classes,
    relations: keptRelations.map((r, index) => ({
      id: `r${index}`,
      from: r.from,
      to: r.to,
      kind: r.kind,
      provenance: 'statically-derived',
      ...cite(r.file, r.line, r.kind),
    })),
    gaps,
  };
  return { document, omitted, declared: merged.length, read: readCount };
}

/**
 * File contents at a pinned revision, read in one `git cat-file --batch`
 * call: the classes cited at a commit must be the commit's, not whatever the
 * working tree holds now.
 *
 * @param {string} root
 * @param {string} revision a full commit id
 * @param {string[]} files
 * @returns {(file: string) => string|null}
 */
export function readerAtRevision(root, revision, files) {
  const wanted = files.filter((file) => familyOf(file) && !file.endsWith('.d.ts'));
  const contents = new Map();
  if (wanted.length) {
    const batch = spawnSync('git', ['cat-file', '--batch'], {
      cwd: root, input: wanted.map((file) => `${revision}:${file}`).join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024,
    });
    if (batch.status !== 0) throw new Error(`git cat-file --batch failed: ${String(batch.stderr).trim()}`);
    const out = batch.stdout;
    let at = 0;
    for (const file of wanted) {
      const eol = out.indexOf(10, at);
      if (eol === -1) break;
      const header = out.subarray(at, eol).toString('utf8');
      at = eol + 1;
      const parts = header.split(' ');
      if (parts[1] !== 'blob') continue;
      const size = Number(parts[2]);
      const body = out.subarray(at, at + size);
      at += size + 1;
      contents.set(file, body.includes(0) ? null : body.toString('utf8'));
    }
  }
  return (file) => (contents.has(file) ? contents.get(file) : null);
}

/** File contents from the working tree. */
export function readerOfWorkingTree(root) {
  return (file) => {
    try {
      const body = fs.readFileSync(path.join(root, file));
      return body.includes(0) ? null : body.toString('utf8');
    } catch {
      return null;
    }
  };
}
