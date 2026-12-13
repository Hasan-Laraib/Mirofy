// The PHP adapter (row 2.24).
//
// Same two halves as every other adapter test: the facts it must find, and the
// Gap it must record where analysis honestly stops. An adapter that only ever
// emits facts has not been shown to obey the rule.
//
// PHP states its resolution rule in the repository, which is what makes it
// readable without guessing: composer.json maps namespace prefixes to
// directories (PSR-4), and a `use` names a class by its fully qualified name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { phpAdapter, autoloadRoots, stripNonCode } from '../../scanner/src/adapters/php.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';

const REVISION = 'e'.repeat(40);
const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** A throwaway git repository. git, because the walk asks it what to ignore. */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-php-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return root;
}

const COMPOSER = JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } });

const objects = (facts) => facts.map((fact) => fact.object).sort();
const lineOf = (facts, object) => facts.find((fact) => fact.object === object)?.location.lines;

test('[2.24] a use resolves through the composer autoload map', async () => {
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    'src/Http/Kernel.php': ['<?php', 'namespace App\\Http;', '', 'class Kernel {}', ''].join(NL),
    'src/Models/User.php': ['<?php', 'namespace App\\Models;', 'class User {}', ''].join(NL),
    'src/Models/Post.php': ['<?php', 'namespace App\\Models;', 'class Post {}', ''].join(NL),
    'public/index.php': [
      '<?php',
      'use App\\Http\\Kernel;',
      'use App\\Models\\{User, Post};',
      'use Illuminate\\Support\\Str;',
      '',
      '$kernel = new Kernel();',
      '',
    ].join(NL),
  });
  const { facts, gaps, inventory } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts.filter((fact) => fact.subject === 'public/index.php')), [
    'package:Illuminate\\Support', // outside every autoload root: grouped at two segments
    'src/Http/Kernel.php',
    'src/Models/Post.php', // a grouped use is one fact per name
    'src/Models/User.php',
  ]);
  assert.deepEqual(lineOf(facts, 'src/Http/Kernel.php'), [2, 2]);
  assert.deepEqual(lineOf(facts, 'src/Models/Post.php'), [3, 3]);
  assert.deepEqual(lineOf(facts, 'package:Illuminate\\Support'), [4, 4]);
  assert.ok(inventory.includes('composer.json'), 'the autoload map was read, so it is counted');
  for (const fact of facts) assert.equal(fact.provenance, 'statically-derived');
});

test('[2.24] a use inside an autoload root whose file is missing is a Gap', async () => {
  // The prefix says this repository owns App\Http\Missing. Recording it as a
  // dependency on some published package would be the guess this refuses.
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    'src/Http/Kernel.php': ['<?php', 'namespace App\\Http;', 'class Kernel {}', ''].join(NL),
    'index.php': ['<?php', '', 'use App\\Http\\Missing;', ''].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].path, 'index.php');
  assert.match(gaps[0].reason, /^use at line 3 names App\\Http\\Missing, /);
  assert.match(gaps[0].reason, /src\/Http\/Missing\.php/);
});

test('[2.24] autoloadRoots reads psr-4 from autoload and autoload-dev, arrays included, longest first', () => {
  const repoRoot = makeRepo({
    'composer.json': JSON.stringify({
      autoload: { 'psr-4': { 'App\\': 'src/', 'App\\Domain\\': ['domain/', 'legacy/domain'] } },
      'autoload-dev': { 'psr-4': { 'Tests\\': 'tests/' } },
    }),
    'packages/lib/composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Lib\\': 'src' } } }),
  });
  const roots = autoloadRoots(repoRoot, ['composer.json', 'packages/lib/composer.json']);
  assert.deepEqual(roots, [
    { prefix: 'App\\Domain\\', dir: 'domain', manifest: 'composer.json' },
    { prefix: 'App\\Domain\\', dir: 'legacy/domain', manifest: 'composer.json' },
    { prefix: 'Tests\\', dir: 'tests', manifest: 'composer.json' },
    { prefix: 'App\\', dir: 'src', manifest: 'composer.json' },
    // relative to its own composer.json
    { prefix: 'Lib\\', dir: 'packages/lib/src', manifest: 'packages/lib/composer.json' },
  ]);
});

