// The C# adapter (row 2.23, eighth language).
//
// Same two halves as every other adapter test: the facts it must find, and the
// Gap it must record where analysis honestly stops. An adapter that only ever
// emits facts has not been shown to obey the rule.
//
// C# is the language where a `using` names a NAMESPACE, and a namespace is not
// a file, a directory or even one project: any file may declare any namespace,
// and several usually do. So the index is built from the declarations, and a
// using resolves to every file that declares what it names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  csharpAdapter, namespaceIndex, stripNonCode,
} from '../../scanner/src/adapters/csharp.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';
import { classifyTarget } from '../../model/src/derive.mjs';

const REVISION = 'e'.repeat(40);
const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** A throwaway git repository. git, because the walk asks it what to ignore. */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-cs-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return root;
}

const objects = (facts) => facts.map((fact) => fact.object).sort();

test('[2.23] a using resolves to the files that DECLARE that namespace', async () => {
  // Two files declare Acme.Billing, one with a block and one file-scoped. Both
  // are what `using Acme.Billing;` brings into scope, so both are edges -- one
  // fact per declaring file, each cited at the using line.
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': [
      'namespace Acme.Billing',
      '{',
      '    public class Invoice { }',
      '}',
      '',
    ].join(NL),
    'Billing/Tax.cs': 'namespace Acme.Billing;' + NL + NL + 'public static class Tax { }' + NL,
    'App/Program.cs': [
      'using System;',
      'using Acme.Billing;',
      '',
      'namespace Acme.App;',
      '',
      'public class Program { }',
      '',
    ].join(NL),
  });
  const { facts, gaps, inventory } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(inventory, ['App/Program.cs', 'Billing/Invoice.cs', 'Billing/Tax.cs']);
  const program = facts.filter((fact) => fact.subject === 'App/Program.cs');
  assert.deepEqual(objects(program),
    ['Billing/Invoice.cs', 'Billing/Tax.cs', 'package:dotnet:System']);
  for (const fact of program.filter((f) => !f.object.startsWith('package:'))) {
    assert.deepEqual(fact.location, { path: 'App/Program.cs', lines: [2, 2] });
    assert.equal(fact.provenance, 'statically-derived');
  }
  // Two files in one namespace do not depend on each other by being in it.
  assert.deepEqual(facts.filter((fact) => fact.subject !== 'App/Program.cs'), []);
});

test('[2.23] namespaceIndex reads block, file-scoped and nested declarations', () => {
  const repoRoot = makeRepo({
    'a.cs': 'namespace Outer { namespace Inner { class A { } } class B { } }' + NL,
    'b.cs': 'namespace Outer.Inner;' + NL + 'class C { }' + NL,
    'c.cs': '// namespace Ghost' + NL + 'var s = "namespace Fake {";' + NL,
  });
  const index = namespaceIndex(repoRoot, ['a.cs', 'b.cs', 'c.cs']);
  assert.deepEqual([...index.keys()].sort(), ['Outer', 'Outer.Inner']);
  assert.deepEqual(index.get('Outer.Inner'), ['a.cs', 'b.cs']);
  assert.deepEqual(index.get('Outer'), ['a.cs']);
});

