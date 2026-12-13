// The reason strings here are BUILT THE WAY THE ADAPTERS BUILD THEM, not
// copied by eye. Each one is the adapter's own template with its own
// interpolation, so a reword in the adapter shows up here as a failure rather
// than as a judge that quietly finds nothing to ask about.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readGap, unresolvedImports } from '../src/gaps.mjs';

// packages/scanner/src/adapters/imports.mjs:169 and :180
const computedImports = (lineNo) =>
  `computed import specifier at line ${lineNo}; the target cannot be known statically`;
// packages/scanner/src/adapters/python.mjs and siblings
const computedOther = (lineNumber) =>
  `computed import at line ${lineNumber}; the target cannot be known statically`;
// packages/scanner/src/adapters/imports.mjs:135
const unresolvedRelative = (specifier, lineNo) =>
  `import of ${JSON.stringify(specifier)} at line ${lineNo} resolves to no file`;
// packages/scanner/src/adapters/python.mjs:282 and :289
const climbs = (lineNumber) =>
  `relative import at line ${lineNumber} climbs above the repository root`;
const noFile = (lineNumber) =>
  `relative import at line ${lineNumber} resolves to no file in this repository`;

test('a computed import is a question, and keeps its line', () => {
  const read = readGap({ path: 'src/load.mjs', reason: computedImports(169), adapter: 'imports' });
  assert.ok(read, 'a computed import must be readable as a question');
  assert.equal(read.kind, 'computed');
  assert.equal(read.line, 169);
  assert.equal(read.path, 'src/load.mjs');
  assert.equal(read.adapter, 'imports');
  // A computed specifier has no target by definition. Inventing one here
  // would be the guess this package exists to avoid making silently.
  assert.equal(read.specifier, null);
});

test('the sibling adapters spell it without the word "specifier"', () => {
  const read = readGap({ path: 'app/main.py', reason: computedOther(42) });
  assert.ok(read, 'the adapters that omit "specifier" must still match');
  assert.equal(read.kind, 'computed');
  assert.equal(read.line, 42);
});

test('an unresolved relative import keeps its specifier, unquoted', () => {
  const read = readGap({ path: 'src/a.mjs', reason: unresolvedRelative('./missing.js', 135) });
  assert.ok(read);
  assert.equal(read.kind, 'unresolved-relative');
  assert.equal(read.line, 135);
  // JSON.stringify put quotes on it; they must not survive into the question.
  assert.equal(read.specifier, './missing.js');
});

test('both relative-import endings are read, and the line is not confused for a specifier', () => {
  for (const [reason, line] of [[climbs(282), 282], [noFile(289), 289]]) {
    const read = readGap({ path: 'app/pkg/mod.py', reason });
    assert.ok(read, `must read: ${reason}`);
    assert.equal(read.line, line);
    assert.equal(read.specifier, null, 'these reasons carry no specifier');
  }
});

test('a named import that could not be attributed keeps the name', () => {
  const reason = 'import at line 258 names com.example.Thing, and package foo declares no such type';
  const read = readGap({ path: 'src/Main.java', reason });
  assert.ok(read);
  assert.equal(read.line, 258);
  assert.equal(read.specifier, 'com.example.Thing');
});

// packages/scanner/src/adapters/cpp.mjs, the three `#include` gap reasons.
const cppPrefix = (lineNumber) => `#include at line ${lineNumber}`;
const cppMissing = (specifier, lineNumber, rel) => `${cppPrefix(lineNumber)} names "${specifier}", `
  + `which is not beside ${rel} or in any include directory the build files declare`;
const cppAmbiguous = (specifier, lineNumber, hits) => `${cppPrefix(lineNumber)} names ${specifier}, `
  + `which is in more than one include directory (${hits.join(', ')}); which one the compiler `
  + 'takes depends on flag order';
const cppComputed = (rest, lineNumber) => `${cppPrefix(lineNumber)} is a computed include (${rest}): `
  + 'the header is whatever the preprocessor makes of it, which is not in the source';

test('a C or C++ include that resolves nowhere keeps its header name, unquoted', () => {
  const read = readGap({ path: 'src/a.c', reason: cppMissing('util/missing.h', 12, 'src/a.c'), adapter: 'cpp' });
  assert.ok(read, 'the cpp wording must be readable as a question');
  assert.equal(read.kind, 'unresolved-named');
  assert.equal(read.line, 12);
  assert.equal(read.specifier, 'util/missing.h');
  assert.equal(read.adapter, 'cpp');

  const ambiguous = readGap({ path: 'src/a.c', reason: cppAmbiguous('common.h', 3, ['one/common.h', 'two/common.h']) });
  assert.ok(ambiguous);
  assert.equal(ambiguous.line, 3);
  assert.equal(ambiguous.specifier, 'common.h');
});

