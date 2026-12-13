// The Ruby require adapter (row 2.25).
//
// Same two halves as every other adapter test: the facts it must find, and the
// Gap it must record where analysis honestly stops.
//
// Ruby has two lookups, and the test keeps them apart. `require_relative` is
// relative to the file that says it, which the source states. `require` walks
// $LOAD_PATH, which is runtime state -- so it is resolved only against the
// directories the repository itself names (`lib`, and a gemspec's
// require_paths), and a name found nowhere in the repository is a package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rubyAdapter, loadPaths, stripComments } from '../../scanner/src/adapters/ruby.mjs';
import { runAdapter } from '../../scanner/src/adapter.mjs';
import { classifyTarget } from '../../model/src/derive.mjs';

const REVISION = 'e'.repeat(40);
const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

/** A throwaway git repository. git, because the walk asks it what to ignore. */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-ruby-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return root;
}

const scan = (repoRoot) => runAdapter(rubyAdapter, { repoRoot, revision: REVISION });
const objects = (facts) => facts.map((fact) => fact.object);

test('[2.25] require_relative resolves against the file, require against the load path', async () => {
  const repoRoot = makeRepo({
    'app/controllers/users_controller.rb': [
      "require_relative '../models/user'",
      "require_relative '../models/missing'",
      "require 'acme/client'",
      "require 'json'",
      '',
    ].join(NL),
    'app/models/user.rb': 'class User; end' + NL,
    'lib/acme/client.rb': 'module Acme; end' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(objects(facts), ['app/models/user.rb', 'lib/acme/client.rb', 'package:json']);
  const edge = facts[0];
  assert.equal(edge.subject, 'app/controllers/users_controller.rb');
  assert.equal(edge.predicate, 'depends-on');
  assert.equal(edge.provenance, 'statically-derived');
  assert.deepEqual(edge.location, { path: 'app/controllers/users_controller.rb', lines: [1, 1] });
  assert.deepEqual(facts[1].location.lines, [3, 3]);

  // A relative require that lands on nothing is a Gap at its own line, never
  // an edge to a file that is not there.
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.equal(gaps[0].path, 'app/controllers/users_controller.rb');
  assert.match(gaps[0].reason, /^require_relative at line 2 names "\.\.\/models\/missing", which /);
  assert.equal(classifyTarget('package:json').kind, 'external-package');
});

test('[2.25] a require that names no repository file is a package, by its top segment', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require 'net/http'", "require 'active_support/core_ext/hash'", "require 'rails'", ''].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:net', 'package:active_support', 'package:rails']);
});

test('[2.25] the .rb suffix may be written or left off, and parentheses too', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      "require_relative 'b.rb'",
      "require_relative('b')",
      'require_relative "b"',
      "require('acme/c.rb')",
      "require 'acme/c' if defined?(Acme)",
      "require 'acme/c' unless ENV['X']",
      '',
    ].join(NL),
    'lib/b.rb': '' + NL,
    'lib/acme/c.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['lib/b.rb', 'lib/b.rb', 'lib/b.rb', 'lib/acme/c.rb', 'lib/acme/c.rb', 'lib/acme/c.rb']);
  assert.deepEqual(facts.map((fact) => fact.location.lines[0]), [1, 2, 3, 4, 5, 6]);
});

test('[2.25] File.expand_path with __dir__ or __FILE__ is deterministic, and resolves', async () => {
  // `__FILE__` is the file itself, so `'../x'` against it is the file's own
  // directory plus x. `__dir__` is the directory, so `'x'` is beside it.
  const repoRoot = makeRepo({
    'bin/tool': '' + NL,
    'bin/run.rb': [
      "require File.expand_path('../helper', __FILE__)",
      "require File.expand_path('helper', __dir__)",
      'require File.expand_path("../lib/acme", __dir__)',
      "require File.expand_path('helper', File.dirname(__FILE__))",
      "require(File.expand_path('../../lib/acme', __FILE__))",
      '',
    ].join(NL),
    'bin/helper.rb': '' + NL,
    'lib/acme.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['bin/helper.rb', 'bin/helper.rb', 'lib/acme.rb', 'bin/helper.rb', 'lib/acme.rb']);
});

test('[2.25] a computed require is a Gap, never a guess', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      'require some_var',
      'require "acme/#{name}"',
      "require File.expand_path('x', base)",
      "require 'acme/' + name",
      'require_relative path',
      '',
    ].join(NL),
    'lib/acme/x.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 5, JSON.stringify(gaps));
  gaps.forEach((gap, index) => {
    assert.match(gap.reason, /computed require/);
    assert.match(gap.reason, new RegExp(`at line ${index + 1} `));
  });
});