test('[2.24] require and include with a literal path are facts; a computed one is a Gap', async () => {
  const repoRoot = makeRepo({
    'src/boot.php': [
      '<?php',
      "require __DIR__ . '/helpers.php';",
      "require_once 'lib/x.php';",
      'require $path;',
      "include_once(__DIR__ . '/../config/app.php');",
      "include 'nowhere.php';",
      '',
    ].join(NL),
    'src/helpers.php': '<?php' + NL,
    'lib/x.php': '<?php' + NL, // not beside src/boot.php, so found at the root
    'config/app.php': '<?php' + NL + 'return [];' + NL,
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(objects(facts), ['config/app.php', 'lib/x.php', 'src/helpers.php']);
  assert.deepEqual(lineOf(facts, 'src/helpers.php'), [2, 2]);
  assert.deepEqual(lineOf(facts, 'lib/x.php'), [3, 3]);
  assert.deepEqual(gaps.map((gap) => gap.reason.split(':')[0].split(',')[0]).sort(), [
    'include at line 6 names "nowhere.php"',
    'require at line 4 is a computed include ($path)',
  ]);
  assert.ok(gaps.some((gap) => /computed include/.test(gap.reason)));
});

test('[2.24] a bare include path is looked for beside the file before the repository root', async () => {
  const repoRoot = makeRepo({
    'app/a.php': ['<?php', "require 'x.php';", ''].join(NL),
    'app/x.php': '<?php' + NL,
    'x.php': '<?php' + NL,
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.filter((f) => f.subject === 'app/a.php').map((f) => f.object), ['app/x.php']);
});

test('[2.24] use function and use const are parsed, and a leading backslash is dropped', async () => {
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    'src/functions.php': [
      '<?php',
      'namespace App\\Support;',
      'function slugify($s) { return $s; }',
      "const VERSION = '1';",
      '',
    ].join(NL),
    'src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'index.php': [
      '<?php',
      'use function App\\Support\\slugify;',
      'use const App\\Support\\VERSION;',
      'use \\App\\Thing;',
      'use function strlen;',
      'use DateTime;',
      'use function GuzzleHttp\\Promise\\all;',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  const fromIndex = facts.filter((fact) => fact.subject === 'index.php');
  assert.deepEqual(objects(fromIndex), [
    'package:GuzzleHttp\\Promise',
    'package:php:DateTime', // unqualified and declared nowhere here: the language's own
    'package:php:strlen',
    'src/Thing.php',
    'src/functions.php',
    'src/functions.php',
  ]);
  assert.deepEqual(fromIndex.filter((f) => f.object === 'src/functions.php').map((f) => f.location.lines[0]), [2, 3]);
  assert.deepEqual(lineOf(fromIndex, 'src/Thing.php'), [4, 4]);
});

test('[2.24] a use or include inside a comment is not a fact', async () => {
  const repoRoot = makeRepo({
    'index.php': [
      '<?php',
      "// use Ghost\\One\\A; include 'ghost-slash.php';",
      "# use Ghost\\Two\\B; require 'ghost-hash.php';",
      '/*',
      'use Ghost\\Three\\C;',
      "require 'ghost.php';",
      '*/',
      '#[Attribute] final class Marker {}', // an attribute, not a comment
      'use Real\\Lib\\Thing;',
      "$url = 'http://example.com/#not-a-comment'; // use Ghost\\Four\\D;",
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:Real\\Lib'],
    'only the real use survives; the commented ones are prose');
  assert.deepEqual(facts[0].location.lines, [9, 9], 'and the line number survives the blanking');
});

test('[2.24] heredoc and nowdoc contents are not parsed', async () => {
  const repoRoot = makeRepo({
    'index.php': [
      '<?php',
      '$a = <<<EOT',
      'use Ghost\\Heredoc\\A;',
      "require 'ghost.php';",
      'EOT;',
      "$b = <<<'RAW'",
      'use Ghost\\Nowdoc\\B;',
      '  RAW;',
      'use Real\\Lib\\Thing;',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:Real\\Lib']);
  assert.deepEqual(facts[0].location.lines, [9, 9]);
});

test('[2.24] stripNonCode keeps every newline and keeps string contents', () => {
  const source = ['<?php', '// gone', '/* also', 'gone */', "$s = 'keep // this';", ''].join(NL);
  const stripped = stripNonCode(source);
  assert.equal(stripped.split(NL).length, source.split(NL).length,
    'a blanking pass that loses a newline moves every citation after it');
  assert.ok(stripped.includes('keep // this'), 'a double slash inside a string literal is not a comment');
  assert.ok(!stripped.includes('gone'));
});

test('[2.24] a trait use inside a class and a closure use are not imports', async () => {
  const repoRoot = makeRepo({
    'index.php': [
      '<?php',
      'namespace App;',
      'use Real\\Lib\\Thing;',
      'class A {',
      '    use SomeTrait;',
      '    public function f($x) { return function () use ($x) { return $x; }; }',
      '}',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:Real\\Lib']);
});

test('[2.24] a CRLF checkout is read, not silently skipped', async () => {
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    'src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(CRLF),
    'index.php': [
      '<?php',
      '',
      'use App\\Thing;',
      "require __DIR__ . '/src/Thing.php';",
      '$s = <<<EOT',
      'use Ghost\\Heredoc\\A;',
      'EOT;',
      'use Real\\Lib\\Other;',
      '',
    ].join(CRLF),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => [fact.object, fact.location.lines[0]]).sort(), [
    ['package:Real\\Lib', 8],
    ['src/Thing.php', 3],
    ['src/Thing.php', 4],
  ]);
});

test('[2.24] an empty repository reads nothing and reports nothing', async () => {
  const repoRoot = makeRepo({});
  const { facts, gaps, inventory } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.deepEqual(gaps, []);
  assert.deepEqual(inventory, []);
});

test('[2.24] a malformed composer.json is a Gap, not a silent empty map', async () => {
  const repoRoot = makeRepo({
    'composer.json': '{ "autoload": ',
    'index.php': ['<?php', 'use Real\\Lib\\Thing;', ''].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts.map((fact) => fact.object), ['package:Real\\Lib']);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].path, 'composer.json');
});

test('[2.24] a namespace this repository declares, with no declaration of the name, is a Gap', async () => {
  // No composer.json: the declarations are the only statement of what is here.
  const repoRoot = makeRepo({
    'lib/Store.php': ['<?php', 'namespace Acme\\Store;', 'final class Store {}', ''].join(NL),
    'index.php': ['<?php', 'use Acme\\Store\\Store;', 'use Acme\\Store\\Generated;', ''].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts.map((fact) => fact.object), ['lib/Store.php'], 'found by its declaration');
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /^use at line 3 names Acme\\Store\\Generated, /);
});

test('[2.24] inline HTML outside the PHP tags is not parsed', async () => {
  const repoRoot = makeRepo({
    'view.php': [
      '<p>use Ghost\\Html\\A; require "ghost.php";</p>',
      '<?php use Real\\Lib\\Thing; ?>',
      '<p># not a comment, and use Ghost\\Html\\B;</p>',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => fact.object), ['package:Real\\Lib']);
  assert.deepEqual(facts[0].location.lines, [2, 2]);
});

test('[2.24] a committed _ide_helper.php neither becomes an edge nor makes Illuminate ours', async () => {
  // laravel-ide-helper writes stubs for the framework's facades into the
  // application repository. No autoload entry covers the file, so Composer
  // never loads it: the class that runs is the vendor's. Treating the stub as
  // this repository's drew edges into it and made every Illuminate import a gap.
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    '_ide_helper.php': [
      '<?php',
      'namespace Illuminate\\Support\\Facades {',
      '    class Route {}',
      '    class Cache {}',
      '    class DB {}',
      '}',
      'namespace {',
      '    class Route extends \\Illuminate\\Support\\Facades\\Route {}',
      '}',
      '',
    ].join(NL),
    'src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'routes/web.php': [
      '<?php',
      'use Illuminate\\Support\\Facades\\Route;',
      'use Illuminate\\Support\\Str;',
      'use Illuminate\\Http\\Request;',
      'use App\\Thing;',
      'use Illuminate\\Support\\Facades\\Cache;',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(objects(facts.filter((fact) => fact.subject === 'routes/web.php')), [
    'package:Illuminate\\Http',
    'package:Illuminate\\Support', // Route, declared by the stub and still the vendor's
    'package:Illuminate\\Support', // Str
    'package:Illuminate\\Support', // Cache, declared by the stub too
    'src/Thing.php',
  ]);
  assert.ok(!facts.some((fact) => fact.object === '_ide_helper.php'), 'a stub is never an edge');
  assert.deepEqual(gaps, [], 'and no gap flood for the framework');
});

test('[2.24] a declaration a classmap entry covers, outside the PSR-4 map, is a Gap naming the entry', async () => {
  // Composer would load it through the classmap, which this adapter does not
  // resolve. Calling it external would be wrong; drawing it would be a guess.
  const repoRoot = makeRepo({
    'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' }, classmap: ['legacy/'] } }),
    'legacy/Old.php': ['<?php', 'namespace Legacy;', 'class Old {}', ''].join(NL),
    'index.php': ['<?php', 'use Legacy\\Old;', ''].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /^use at line 2 names Legacy\\Old, which is declared here in legacy\/Old\.php, but outside the autoload map: composer\.json autoload classmap entry "legacy\/" loads it/);
});

test('[2.24] __DIR__ needs its slash; dirname(__FILE__) and dirname(__DIR__) are read', async () => {
  const repoRoot = makeRepo({
    'composer.json': JSON.stringify({ config: { 'vendor-dir': 'deps' } }),
    'app/boot.php': [
      '<?php',
      "require __DIR__ . 'x.php';", // PHP makes this `<dir>x.php`, not `<dir>/x.php`
      "require dirname(__FILE__) . '/x.php';",
      "require_once dirname(__DIR__) . '/lib/y.php';",
      "require __DIR__ . '/../deps/autoload.php';",
      "require dirname(__FILE__, 2) . '/lib/y.php';",
      '',
    ].join(NL),
    'app/x.php': '<?php' + NL,
    'lib/y.php': '<?php' + NL,
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(facts.map((fact) => [fact.object, fact.location.lines[0]]), [
    ['app/x.php', 3],
    ['lib/y.php', 4],
    // generated by `composer install`: counted as Composer, not a missing file
    ['package:php:composer-autoload', 5],
  ]);
  assert.equal(gaps.length, 2);
  assert.match(gaps[0].reason, /^require at line 2 names "x\.php", which is joined to __DIR__ without a separating \//);
  assert.match(gaps[1].reason, /^require at line 6 is a computed include/);
});

test('[2.24] the default vendor/autoload.php is Composer, required either way', async () => {
  const repoRoot = makeRepo({
    'composer.json': COMPOSER,
    'public/index.php': ['<?php', "require __DIR__.'/../vendor/autoload.php';", ''].join(NL),
    'cli.php': ['<?php', "require 'vendor/autoload.php';", ''].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:php:composer-autoload', 'package:php:composer-autoload']);
});

test('[2.24] one composer.json takes its first directory; two composer.json files are a Gap', async () => {
  const one = makeRepo({
    'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': ['src/', 'lib/'] } } }),
    'src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'lib/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'index.php': ['<?php', 'use App\\Thing;', ''].join(NL),
  });
  const first = await runAdapter(phpAdapter, { repoRoot: one, revision: REVISION });
  assert.deepEqual(first.gaps, []);
  assert.deepEqual(first.facts.map((fact) => fact.object), ['src/Thing.php'], 'declaration order, as Composer');

  const two = makeRepo({
    'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }),
    'pkg/composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }),
    'src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'pkg/src/Thing.php': ['<?php', 'namespace App;', 'class Thing {}', ''].join(NL),
    'index.php': ['<?php', 'use App\\Thing;', ''].join(NL),
  });
  const both = await runAdapter(phpAdapter, { repoRoot: two, revision: REVISION });
  assert.deepEqual(both.facts, []);
  assert.equal(both.gaps.length, 1);
  assert.match(both.gaps[0].reason, /^use at line 2 names App\\Thing, which autoload prefix App\\ maps to a file in more than one composer\.json/);
});

test('[2.24] a use inside a braced namespace, and one after a class closes, are imports', async () => {
  const repoRoot = makeRepo({
    'index.php': [
      '<?php',
      'namespace A {',
      '    use B\\C\\D;',
      '    class K { use SomeTrait; }',
      '    use E\\F\\G;',
      '}',
      'namespace {',
      '    use H\\I\\J;',
      '}',
      '',
    ].join(NL),
  });
  const { facts, gaps } = await runAdapter(phpAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => [fact.object, fact.location.lines[0]]), [
    ['package:B\\C', 3],
    ['package:E\\F', 5], // after the class's `}`, at namespace level again
    ['package:H\\I', 8],
  ]);
});