test('a computed C or C++ include is a question with no specifier', () => {
  const read = readGap({ path: 'src/a.c', reason: cppComputed('MACRO_HEADER', 2) });
  assert.ok(read);
  assert.equal(read.kind, 'computed');
  assert.equal(read.line, 2);
  assert.equal(read.specifier, null);
  // include_next is answered by compiler flags, not by reading the source.
  assert.equal(readGap({ path: 'a.h', reason: '#include_next at line 4 names <stdio.h>, and include_next '
    + 'continues a search whose order is set by compiler flags, not by the source' }), null);
});

// packages/scanner/src/adapters/csharp.mjs, the using and ProjectReference gap reasons.
const csUsing = (lineNumber, why) => `using at line ${lineNumber} ${why}`;
const csMissingType = (lineNumber, name, owner) => csUsing(lineNumber, `names ${name}, and namespace `
  + `${owner} is declared in this repository but that type is not`);
const csPrefixOnly = (lineNumber, name) => csUsing(lineNumber, `names ${name}, which this repository `
  + 'declares only as part of a longer namespace; no file here puts anything in it');
const csAlias = (lineNumber, target) => csUsing(lineNumber,
  `aliases ${target}, which is not a name this adapter reads`);
const csProject = (lineNumber, raw, why) => `ProjectReference at line ${lineNumber} names ${raw}, ${why}`;

test('a C# using that names something unresolved keeps the name', () => {
  const read = readGap({ path: 'a.cs', reason: csMissingType(7, 'Acme.Billing.Missing', 'Acme.Billing'),
    adapter: 'csharp' });
  assert.ok(read, 'the csharp wording must be readable as a question');
  assert.equal(read.kind, 'unresolved-named');
  assert.equal(read.line, 7);
  assert.equal(read.specifier, 'Acme.Billing.Missing');
  assert.equal(read.adapter, 'csharp');

  const prefix = readGap({ path: 'a.cs', reason: csPrefixOnly(1, 'Acme') });
  assert.ok(prefix);
  assert.equal(prefix.line, 1);
  assert.equal(prefix.specifier, 'Acme');
});

test('a C# alias of a non-name and every ProjectReference gap are NOT questions', () => {
  // The alias names a tuple or pointer type, not a dependency; a project
  // reference is answered by the build system or the file system, not the source.
  assert.equal(readGap({ path: 'a.cs', reason: csAlias(2, '(int x, int y)') }), null);
  for (const why of [
    'which resolves to Missing/Missing.csproj and is not in this repository',
    'which resolves to core/core.csproj and differs only in case from Core/Core.csproj',
    'which is built from an MSBuild property this adapter does not evaluate',
  ]) {
    assert.equal(readGap({ path: 'App/App.csproj', reason: csProject(3, '..\\Core\\Core.csproj', why) }), null);
  }
});

// packages/scanner/src/adapters/php.mjs: `unresolved(...)` and the two include gaps.
const phpUse = (label, lineNumber, name, why) => `${label} at line ${lineNumber} names ${name}, ${why}`;
const phpIncludeMissing = (keyword, lineNumber, specifier, rel) => `${keyword} at line ${lineNumber} names `
  + `${JSON.stringify(specifier)}, which is not beside ${rel} or at the repository root`;
const phpComputed = (keyword, lineNumber, expression) => `${keyword} at line ${lineNumber} is a computed include `
  + `(${expression}): the path is whatever the expression evaluates to when the program runs, which is not in the source`;

test('a PHP use that resolves nowhere keeps its fully qualified name', () => {
  const read = readGap({
    path: 'index.php',
    reason: phpUse('use', 3, 'App\\Http\\Missing',
      'which the composer autoload map places at src/Http/Missing.php, and no file is there'),
    adapter: 'php',
  });
  assert.ok(read, 'the php wording must be readable as a question');
  assert.equal(read.kind, 'unresolved-named');
  assert.equal(read.line, 3);
  assert.equal(read.specifier, 'App\\Http\\Missing');
  assert.equal(read.adapter, 'php');

  const fn = readGap({ path: 'a.php', reason: phpUse('use function', 7, 'Acme\\Util\\slug',
    'which is in namespace Acme that this repository declares, but no file here declares it') });
  assert.ok(fn);
  assert.equal(fn.line, 7);
  assert.equal(fn.specifier, 'Acme\\Util\\slug');
  const outside = readGap({ path: 'routes/web.php', reason: phpUse('use', 6, 'Legacy\\Cache',
    'which is declared here in lib/Cache.php, but outside the autoload map: composer.json autoload classmap '
      + 'entry "lib/" loads it, and this adapter does not resolve that entry') });
  assert.ok(outside);
  assert.equal(outside.kind, 'unresolved-named');
  assert.equal(outside.specifier, 'Legacy\\Cache');
  // A use this adapter could not parse names nothing.
  assert.equal(readGap({ path: 'a.php', reason: 'use at line 2 is not in a form this adapter reads' }), null);
});