test('[2.23] System and Microsoft are named as dotnet, everything else as a package', async () => {
  const repoRoot = makeRepo({
    'a.cs': [
      'using System.Text;',
      'using Microsoft.Extensions.Logging;',
      'using Newtonsoft.Json;',
      'namespace A;',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), [
    'package:Newtonsoft.Json',
    'package:dotnet:Microsoft.Extensions.Logging',
    'package:dotnet:System.Text',
  ]);
  // Counted and named, never drawn as a box.
  assert.equal(classifyTarget('package:dotnet:System.Text').kind, 'node-builtin');
});

test('[2.23] a namespace this repository declares wins over the dotnet prefix', async () => {
  // A repository may declare System.Something itself -- the runtime does. What
  // the repository says about itself is evidence; the prefix is a convention.
  const repoRoot = makeRepo({
    'Text/Ext.cs': 'namespace System.Text.Extras;' + NL + 'class Ext { }' + NL,
    'a.cs': 'using System.Text.Extras;' + NL + 'namespace A;' + NL,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['Text/Ext.cs']);
});

test('[2.23] using static, aliases and global using are read the same way', async () => {
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': 'namespace Acme.Billing;' + NL + 'public class Invoice { }' + NL,
    'Billing/Math.cs': 'namespace Acme.Billing;' + NL + 'public static class InvoiceMath { }' + NL,
    'Usings.cs': 'global using Acme.Billing;' + NL + 'global using global::System.Linq;' + NL,
    'Static.cs': 'using static Acme.Billing.InvoiceMath;' + NL + 'using static System.Math;' + NL,
    'Alias.cs': [
      'using B = Acme.Billing;',
      'using Json = Newtonsoft.Json;',
      'using IntList = System.Collections.Generic.List<int>;',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  const of = (subject) => objects(facts.filter((fact) => fact.subject === subject));
  assert.deepEqual(of('Usings.cs'),
    ['Billing/Invoice.cs', 'Billing/Math.cs', 'package:dotnet:System.Linq']);
  // A static using names a TYPE, so it resolves to the file declaring that
  // type, not to every file in its namespace.
  assert.deepEqual(of('Static.cs'), ['Billing/Math.cs', 'package:dotnet:System']);
  assert.deepEqual(of('Alias.cs'), [
    'Billing/Invoice.cs', 'Billing/Math.cs',
    'package:Newtonsoft.Json',
    'package:dotnet:System.Collections.Generic.List',
  ]);
});

test('[2.23] a static using of a type the declared namespace does not hold is a Gap', async () => {
  // The namespace is ours and the type is not in it. Generated code does that,
  // and calling it a dependency on a published copy of ourselves would be a
  // guess.
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': 'namespace Acme.Billing;' + NL + 'public class Invoice { }' + NL,
    'a.cs': 'using static Acme.Billing.Missing;' + NL,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].path, 'a.cs');
  assert.match(gaps[0].reason, /line 1/);
  assert.match(gaps[0].reason, /Acme\.Billing\.Missing/);
});

test('[2.23] a namespace that is only a prefix of what this repository declares is a Gap', async () => {
  // `namespace Acme.Billing` makes Acme a namespace, but no file of ours puts
  // anything in it. It is not somebody else's package either, so neither a
  // fact nor silence is honest.
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': 'namespace Acme.Billing;' + NL + 'public class Invoice { }' + NL,
    'a.cs': 'using Acme;' + NL,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /using at line 1 names Acme/);
});

test('[2.23] a ProjectReference is a config-derived edge between project files', async () => {
  const repoRoot = makeRepo({
    'Core/Core.csproj': '<Project Sdk="Microsoft.NET.Sdk" />' + NL,
    'App/App.csproj': [
      '<Project Sdk="Microsoft.NET.Sdk">',
      '  <ItemGroup>',
      '    <ProjectReference Include="..\\Core\\Core.csproj" />',
      '    <!-- <ProjectReference Include="..\\Ghost\\Ghost.csproj" /> -->',
      '    <ProjectReference',
      '        Include="../Missing/Missing.csproj" />',
      '    <ProjectReference Include="$(RepoRoot)Core/Core.csproj" />',
      '  </ItemGroup>',
      '</Project>',
      '',
    ].join(NL),
  });
  const { facts, gaps, inventory } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(inventory, ['App/App.csproj', 'Core/Core.csproj']);
  assert.equal(facts.length, 1, 'the commented-out reference is prose');
  assert.deepEqual(
    { subject: facts[0].subject, object: facts[0].object, provenance: facts[0].provenance, location: facts[0].location },
    { subject: 'App/App.csproj', object: 'Core/Core.csproj', provenance: 'config-derived',
      location: { path: 'App/App.csproj', lines: [3, 3] } },
  );
  assert.equal(gaps.length, 2);
  const reasons = gaps.map((gap) => gap.reason).sort();
  assert.match(reasons.find((r) => r.includes('Missing')), /line 6 .*not in this repository/);
  assert.match(reasons.find((r) => r.includes('$(')), /line 7 .*MSBuild property/);
});

