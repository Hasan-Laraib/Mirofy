// C# adapter. Same contract as the others, same rule: NEVER guess.
//
// WHY IT EXISTS: pointed at a .NET repository, Mirofy drew nothing and named
// every `.cs` file as unread. That is the honest answer and not a useful one.
//
// WHAT IT RESOLVES, AND HOW IT DECIDES. A `using` names a NAMESPACE, and a
// namespace is not a file, a directory or even one project: any file may
// declare any namespace, and most namespaces are declared by many files.
//
//   namespace Acme.Billing { ... }   a file declares what it contributes to
//   namespace Acme.Billing;          (the file-scoped form says the same)
//   using Acme.Billing;              brings every one of those files in scope
//
// So the index is built from what files DECLARE -- never from directory
// layout, which in .NET is a convention the compiler does not read -- and a
// using resolves to every file that declares the namespace it names, one fact
// per declaring file. That is many edges where Java would draw one, and it is
// what the using actually says: the compiler cannot tell which of those files
// the code needs until it binds the names, and neither can this.
//
// A namespace declared in this repository always wins. Otherwise one whose
// first segment is `System` or `Microsoft` ships with the runtime or the SDK
// and is named `package:dotnet:` -- counted, not drawn -- and anything else is
// a package somebody fetched. The repository's own declarations are evidence;
// the prefix is only a convention, so it is consulted second.
//
// Project references are read from `.csproj` as well. They are configuration,
// not code, so those facts are `config-derived`, and a reference to a project
// file that is not there is a Gap.
import fs from 'node:fs';
import path from 'node:path';
import { repositoryFiles } from '../files.mjs';

export const CSHARP_EXTENSIONS = Object.freeze(['.cs', '.csproj']);

// Shipped with the runtime or the SDK, so a using of one says nothing about
// what this system depends on -- the same reason node builtins, the Go
// standard library and the JDK are named rather than drawn.
const DOTNET_ROOTS = new Set(['System', 'Microsoft']);

/**
 * Blank out comments and literals so neither can produce a fact.
 *
 * C# has four string forms and they disagree about the backslash, which is the
 * whole reason this is a state machine and not a regular expression:
 *
 *   regular   `"a\"b"`       a backslash escapes the next character
 *   verbatim  `@"C:\dir\"`   a backslash is an ordinary character, "" is a quote
 *   raw       `""" x """`    no escapes at all, ends at the same run of quotes
 *   char      `'x'`          escapes as in a regular string
 *
 * Treating `@"C:\dir\"` as a regular string reads `\"` as an escaped quote and
 * swallows the code after it -- including any namespace declared below.
 *
 * Interpolation holes (`$"{x}"`) are blanked with the string around them. A
 * hole holding a string literal of its own can briefly confuse the states, and
 * the cost is bounded: usings sit above any such code, and a stray token in a
 * method body is not a declaration.
 *
 * Newlines survive exactly, because every fact cites a line.
 *
 * @param {string} source
 */
export function stripNonCode(source) {
  const out = [];
  let state = 'code'; // code | line-comment | block-comment | string | verbatim | raw | char
  let rawQuotes = 0;
  const blank = (ch) => (ch === '\n' || ch === '\r' ? ch : ' ');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line-comment'; out.push('  '); i += 1; continue; }
      if (ch === '/' && next === '*') { state = 'block-comment'; out.push('  '); i += 1; continue; }
      if (ch === '"') {
        let run = 1;
        while (source[i + run] === '"') run += 1;
        if (run >= 3) { state = 'raw'; rawQuotes = run; out.push(' '.repeat(run)); i += run - 1; continue; }
        // A verbatim string is marked by an `@` just before the quote, possibly
        // with the `$` of an interpolated one between them in either order.
        const before = source.slice(Math.max(0, i - 2), i);
        state = before.endsWith('@') || before === '@$' ? 'verbatim' : 'string';
        out.push(' ');
        continue;
      }
      if (ch === "'") { state = 'char'; out.push(' '); continue; }
      out.push(ch);
      continue;
    }
    if (state === 'line-comment') {
      if (ch === '\n') { state = 'code'; out.push(ch); continue; }
      out.push(ch === '\r' ? ch : ' ');
      continue;
    }
    if (state === 'block-comment') {
      if (ch === '*' && next === '/') { state = 'code'; out.push('  '); i += 1; continue; }
      out.push(blank(ch));
      continue;
    }
    if (state === 'raw') {
      let run = 0;
      while (source[i + run] === '"') run += 1;
      if (run >= rawQuotes) { state = 'code'; out.push(' '.repeat(run)); i += run - 1; continue; }
      out.push(blank(ch));
      continue;
    }
    if (state === 'verbatim') {
      if (ch === '"' && next === '"') { out.push('  '); i += 1; continue; }
      if (ch === '"') { state = 'code'; out.push(' '); continue; }
      out.push(blank(ch));
      continue;
    }
    // Regular string or char: a backslash still escapes the next character,
    // or a literal ending in an escaped quote would swallow the code after it.
    if (ch === '\\') { out.push(' ', blank(next ?? '')); i += 1; continue; }
    if ((state === 'string' && ch === '"') || (state === 'char' && ch === "'")) {
      state = 'code'; out.push(' '); continue;
    }
    out.push(blank(ch));
  }
  return out.join('');
}