test('a PHP include keeps its path, and a computed one has none', () => {
  const missing = readGap({ path: 'src/boot.php', reason: phpIncludeMissing('require_once', 6, 'lib/"x".php', 'src/boot.php') });
  assert.ok(missing);
  assert.equal(missing.kind, 'unresolved-relative');
  assert.equal(missing.line, 6);
  assert.equal(missing.specifier, 'lib/"x".php', 'the JSON quoting does not survive into the question');

  const unjoined = readGap({ path: 'app/boot.php', reason: 'require at line 2 names "x.php", which is joined to '
    + '__DIR__ without a separating /, so it does not name a file inside app' });
  assert.ok(unjoined);
  assert.equal(unjoined.kind, 'unresolved-relative');
  assert.equal(unjoined.specifier, 'x.php');

  const computed = readGap({ path: 'src/boot.php', reason: phpComputed('include', 4, '$path') });
  assert.ok(computed);
  assert.equal(computed.kind, 'computed');
  assert.equal(computed.line, 4);
  assert.equal(computed.specifier, null);
});

// packages/scanner/src/adapters/ruby.mjs, the named and the computed reasons.
const rubyNamed = (keyword, value, lineNumber, why) =>
  `${keyword} at line ${lineNumber} names ${JSON.stringify(value)}, which ${why}`;
const rubyComputed = (keyword, shown, lineNumber) => `${keyword} at line ${lineNumber} is a computed require `
  + `(${shown}): the file is whatever that expression evaluates to at run time, which is not in the source`;

test('a Ruby require that resolves nowhere keeps its path, unquoted', () => {
  const read = readGap({ path: 'app/a.rb', adapter: 'ruby',
    reason: rubyNamed('require_relative', '../models/missing', 7,
      'resolves to app/models/missing.rb, which is not in this repository') });
  assert.ok(read, 'the ruby wording must be readable as a question');
  assert.equal(read.kind, 'unresolved-named');
  assert.equal(read.line, 7);
  assert.equal(read.specifier, '../models/missing');
  assert.equal(read.adapter, 'ruby');

  const ambiguous = readGap({ path: 'app.rb', reason: rubyNamed('require', 'shared', 1,
    'is in more than one load-path directory (a/lib/shared.rb, b/lib/shared.rb); which one Ruby '
    + 'takes depends on $LOAD_PATH order') });
  assert.ok(ambiguous);
  assert.equal(ambiguous.specifier, 'shared');
});

test('a computed Ruby require is a question with no specifier', () => {
  const read = readGap({ path: 'lib/a.rb', reason: rubyComputed('require', '"acme/#{name}"', 3) });
  assert.ok(read);
  assert.equal(read.kind, 'computed');
  assert.equal(read.line, 3);
  assert.equal(read.specifier, null);
});

test('an unreadable file is NOT a question', () => {
  // Nothing was read. Asking a model about the contents of a file nobody could
  // open is exactly the guess this package refuses to make.
  const read = readGap({ path: 'src/x.mjs', reason: 'unreadable: EACCES: permission denied' });
  assert.equal(read, null);
});

test('the other gap kinds are not questions either', () => {
  const notQuestions = [
    'YAML anchor or merge key at line 12; this adapter reads a subset and will not guess',
    'list item at line 4 has no key to belong to',
    'no services could be read from this compose file',
    'could not be read: ENOENT',
  ];
  for (const reason of notQuestions) {
    assert.equal(readGap({ path: 'x', reason }), null, `must not be a question: ${reason}`);
  }
});

test('a malformed gap is refused rather than half-read', () => {
  assert.equal(readGap(null), null);
  assert.equal(readGap({}), null);
  assert.equal(readGap({ path: 'a', reason: '' }), null);
  assert.equal(readGap({ reason: computedImports(1) }), null, 'a reason without a path names nothing');
});

test('unresolvedImports counts what it skipped', () => {
  const { questions, skipped } = unresolvedImports([
    { path: 'a.mjs', reason: computedImports(1) },
    { path: 'b.mjs', reason: 'unreadable: EACCES' },
    { path: 'c.mjs', reason: unresolvedRelative('./x', 2) },
    { path: 'd.mjs', reason: 'no services could be read from this compose file' },
  ]);
  assert.equal(questions.length, 2);
  // Reporting 2 questions without reporting 2 skipped would imply the scan had
  // nothing else in it.
  assert.equal(skipped, 2);
});

test('unresolvedImports tolerates a missing gap list', () => {
  assert.deepEqual(unresolvedImports(undefined), { questions: [], skipped: 0 });
  assert.deepEqual(unresolvedImports([]), { questions: [], skipped: 0 });
});
