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
// One exception: a namespace that is ALSO somebody else's -- a runtime root,
// or a package a project references -- which the repository declares into to
// host extension methods (`AddX` in Microsoft.Extensions.DependencyInjection).
// There the using names the outside namespace, and an in-repo declarer is an
// edge only from a file that writes one of its type or extension-method
// names -- a necessary condition, not proof (see reachableNames); a global
// using of one is a Gap for the declarers. See `shared`.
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
// A directive is `using [static] Name;` or `using Alias = Target;`, either
// optionally `global`. A using STATEMENT (`using (x)`) and a using DECLARATION
// (`using var x = ...;`) both fail these, because neither is a bare name
// followed by `;` or a single identifier followed by `=`.
const USING_NAME = /(global\s+)?using\s+(static\s+)?((?:global::)?@?[\w.]+(?:\s*<[^;]*>)?)\s*;/y;
const USING_ALIAS = /(global\s+)?using\s+@?\w+\s*=\s*([^;]+?)\s*;/y;
const WORD = /[\w@.]/;
// `static R Name(this T x)` and `Name<U>(this T x)`: an extension method,
// which a caller invokes by name without ever writing the class it is in.
const EXTENSION_AT = /@?(\w+)\s*(?:<[^<>(){};]*(?:<[^<>(){};]*>[^<>(){};]*)*>)?\s*\(\s*this\s+[\w@]/y;

/**
 * Every namespace a file declares, the types declared directly in each, and
 * every using directive with the namespace it sits in.
 *
 * Brace depth is tracked so that a block namespace nested in another declares
 * the joined name -- `namespace A { namespace B { } }` is A.B, and indexing it
 * as B would put every using of A.B in the wrong place.
 *
 * The enclosing namespace is kept for each using because C# resolves a using
 * written inside `namespace Acme { }` (or after `namespace Acme;`) against
 * Acme first: there `using Billing;` means Acme.Billing. Reading it as a
 * top-level Billing would record a package this repository is itself.
 *
 * @param {string} code  source with comments and literals already blanked
 * @returns {{found: Map<string, Set<string>>, extensions: Map<string, Set<string>>, usings: {line: number, scope: string,
 *   isGlobal: boolean, isStatic: boolean, name: string|null, alias: string|null}[]}}
 */
function declarations(code) {
  const found = new Map();
  const extensions = new Map(); // namespace -> extension method names declared in it
  const usings = [];
  const stack = []; // {name, depth} for each open block namespace
  let fileScoped = '';
  let depth = 0;
  const current = () => (stack.length ? stack[stack.length - 1].name : fileScoped);
  const lineAt = (offset) => code.slice(0, offset).split('\n').length;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      if (stack.length && stack[stack.length - 1].depth === depth) stack.pop();
      depth -= 1;
      continue;
    }
    if (i > 0 && WORD.test(code[i - 1])) continue; // only at the start of a word
    if (ch === 'u' || ch === 'g') {
      USING_NAME.lastIndex = i;
      const plain = USING_NAME.exec(code);
      if (plain) {
        usings.push({ line: lineAt(i), scope: current(), isGlobal: Boolean(plain[1]),
          isStatic: Boolean(plain[2]), name: plain[3], alias: null });
        i = USING_NAME.lastIndex - 1;
        continue;
      }
      USING_ALIAS.lastIndex = i;
      const alias = USING_ALIAS.exec(code);
      if (alias) {
        usings.push({ line: lineAt(i), scope: current(), isGlobal: Boolean(alias[1]), isStatic: false,
          name: null, alias: alias[2] });
        i = USING_ALIAS.lastIndex - 1;
        continue;
      }
    }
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
      continue;
    }
    EXTENSION_AT.lastIndex = i;
    const extension = EXTENSION_AT.exec(code);
    if (extension) {
      // Kept per namespace: a file may declare more than one, and only the
      // methods inside the namespace a using names are reached through it.
      const where = current();
      if (!extensions.has(where)) extensions.set(where, new Set());
      extensions.get(where).add(extension[1]);
      i = EXTENSION_AT.lastIndex - 1;
    }
  }
  return { found, usings, extensions };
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
    for (const name of declarations(code).found.keys()) {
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

const QUALIFIED = /^(?:global::)?@?[\w.]+(?:\s*<[^;]*>)?$/;

// `static R Name(this T x)` and `Name<U>(this T x)`: an extension method,
// which a caller invokes by name without ever writing the class it is in.
const PACKAGE_REFERENCE = /<PackageReference\b[^>]*\bInclude\s*=\s*"([^"$@%;*]+)"/g;
// What a project builds, by every name a consumer could reference it by.
const BUILT_NAME = /<(AssemblyName|PackageId)>\s*([^<$@%;]+?)\s*<\/\1>/g;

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
function projectReferences(repoRoot, rel, present, presentFolded, facts, gaps) {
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
        // MSBuild on Windows would open a path whose case differs, and MSBuild
        // on Linux would not. Which one builds this repository is not in it, so
        // the reference stays a gap -- but one that says what is actually there,
        // because "not in this repository" is false when the file is.
        const actual = presentFolded.get(target.toLowerCase());
        fail(actual
          ? `which resolves to ${target} and differs only in case from ${actual}`
          : `which resolves to ${target} and is not in this repository`);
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
    const presentFolded = new Map(all.map((file) => [file.toLowerCase(), file]));

    // Pass one: what this repository declares. Every file is read before any
    // using is resolved, because a using may name a namespace declared in a
    // file that sorts after it.
    const usingsIn = new Map(); // file -> its using directives
    const codeIn = new Map();   // file -> its blanked code, for the shared-namespace rule
    const extensionsIn = new Map(); // `${namespace}\0${file}` -> extension method names
    const declaredIn = new Map(); // namespace -> files
    const typesIn = new Map();    // namespace -> type -> files
    for (const rel of inventory) {
      if (path.extname(rel) !== '.cs') continue;
      const { code, error } = readCode(repoRoot, rel);
      if (error) { gaps.push({ path: rel, reason: error }); continue; }
      const { found, usings, extensions } = declarations(code);
      usingsIn.set(rel, usings);
      codeIn.set(rel, code);
      for (const [name, methods] of extensions) extensionsIn.set(`${name}\0${rel}`, methods);
      for (const [name, types] of found) {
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

    // Per project: the package ids it references, and every name any project
    // here builds under (file name, AssemblyName, PackageId). A namespace
    // equal to a referenced id, or inside one, is that package's as well as
    // anything this repository puts in it -- but only for files of THAT
    // project, and never when the id is something this repository builds: a
    // sample consuming the library's own NuGet package once made the
    // library's `using MyLib.Core;` a reference to a published copy of itself.
    const referencesIn = new Map(); // project directory -> package ids
    const projectsIn = new Map();   // project directory -> referenced project directories
    const builtBy = new Map();      // a name a project builds under -> its directory
    const built = new Set();
    for (const rel of inventory) {
      if (path.extname(rel) !== '.csproj') continue;
      built.add(path.posix.basename(rel, '.csproj'));
      const ownDir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      builtBy.set(path.posix.basename(rel, '.csproj'), ownDir);
      let text;
      try { text = fs.readFileSync(path.join(repoRoot, rel), 'utf8'); } catch { continue; }
      text = text.replace(/<!--[\s\S]*?-->/g, '');
      const dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      if (!referencesIn.has(dir)) referencesIn.set(dir, new Set());
      for (const match of text.matchAll(PACKAGE_REFERENCE)) referencesIn.get(dir).add(match[1].trim());
      for (const match of text.matchAll(BUILT_NAME)) { built.add(match[2].trim()); builtBy.set(match[2].trim(), dir); }
      // The projects this one references, by directory. Only what resolves to
      // a project file here counts; projectReferences below records the rest.
      if (!projectsIn.has(dir)) projectsIn.set(dir, new Set());
      for (const element of text.matchAll(PROJECT_REFERENCE)) {
        const include = element[0].match(INCLUDE);
        if (!include) continue;
        for (const raw of include[1].split(';').map((part) => part.trim()).filter(Boolean)) {
          if (/[$@%*?]/.test(raw)) continue;
          const target = path.posix.normalize(path.posix.join(dir || '.', raw.split('\\').join('/')));
          if (target.startsWith('../') || !present.has(target)) continue;
          const targetDir = path.posix.dirname(target);
          projectsIn.get(dir).add(targetDir === '.' ? '' : targetDir);
        }
      }
    }
    // A PackageReference to a name a project here builds reaches that project
    // as surely as a ProjectReference: a sample consuming the library's own
    // package compiles against the library's namespaces.
    for (const [dir, ids] of referencesIn) {
      for (const id of ids) if (builtBy.has(id)) projectsIn.get(dir).add(builtBy.get(id));
    }
    const covers = (ids, name) => [...ids].some((id) => name === id || name.startsWith(`${id}.`));
    /** The package ids of the project that compiles `rel`: the nearest directory holding a .csproj. */
    const referencesOf = (rel) => {
      let dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      for (;;) {
        if (referencesIn.has(dir)) return referencesIn.get(dir);
        if (!dir) return new Set();
        dir = path.posix.dirname(dir) === '.' ? '' : path.posix.dirname(dir);
      }
    };

    /** The directory of the project that compiles `rel`, or null when no .csproj holds it. */
    const projectOf = (rel) => {
      let dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
      for (;;) {
        if (referencesIn.has(dir)) return dir;
        if (!dir) return null;
        dir = path.posix.dirname(dir) === '.' ? '' : path.posix.dirname(dir);
      }
    };
    /** A project and every project it references, transitively. */
    const reachIn = new Map();
    const reachOf = (dir) => {
      if (reachIn.has(dir)) return reachIn.get(dir);
      const seen = new Set([dir]);
      const queue = [dir];
      while (queue.length) {
        for (const next of projectsIn.get(queue.shift()) ?? []) {
          if (!seen.has(next)) { seen.add(next); queue.push(next); }
        }
      }
      reachIn.set(dir, seen);
      return seen;
    };
    /**
     * The declarers `rel` can compile against, and those it cannot.
     *
     * Two projects may declare the same namespace without referencing each
     * other; a using in one then sees only its own project's declarations and
     * those of projects it references, directly or not. Drawing the other
     * project's declarer would be an edge the build does not have. A file no
     * .csproj holds, or a declarer no .csproj holds, says nothing about which
     * project it belongs to, so those keep the every-declarer rule.
     */
    const withinReach = (rel, files) => {
      const own = projectOf(rel);
      if (own === null) return { reachable: files, unreachable: [] };
      const reach = reachOf(own);
      const reachable = [];
      const unreachable = [];
      for (const file of files) {
        const theirs = projectOf(file);
        (theirs === null || reach.has(theirs) ? reachable : unreachable).push(file);
      }
      return { reachable, unreachable };
    };

    /**
     * Is this namespace somebody else's that the repository also declares into?
     *
     * .NET convention puts extension methods in the namespace of the type they
     * extend: CleanArchitecture declares Microsoft.Extensions.DependencyInjection
     * in Application, Infrastructure and Web to host `AddX` methods. A using of
     * that name brings in the framework namespace AND every in-repo declarer,
     * so "every declaring file" drew a test that only calls the framework as
     * depending on all three -- and Infrastructure/Data on Web, an edge that
     * does not exist. Two signals say the name is shared: a runtime root (the
     * same rule as the polyfill fix below), or a package the using file's own
     * project references by that id or a prefix of it. Neither holds for a
     * name this repository builds a project under: then the namespace is ours.
     */
    const shared = (name, rel) => !covers(built, name)
      && (DOTNET_ROOTS.has(name.split('.')[0]) || covers(referencesOf(rel), name));

    /**
     * The names a file must write to use what `declarer` puts in `namespace`:
     * its types there (and an attribute's short form), and its extension
     * methods in that namespace, which a caller names without naming the
     * class. Writing one is a NECESSARY condition for using the declarer, not
     * proof of it: the word may bind to something else. And the compiler
     * calls some members by pattern, with no name written -- a
     * collection-initializer Add, GetAwaiter for await, Deconstruct,
     * GetEnumerator for foreach, query-syntax Select/Where. A declarer reached
     * only that way is missed; that is a known gap in this rule, and a
     * narrower one than drawing every declarer.
     */
    const reachableNames = (namespace, declarer) => {
      const names = new Set();
      for (const [type, files] of typesIn.get(namespace) ?? []) {
        if (!files.includes(declarer)) continue;
        names.add(type);
        if (type.endsWith('Attribute') && type.length > 'Attribute'.length) names.add(type.slice(0, -'Attribute'.length));
      }
      for (const method of extensionsIn.get(`${namespace}\0${declarer}`) ?? []) names.add(method);
      return names;
    };
    const wordsIn = new Map();
    const words = (rel) => {
      if (wordsIn.has(rel)) return wordsIn.get(rel);
      // Using directives and namespace declarations are blanked first: they
      // spell namespace segments, and CleanArchitecture's class
      // `DependencyInjection` matched the word in `using
      // Microsoft.Extensions.DependencyInjection;` -- the very line in question.
      const body = (codeIn.get(rel) ?? '')
        .replace(/\b(?:global\s+)?using\s+(?:static\s+)?(?:@?\w+\s*=\s*)?(?:global::)?[\w.@]+\s*;/g, ' ')
        .replace(/\bnamespace\s+@?[\w.]+/g, ' ');
      wordsIn.set(rel, new Set(body.match(/[A-Za-z_]\w*/g) ?? []));
      return wordsIn.get(rel);
    };

    /**
     * The fully qualified name a using means where it is written.
     *
     * C# binds the FIRST identifier of the name in the enclosing namespaces,
     * innermost first, then outward, then at the top level: inside
     * `namespace Acme.App`, `using Billing;` is Acme.App.Billing if that
     * exists, else Acme.Billing, else Billing. Only what this repository
     * declares can be found that way -- a namespace, a prefix of one, or a type
     * -- so a name nobody here declares falls through to the top level, which
     * is where the compiler would look for somebody else's.
     */
    const qualify = (written, scope) => {
      if (/^\s*global::/.test(written)) return plainName(written);
      const name = plainName(written);
      const first = name.split('.')[0];
      const scopes = scope.split('.');
      for (let cut = scope ? scopes.length : 0; cut >= 1; cut -= 1) {
        const outer = scopes.slice(0, cut).join('.');
        const candidate = `${outer}.${first}`;
        if (declaredIn.has(candidate) || prefixes.has(candidate) || typesIn.get(outer)?.has(first)) {
          return `${outer}.${name}`;
        }
      }
      return name;
    };

    for (const [rel, usings] of usingsIn) {
      for (const using of usings) {
        const lineNumber = using.line;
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
          if (declaredIn.has(name) && shared(name, rel)) {
            record(externalName(name));
            const declarers = withinReach(rel, declaredIn.get(name).filter((file) => file !== rel)).reachable;
            if (using.isGlobal) {
              // In scope in every file of the project, so the file it is
              // written in cannot say which file uses which declarer.
              if (declarers.length) {
                gaps.push({ path: rel, reason: `global using at line ${lineNumber} names ${name}, which `
                  + `${declarers.join(', ')} also declare${declarers.length === 1 ? 's' : ''}; a global using `
                  + 'reaches every file of the project, so which of them uses those declarations is not '
                  + 'decided by this line' });
              }
              return;
            }
            const used = words(rel);
            toFiles(declarers.filter((file) => [...reachableNames(name, file)].some((word) => used.has(word))));
            return;
          }
          if (declaredIn.has(name)) {
            const declarers = declaredIn.get(name).filter((file) => file !== rel);
            const { reachable, unreachable } = withinReach(rel, declarers);
            if (declarers.length && !reachable.length) {
              fail(`names ${name}, which only ${unreachable.join(', ')} declare${unreachable.length === 1 ? 's' : ''}, `
                + 'in a project this file\'s project does not reach by ProjectReference');
              return;
            }
            toFiles(reachable);
            return;
          }
          // The runtime's namespaces first, before the prefix rule. Nearly
          // every project targeting an older framework declares a polyfill in
          // System.Runtime.CompilerServices (IsExternalInit, for records), and
          // that made `using System;` -- in every file -- a gap saying System
          // was ours. Declaring one corner of System does not make the rest
          // of it this repository's.
          if (DOTNET_ROOTS.has(name.split('.')[0])) { record(externalName(name)); return; }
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
            if (!files) continue;
            // A type is visible only where its project is: the same reach
            // rule a namespace using follows.
            const declarers = [...files].filter((file) => file !== rel).sort();
            const { reachable, unreachable } = withinReach(rel, declarers);
            if (declarers.length && !reachable.length) {
              fail(`names ${name}, which only ${unreachable.join(', ')} declare${unreachable.length === 1 ? 's' : ''}, `
                + 'in a project this file\'s project does not reach by ProjectReference');
              return true;
            }
            toFiles(reachable);
            return true;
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

        if (using.name !== null) {
          const name = qualify(using.name, using.scope);
          if (!using.isStatic) { asNamespace(name); continue; }
          // `using static T;` names a type, so its last segment is the type
          // and what remains is the namespace an outsider's package is named by.
          if (asType(name)) continue;
          const owner = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
          record(externalName(owner));
          continue;
        }

        if (!QUALIFIED.test(using.alias)) {
          // C# 12 lets an alias name any type: a tuple, an array, a pointer.
          // This reads names, and an alias that is not one is said, not dropped.
          fail(`aliases ${using.alias}, which is not a name this adapter reads`);
          continue;
        }
        // An alias may name a namespace or a type, and the directive does not
        // say which. The declarations do, so they are asked in that order.
        const name = qualify(using.alias, using.scope);
        if (declaredIn.has(name) || prefixes.has(name)) { asNamespace(name); continue; }
        if (asType(name)) continue;
        // Nobody here declares it. Recorded as written: whether its last
        // segment is a namespace or a type is not something the text says.
        record(externalName(name));
      }
    }

    for (const rel of inventory) {
      if (path.extname(rel) === '.csproj') projectReferences(repoRoot, rel, present, presentFolded, facts, gaps);
    }

    return { facts, gaps, inventory };
  },
};