const NAMESPACE_AT = /namespace\s+(@?[\w.]+)\s*([{;])/y;
// `record class` and `record struct` name the type after the second keyword.
const TYPE_AT = /(?:class|struct|interface|enum|record)\s+(?:(?:class|struct)\s+)?@?(\w+)/y;
const WORD = /[\w@.]/;

/**
 * Every namespace a file declares, and the types declared directly in each.
 *
 * Brace depth is tracked so that a block namespace nested in another declares
 * the joined name -- `namespace A { namespace B { } }` is A.B, and indexing it
 * as B would put every using of A.B in the wrong place.
 *
 * @param {string} code  source with comments and literals already blanked
 * @returns {Map<string, Set<string>>} namespace -> type names declared in it
 */
function declarations(code) {
  const found = new Map();
  const stack = []; // {name, depth} for each open block namespace
  let fileScoped = '';
  let depth = 0;
  const current = () => (stack.length ? stack[stack.length - 1].name : fileScoped);
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      if (stack.length && stack[stack.length - 1].depth === depth) stack.pop();
      depth -= 1;
      continue;
    }
    if (i > 0 && WORD.test(code[i - 1])) continue; // only at the start of a word
    NAMESPACE_AT.lastIndex = i;
    const ns = NAMESPACE_AT.exec(code);
    if (ns) {
      const own = ns[1].replace(/@/g, '');
      const name = current() ? `${current()}.${own}` : own;
      if (!found.has(name)) found.set(name, new Set());
      if (ns[2] === ';') {
        fileScoped = name;
      } else {
        depth += 1;
        stack.push({ name, depth });
      }
      i = NAMESPACE_AT.lastIndex - 1;
      continue;
    }
    TYPE_AT.lastIndex = i;
    const type = TYPE_AT.exec(code);
    if (type) {
      // A type outside any namespace is in the global one, which no using can
      // name, so it is not indexed.
      const where = current();
      if (where) {
        if (!found.has(where)) found.set(where, new Set());
        found.get(where).add(type[1]);
      }
      i = TYPE_AT.lastIndex - 1;
    }
  }
  return found;
}

/** Read and blank one file, or say why it could not be read. */
function readCode(repoRoot, rel) {
  try {
    return { code: stripNonCode(fs.readFileSync(path.join(repoRoot, rel), 'utf8')) };
  } catch (error) {
    return { error: `could not be read: ${error.message}` };
  }
}

/**
 * Namespace -> the files that declare it, from `namespace X.Y { }` and the
 * file-scoped `namespace X.Y;`. Each list is sorted, so facts come out in a
 * stable order.
 *
 * @param {string} repoRoot
 * @param {string[]} files
 * @returns {Map<string, string[]>}
 */
export function namespaceIndex(repoRoot, files) {
  const index = new Map();
  for (const rel of files) {
    if (path.extname(rel) !== '.cs') continue;
    const { code } = readCode(repoRoot, rel);
    if (code === undefined) continue;
    for (const name of declarations(code).keys()) {
      if (!index.has(name)) index.set(name, []);
      index.get(name).push(rel);
    }
  }
  for (const list of index.values()) list.sort();
  return index;
}