test('[2.25] a require found in two load-path directories is a Gap naming both', async () => {
  const repoRoot = makeRepo({
    'gems/one/one.gemspec': 'Gem::Specification.new { |s| s.name = "one" }' + NL,
    'gems/two/two.gemspec': 'Gem::Specification.new { |s| s.require_paths = ["src"] }' + NL,
    'gems/one/lib/shared.rb': '' + NL,
    'gems/two/src/shared.rb': '' + NL,
    'app.rb': "require 'shared'" + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /gems\/one\/lib\/shared\.rb/);
  assert.match(gaps[0].reason, /gems\/two\/src\/shared\.rb/);
});

test('[2.25] a require naming a repository file off the load path is a Gap, not a package', async () => {
  // RSpec puts spec/ on the load path at run time; nothing in the repository
  // says so. Calling `spec_helper` a published package would be the guess.
  const repoRoot = makeRepo({
    'spec/spec_helper.rb': '' + NL,
    'spec/a_spec.rb': "require 'spec_helper'" + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /spec\/spec_helper\.rb/);
});

test('[2.25] require relative to the working directory, or climbing out, is a Gap', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require './lib/b'", "require_relative '../../outside'", "require '/etc/x'", ''].join(NL),
    'lib/b.rb': '' + NL,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(facts, []);
  assert.equal(gaps.length, 3, JSON.stringify(gaps));
  assert.match(gaps[0].reason, /working directory/);
  assert.match(gaps[1].reason, /climbs above the repository root/);
});

test('[2.25] loadPaths gives lib and every gemspec require_paths literal', () => {
  const repoRoot = makeRepo({
    'acme.gemspec': [
      'Gem::Specification.new do |spec|',
      "  # spec.require_paths = ['commented']",
      "  spec.require_paths = ['lib', \"ext/acme\"]",
      '  spec.require_paths << "more"',
      '  spec.require_paths += Dir["computed/*"]',
      'end',
      '',
    ].join(NL),
    'sub/sub.gemspec': 'Gem::Specification.new { |s| s.require_paths = %w[src ../shared] }' + NL,
    'plain/plain.gemspec': 'Gem::Specification.new { |s| s.name = "plain" }' + NL,
    'single/single.gemspec': "Gem::Specification.new { |s| s.require_path = 'code' }" + NL,
  });
  const files = ['acme.gemspec', 'sub/sub.gemspec', 'plain/plain.gemspec', 'single/single.gemspec'];
  assert.deepEqual(loadPaths(repoRoot, files),
    ['lib', 'ext/acme', 'more', 'sub/src', 'shared', 'plain/lib', 'single/code']);
  assert.deepEqual(loadPaths(repoRoot, []), ['lib']);
});

test('[2.25] .rb, .rake, Rakefile and Gemfile are inventoried', async () => {
  const repoRoot = makeRepo({
    'Rakefile': "require 'rake/testtask'" + NL,
    'Gemfile': ["source 'https://rubygems.org'", "gem 'rails', require: false", ''].join(NL),
    'lib/tasks/db.rake': "require_relative '../acme'" + NL,
    'lib/acme.rb': '' + NL,
    'README.md': "require 'nothing'" + NL,
    'acme.gemspec': "require 'nothing'" + NL,
  });
  const { facts, gaps, inventory } = await scan(repoRoot);
  assert.deepEqual(inventory, ['Gemfile', 'Rakefile', 'lib/acme.rb', 'lib/tasks/db.rake']);
  assert.deepEqual(gaps, []);
  assert.deepEqual(facts.map((fact) => `${fact.subject} -> ${fact.object}`).sort(),
    ['Rakefile -> package:rake', 'lib/tasks/db.rake -> lib/acme.rb']);
});

test('[2.25] a require inside a comment, =begin block, heredoc or string is not a fact', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': [
      "# require 'ghost1'",
      "x = 1 # require 'ghost2'",
      '=begin',
      "require 'ghost3'",
      '=end',
      'msg = "require \'ghost4\'"',
      "sql = <<~SQL",
      "  require 'ghost5'",
      'SQL',
      "other = <<-'EOS'.strip",
      "  require 'ghost6' # #{x}",
      '  EOS',
      "re = /require 'ghost7'/",
      "h = { require: 'ghost8' }",
      "obj.require 'ghost9'",
      "def require(name) = name",
      "s = %q(require 'ghost10')",
      "require 'real'",
      '',
    ].join(NL),
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['package:real']);
  assert.deepEqual(facts[0].location.lines, [18, 18], 'the line number survives the blanking');
});

test('[2.25] stripComments keeps every newline and every string', () => {
  const source = ['a # gone', '=begin', 'gone', '=end', 'b "keep # this"', "c = 'x' # gone too", ''].join(NL);
  const stripped = stripComments(source);
  assert.equal(stripped.split(NL).length, source.split(NL).length);
  assert.ok(stripped.includes('keep # this'), 'a hash inside a string literal is not a comment');
  assert.ok(!stripped.includes('gone'));
});

test('[2.25] a CRLF checkout is read, not silently skipped', async () => {
  const repoRoot = makeRepo({
    'lib/a.rb': ["require_relative 'b'", '=begin', "require 'ghost'", '=end', 'x = <<~T', "require 'ghost'", 'T', "require 'json'", ''].join(CRLF),
    'lib/b.rb': '' + CRLF,
  });
  const { facts, gaps } = await scan(repoRoot);
  assert.deepEqual(gaps, []);
  assert.deepEqual(objects(facts), ['lib/b.rb', 'package:json']);
  assert.deepEqual(facts[1].location.lines, [8, 8]);
});

test('[2.25] an empty repository reads nothing and reports nothing', async () => {
  const result = await scan(makeRepo({}));
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});

test('[2.25] a repository with no Ruby reads nothing and reports nothing', async () => {
  const result = await scan(makeRepo({ 'index.js': "require('json')" + NL }));
  assert.deepEqual(result, { facts: [], gaps: [], inventory: [] });
});