test('[2.23] a using inside a comment or a string is not a fact', async () => {
  const repoRoot = makeRepo({
    'a.cs': [
      '// using Ghost.One;',
      '/*',
      'using Ghost.Two;',
      '*/',
      'using System.IO;',
      'class A { string s = "using Ghost.Three;"; string v = @"C:\\dir\\"; char q = \'"\'; }',
      'namespace B { }',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:dotnet:System.IO']);
  assert.deepEqual(facts[0].location.lines, [5, 5], 'the line survives the blanking');
  // And a verbatim string ending in a backslash did not swallow the code after it.
  assert.deepEqual([...namespaceIndex(repoRoot, ['a.cs']).keys()], ['B']);
});

test('[2.23] stripNonCode keeps every newline', () => {
  const source = ['a', '// gone', '/* also', 'gone */', 'b "x // y"', '"""', 'raw', '"""', ''].join(NL);
  assert.equal(stripNonCode(source).split(NL).length, source.split(NL).length,
    'a blanking pass that loses a newline moves every citation after it');
});

test('[2.23] a CRLF checkout is read, not silently skipped', async () => {
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': ['namespace Acme.Billing;', 'class Invoice { }', ''].join(CRLF),
    'a.cs': ['using System;', 'using Acme.Billing;', ''].join(CRLF),
    'A.csproj': ['<Project>', '  <ItemGroup>', '    <ProjectReference Include="B.csproj" />',
      '  </ItemGroup>', '</Project>', ''].join(CRLF),
    'B.csproj': '<Project />' + CRLF,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['B.csproj', 'Billing/Invoice.cs', 'package:dotnet:System']);
  assert.deepEqual(facts.find((f) => f.object === 'Billing/Invoice.cs').location.lines, [2, 2]);
  assert.deepEqual(facts.find((f) => f.object === 'B.csproj').location.lines, [3, 3]);
});

test('[2.23] a repository with no C# reports nothing and inventories nothing', async () => {
  const repoRoot = makeRepo({ 'README.md': '# nothing here' + NL });
  const result = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.23] using statements and declarations in method bodies are not directives', async () => {
  const repoRoot = makeRepo({
    'a.cs': [
      'namespace A;',
      'class C {',
      '  void M() {',
      '    using (var s = Open()) { }',
      '    using var t = Open();',
      '    using Stream u = Open();',
      '  }',
      '}',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.deepEqual(gaps, []);
});

test('[2.23] a System polyfill does not turn `using System;` into a gap', async () => {
  // Nearly every project that targets an older framework declares this to get
  // records. It makes System a prefix of something this repository declares,
  // and that once made `using System;` a gap claiming System was ours.
  const repoRoot = makeRepo({
    'Polyfill.cs': [
      'namespace System.Runtime.CompilerServices',
      '{',
      '    internal static class IsExternalInit { }',
      '}',
      '',
    ].join(NL),
    'a.cs': 'using System;' + NL + 'using System.Runtime.CompilerServices;' + NL + 'namespace A;' + NL,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['Polyfill.cs', 'package:dotnet:System']);
});

test('[2.23] an empty repository reads nothing and reports nothing', async () => {
  const repoRoot = makeRepo({});
  const result = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.23] a ProjectReference that differs only in case is a gap that says so', async () => {
  // Windows would build it and Linux would not, and which one builds this
  // repository is not in it. Still a gap, but not one claiming the file is absent.
  const repoRoot = makeRepo({
    'Core/Core.csproj': '<Project />' + NL,
    'App/App.csproj': '<Project>' + NL + '  <ProjectReference Include="..\\core\\core.csproj" />' + NL
      + '</Project>' + NL,
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].reason, 'ProjectReference at line 2 names ..\\core\\core.csproj, which resolves to '
    + 'core/core.csproj and differs only in case from Core/Core.csproj');
});

test('[2.23] a using inside a namespace resolves against the enclosing namespaces first', async () => {
  // C# binds the first identifier innermost-first, then outward, then at the
  // top level. Read as a top-level name, `using Billing;` here would be a
  // package called Billing -- this repository depending on a copy of itself.
  const repoRoot = makeRepo({
    'Billing/Invoice.cs': 'namespace Acme.Billing;' + NL + 'public class Invoice { }' + NL,
    'Block.cs': [
      'namespace Acme',
      '{',
      '    using Billing;',
      '    using Newtonsoft.Json;',
      '    class Block { }',
      '}',
      '',
    ].join(NL),
    'Nested.cs': [
      'namespace Acme.App',
      '{',
      '    using Billing;',
      '    class Nested { }',
      '}',
      '',
    ].join(NL),
    'FileScoped.cs': [
      'using System;',
      'namespace Acme.Tools;',
      'using Billing;',
      'using global::Billing;',
      'class Tool { }',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(csharpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  const of = (subject) => facts.filter((fact) => fact.subject === subject)
    .map((fact) => `${fact.location.lines[0]}:${fact.object}`).sort();
  assert.deepEqual(of('Block.cs'), ['3:Billing/Invoice.cs', '4:package:Newtonsoft.Json']);
  assert.deepEqual(of('Nested.cs'), ['3:Billing/Invoice.cs'], 'outward from Acme.App to Acme');
  // `global::` opts out of the enclosing namespaces, so it is the top-level
  // Billing, which nobody here declares.
  assert.deepEqual(of('FileScoped.cs'),
    ['1:package:dotnet:System', '3:Billing/Invoice.cs', '4:package:Billing']);
});