/** The package name for a namespace nobody here declares. */
function externalName(name) {
  return DOTNET_ROOTS.has(name.split('.')[0]) ? `package:dotnet:${name}` : `package:${name}`;
}

/** `global::A.B<int>` -> `A.B`, `@namespace.X` -> `namespace.X`. */
function plainName(target) {
  return target.replace(/^global::/, '').replace(/<.*$/, '').replace(/@/g, '').trim();
}

// A directive is `using [static] Name;` or `using Alias = Target;`, either
// optionally `global`. A using STATEMENT (`using (x)`) and a using DECLARATION
// (`using var x = ...;`) both fail these, because neither is a bare name
// followed by `;` or a single identifier followed by `=`.
const USING_NAME = /^\s*(?:global\s+)?using\s+(static\s+)?((?:global::)?@?[\w.]+(?:\s*<[^;]*>)?)\s*;/;
const USING_ALIAS = /^\s*(?:global\s+)?using\s+@?\w+\s*=\s*([^;]+?)\s*;/;
const QUALIFIED = /^(?:global::)?@?[\w.]+(?:\s*<[^;]*>)?$/;

const PROJECT_REFERENCE = /<ProjectReference\b[^>]*>/g;
const INCLUDE = /\bInclude\s*=\s*"([^"]*)"/;

/**
 * Project references from one .csproj.
 *
 * Read with a pattern rather than an XML parser because the element is flat
 * and a parser is a dependency this repository refuses. XML comments are
 * blanked first, newlines kept, so a commented-out reference is not an edge
 * and every line number still points at the right line.
 */
function projectReferences(repoRoot, rel, present, facts, gaps) {
  let text;
  try {
    text = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
  } catch (error) {
    gaps.push({ path: rel, reason: `could not be read: ${error.message}` });
    return;
  }
  text = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
  const dir = path.posix.dirname(rel);
  for (const element of text.matchAll(PROJECT_REFERENCE)) {
    const include = element[0].match(INCLUDE);
    if (!include) continue; // Update= and Remove= add no reference
    const offset = element.index + include.index;
    const lineNumber = text.slice(0, offset).split('\n').length;
    for (const raw of include[1].split(';').map((part) => part.trim()).filter(Boolean)) {
      const fail = (why) => gaps.push({
        path: rel, reason: `ProjectReference at line ${lineNumber} names ${raw}, ${why}`,
      });
      // The value is evaluated by MSBuild, which this is not. Substituting a
      // property would be guessing at configuration that lives elsewhere.
      if (raw.includes('$(') || raw.includes('@(') || raw.includes('%(')) {
        fail('which is built from an MSBuild property this adapter does not evaluate');
        continue;
      }
      if (/[*?]/.test(raw)) { fail('which is a wildcard this adapter does not expand'); continue; }
      const posix = raw.split('\\').join('/');
      if (posix.startsWith('/') || /^[A-Za-z]:/.test(posix)) {
        fail('which is an absolute path, not a file in this repository');
        continue;
      }
      const target = path.posix.normalize(path.posix.join(dir, posix));
      if (target.startsWith('../') || !present.has(target)) {
        fail(`which resolves to ${target} and is not in this repository`);
        continue;
      }
      facts.push({
        subject: rel,
        predicate: 'depends-on',
        object: target,
        provenance: 'config-derived',
        location: { path: rel, lines: [lineNumber, lineNumber] },
      });
    }
  }
}

export const csharpAdapter = {
  id: 'csharp',
  async scan({ repoRoot }) {
    const facts = [];
    const gaps = [];
    const all = repositoryFiles(repoRoot);
    const inventory = all.filter((file) => CSHARP_EXTENSIONS.includes(path.extname(file)));
    if (!inventory.length) return { facts, gaps, inventory };
    const present = new Set(all);

    // Pass one: what this repository declares. Every file is read before any
    // using is resolved, because a using may name a namespace declared in a
    // file that sorts after it.
    const sources = new Map();
    const declaredIn = new Map(); // namespace -> files
    const typesIn = new Map();    // namespace -> type -> files
    for (const rel of inventory) {
      if (path.extname(rel) !== '.cs') continue;
      const { code, error } = readCode(repoRoot, rel);
      if (error) { gaps.push({ path: rel, reason: error }); continue; }
      sources.set(rel, code);
      for (const [name, types] of declarations(code)) {
        if (!declaredIn.has(name)) { declaredIn.set(name, []); typesIn.set(name, new Map()); }
        declaredIn.get(name).push(rel);
        for (const type of types) {
          const byType = typesIn.get(name);
          if (!byType.has(type)) byType.set(type, []);
          byType.get(type).push(rel);
        }
      }
    }
    for (const list of declaredIn.values()) list.sort();
    // `namespace Acme.Billing` makes Acme a namespace too, though no file puts
    // anything in it. A using of one of these is this repository's own name,
    // so it cannot be recorded as somebody else's package.
    const prefixes = new Set();
    for (const name of declaredIn.keys()) {
      const parts = name.split('.');
      for (let cut = 1; cut < parts.length; cut += 1) prefixes.add(parts.slice(0, cut).join('.'));
    }

    for (const [rel, code] of sources) {
      code.split(/\r?\n/).forEach((line, index) => {
        const lineNumber = index + 1;
        const record = (object) => facts.push({
          subject: rel,
          predicate: 'depends-on',
          object,
          provenance: 'statically-derived',
          location: { path: rel, lines: [lineNumber, lineNumber] },
        });
        const fail = (why) => gaps.push({ path: rel, reason: `using at line ${lineNumber} ${why}` });
        // Every declaring file but this one. A file using its own namespace is
        // the inside of one component, not an edge.
        const toFiles = (files) => { for (const file of files) if (file !== rel) record(file); };

        /** A namespace: its declaring files, a Gap, or a package. */
        const asNamespace = (name) => {
          if (declaredIn.has(name)) { toFiles(declaredIn.get(name)); return; }
          if (prefixes.has(name)) {
            fail(`names ${name}, which this repository declares only as part of a longer `
              + 'namespace; no file here puts anything in it');
            return;
          }
          record(externalName(name));
        };

        /**
         * A type: the files declaring it, where its namespace is ours.
         *
         * Peeled from the right, because a nested type puts more than one type
         * segment at the end -- `A.B.Outer.Inner` is declared in A.B, as Outer.
         * A namespace match alone is not enough to stop peeling: declaring
         * `Acme` does not make `Acme.Other.Thing` ours, so the type has to be
         * found in it as well.
         *
         * @returns {boolean} whether it was resolved (or found to be ours and missing)
         */
        const asType = (name) => {
          const parts = name.split('.');
          for (let cut = parts.length - 1; cut >= 1; cut -= 1) {
            const files = typesIn.get(parts.slice(0, cut).join('.'))?.get(parts[cut]);
            if (files) { toFiles([...files].sort()); return true; }
          }
          const owner = parts.slice(0, -1).join('.');
          if (declaredIn.has(owner)) {
            // The namespace is ours and the type is not in it. Generated code
            // does that, and calling it a dependency on a published copy of
            // ourselves would be a guess.
            fail(`names ${name}, and namespace ${owner} is declared in this repository `
              + 'but that type is not');
            return true;
          }
          return false;
        };

        const plain = line.match(USING_NAME);
        if (plain) {
          const name = plainName(plain[2]);
          if (!plain[1]) { asNamespace(name); return; }
          // `using static T;` names a type, so its last segment is the type
          // and what remains is the namespace an outsider's package is named by.
          if (asType(name)) return;
          const owner = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
          record(externalName(owner));
          return;
        }

        const alias = line.match(USING_ALIAS);
        if (!alias) return;
        if (!QUALIFIED.test(alias[1])) {
          // C# 12 lets an alias name any type: a tuple, an array, a pointer.
          // This reads names, and an alias that is not one is said, not dropped.
          fail(`aliases ${alias[1]}, which is not a name this adapter reads`);
          return;
        }
        // An alias may name a namespace or a type, and the directive does not
        // say which. The declarations do, so they are asked in that order.
        const name = plainName(alias[1]);
        if (declaredIn.has(name) || prefixes.has(name)) { asNamespace(name); return; }
        if (asType(name)) return;
        // Nobody here declares it. Recorded as written: whether its last
        // segment is a namespace or a type is not something the text says.
        record(externalName(name));
      });
    }

    for (const rel of inventory) {
      if (path.extname(rel) === '.csproj') projectReferences(repoRoot, rel, present, facts, gaps);
    }

    return { facts, gaps, inventory };
  },
};
