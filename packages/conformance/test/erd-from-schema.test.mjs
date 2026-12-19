// Row 1.26. An ERD read from a repository's database schema.
//
// `mirofy erd <repo>` replays SQL migrations in path order (Postgres, MySQL
// and SQLite syntax) or reads schema.prisma, and draws the tables, columns and
// foreign keys it finds. The promise is the one every reader here makes:
// nothing is guessed. A relationship exists only where a key is declared, and
// its cardinality comes only from keys (a foreign key is many-to-one; one that
// is also UNIQUE or the whole primary key is one-to-one; a nullable one is
// optional at the parent end). A `user_id` with no REFERENCES is not an edge.
// Anything not understood -- a view, a trigger, a DO block, an ALTER on a
// table nothing created -- is a Gap at its line, never a table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { coreRoot } from '../src/render.mjs';
import { orderMigrations, repositoryErd, sqlStatements } from '../../core/renderers/erd/repository-erd.mjs';

const mirofy = path.join(coreRoot, 'bin/mirofy.mjs');
const renderer = path.join(coreRoot, 'renderers/erd/render-erd.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-erd-schema-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function write(root, file, content) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

function gitRepo(repo, origin = 'git@github.com:acme/shop.git') {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  if (origin) git('remote', 'add', 'origin', origin);
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  return git('rev-parse', 'HEAD');
}

/** An ERD document from in-memory files, as the CLI builds one. */
function build(files, options = {}) {
  const read = (file) => (Object.hasOwn(files, file) ? files[file] : null);
  return repositoryErd(Object.keys(files).sort(), { name: 'fixture', read, ...options });
}

/** The 1-based line of the first line containing `needle`. */
function lineOf(text, needle, from = 0) {
  const at = text.indexOf(needle, from);
  assert.notEqual(at, -1, `fixture has no "${needle}"`);
  return text.slice(0, at).split('\n').length;
}

/** "child -> parent cardinality" for every relationship, sorted. */
function edges(document) {
  const label = new Map(document.entities.map((e) => [e.id, e.label]));
  return document.relationships.map((r) => `${label.get(r.from)} -> ${label.get(r.to)} ${r.cardinality}`).sort();
}

const entity = (document, label) => document.entities.find((e) => e.label === label);
const column = (document, table, name) => entity(document, table)?.columns.find((c) => c.name === name);

function renderDocument(document, name) {
  const input = path.join(tmp, `${name}.json`);
  const output = path.join(tmp, `${name}.html`);
  fs.writeFileSync(input, JSON.stringify(document));
  const result = spawnSync(process.execPath, [renderer, input, output], {
    encoding: 'utf8', env: { ...process.env, MIROFY_DIAGNOSTIC_FORMAT: 'json' }, timeout: 60000,
  });
  return { ...result, html: result.status === 0 ? fs.readFileSync(output, 'utf8') : '' };
}

// ---------------------------------------------------------------------------
// Fixtures: one schema written in three dialects' quoting, over four files.
// ---------------------------------------------------------------------------
const PG_INIT = [
  '-- Postgres. A table in a comment is not one: CREATE TABLE ghost (id int);',
  '/* CREATE TABLE ghost2 (id int); */',
  'CREATE TABLE "users" (',
  '  id bigserial PRIMARY KEY,',
  '  email text NOT NULL UNIQUE,',
  '  "display name" varchar(80),',
  "  bio text DEFAULT 'it''s; CREATE TABLE fake (x int)'",
  ');',
  'CREATE TABLE IF NOT EXISTS public.orgs (',
  '  id uuid NOT NULL,',
  '  name text NOT NULL,',
  '  CONSTRAINT orgs_pkey PRIMARY KEY (id)',
  ');',
  'CREATE TABLE IF NOT EXISTS orgs (id int);',
  'CREATE TABLE memberships (',
  '  user_id bigint NOT NULL REFERENCES users(id) ON DELETE SET NULL,',
  '  org_id uuid NOT NULL,',
  '  role text,',
  '  PRIMARY KEY (user_id, org_id),',
  '  CONSTRAINT memberships_org_fk FOREIGN KEY (org_id) REFERENCES orgs (id)',
  ');',
  "INSERT INTO users (email) VALUES ('a@b.c');",
  'CREATE VIEW active_users AS SELECT * FROM users;',
  "DO $$ BEGIN EXECUTE 'CREATE TABLE dyn (id int)'; END $$;",
  'CREATE FUNCTION touch() RETURNS trigger AS $body$ BEGIN NEW.x = now(); RETURN NEW; END; $body$ LANGUAGE plpgsql;',
  'ALTER TABLE accounts ADD COLUMN plan text;',
  '',
].join('\n');

const PG_SECOND = [
  'CREATE TABLE profiles (',
  '  id bigint PRIMARY KEY REFERENCES users (id),',
  '  avatar text',
  ');',
  'CREATE TABLE sessions (',
  '  id bigint PRIMARY KEY,',
  '  user_id bigint',
  ');',
  'CREATE TABLE invites (id int PRIMARY KEY, org_id uuid);',
  'ALTER TABLE invites ADD COLUMN invited_by bigint;',
  'ALTER TABLE invites ADD CONSTRAINT invites_by_fk FOREIGN KEY (invited_by) REFERENCES users (id);',
  'ALTER TABLE invites ADD CONSTRAINT invites_org_fk FOREIGN KEY (org_id) REFERENCES orgs (id);',
  'ALTER TABLE invites DROP CONSTRAINT invites_org_fk;',
  'ALTER TABLE users RENAME COLUMN "display name" TO display_name;',
  'ALTER TABLE orgs RENAME TO organizations;',
  'CREATE TABLE teams (id serial PRIMARY KEY, organization_id uuid UNIQUE REFERENCES organizations);',
  'ALTER TABLE users ADD COLUMN legacy int;',
  'ALTER TABLE users DROP COLUMN legacy;',
  'CREATE TABLE scratch (id int PRIMARY KEY, user_id bigint REFERENCES users(id));',
  'DROP TABLE scratch;',
  '',
].join('\n');

const MYSQL = [
  'CREATE TABLE `orders` (',
  '  `id` INT NOT NULL AUTO_INCREMENT,',
  '  `user_id` BIGINT NOT NULL,',
  "  `note` VARCHAR(255) DEFAULT NULL COMMENT 'free; text',",
  '  PRIMARY KEY (`id`),',
  '  KEY `idx_user` (`user_id`),',
  '  CONSTRAINT `orders_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE',
  ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
  '# a MySQL line comment',
  'DELIMITER //',
  "CREATE TRIGGER orders_bi BEFORE INSERT ON orders FOR EACH ROW BEGIN SET NEW.note = 'x;y'; END//",
  'DELIMITER ;',
  'ALTER TABLE `orders` ADD COLUMN `shipped_at` DATETIME NULL, MODIFY COLUMN `note` TEXT;',
  '',
].join('\n');

const SQLITE = [
  'CREATE TABLE [line items] (',
  '  [id] INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  [order id] INTEGER NOT NULL REFERENCES orders(id),',
  '  qty INTEGER',
  ');',
  "CREATE TRIGGER li_ai AFTER INSERT ON [line items] BEGIN UPDATE orders SET note = 'x' WHERE id = NEW.[order id]; END;",
  'CREATE UNIQUE INDEX li_order ON [line items] ([order id]);',
  '',
].join('\n');

const SQL_FILES = {
  'db/migrations/001_init.sql': PG_INIT,
  'db/migrations/002_more.sql': PG_SECOND,
  'db/migrations/003_mysql.sql': MYSQL,
  'db/migrations/004_sqlite.sql': SQLITE,
};

test('erd: SQL migrations replay every statement kind, in three dialects, and nothing is guessed', () => {
  const { document } = build(SQL_FILES);
  const labels = document.entities.map((e) => e.label).sort();
  assert.deepEqual(labels, ['invites', 'line items', 'memberships', 'orders', 'organizations', 'profiles', 'sessions', 'teams', 'users'],
    'comments, strings, a view, dynamic SQL, an undeclared ALTER and a dropped table declare nothing');

  // Columns, types, nullability, keys.
  assert.deepEqual(column(document, 'users', 'id'), { name: 'id', type: 'bigserial', pk: true });
  assert.deepEqual(column(document, 'users', 'email'), { name: 'email', type: 'text', unique: true });
  assert.deepEqual(column(document, 'users', 'display_name'), { name: 'display_name', type: 'varchar(80)', nullable: true },
    'RENAME COLUMN renames, and a quoted name with a space survives the lexer');
  assert.equal(column(document, 'users', 'legacy'), undefined, 'DROP COLUMN drops');
  assert.deepEqual(entity(document, 'users').columns.map((c) => c.name), ['id', 'email', 'display_name', 'bio']);
  assert.deepEqual(column(document, 'memberships', 'user_id'), { name: 'user_id', type: 'bigint', pk: true, fk: { entity: entity(document, 'users').id, column: 'id' } },
    'ON DELETE SET NULL does not make a NOT NULL column nullable');
  assert.deepEqual(column(document, 'orders', 'note'), { name: 'note', type: 'TEXT', nullable: true }, 'MODIFY COLUMN redefines');
  assert.deepEqual(column(document, 'orders', 'shipped_at'), { name: 'shipped_at', type: 'DATETIME', nullable: true });
  assert.deepEqual(column(document, 'line items', 'order id').fk, { entity: entity(document, 'orders').id, column: 'id' });
  assert.equal(column(document, 'line items', 'order id').unique, true, 'a unique index makes a column unique');
  assert.equal(column(document, 'teams', 'organization_id').fk.column, 'id', 'REFERENCES with no column names the primary key');

  // Cardinality comes only from keys.
  assert.deepEqual(edges(document), [
    'invites -> users N:1',
    'line items -> orders 1:1',
    'memberships -> organizations N:1',
    'memberships -> users N:1',
    'orders -> users N:1',
    'profiles -> users 1:1',
    'teams -> organizations 1:1',
  ]);
  for (const r of document.relationships) assert.equal(r.provenance, 'statically-derived');
  assert.equal(column(document, 'invites', 'invited_by').nullable, true, 'a nullable key: the parent end is zero-or-one');
  assert.equal(column(document, 'sessions', 'user_id').fk, undefined, 'a user_id with no REFERENCES is not a key');
  assert.equal(column(document, 'invites', 'org_id').fk, undefined, 'DROP CONSTRAINT drops the key');

  const gaps = document.gaps.map((gap) => `${gap.kind} ${gap.path}`).sort();
  assert.deepEqual(gaps, [
    `undeclared-keys .`,
    `undeclared-table db/migrations/001_init.sql:${lineOf(PG_INIT, 'ALTER TABLE accounts')}`,
    `unparsed-statement db/migrations/001_init.sql:${lineOf(PG_INIT, 'CREATE FUNCTION')}`,
    `unparsed-statement db/migrations/001_init.sql:${lineOf(PG_INIT, 'CREATE VIEW')}`,
    `unparsed-statement db/migrations/001_init.sql:${lineOf(PG_INIT, 'DO $$')}`,
    `unparsed-statement db/migrations/003_mysql.sql:${lineOf(MYSQL, 'CREATE TRIGGER')}`,
    `unparsed-statement db/migrations/004_sqlite.sql:${lineOf(SQLITE, 'CREATE TRIGGER')}`,
  ].sort());
  const detail = Object.fromEntries(document.gaps.map((gap) => [`${gap.kind} ${gap.path}`, gap.detail]));
  assert.match(detail[`undeclared-table db/migrations/001_init.sql:${lineOf(PG_INIT, 'ALTER TABLE accounts')}`], /accounts/);
  assert.match(detail['undeclared-keys .'], /^2 columns look like keys but declare no foreign key/);
  assert.match(detail['undeclared-keys .'], /invites\.org_id/);
  assert.match(detail['undeclared-keys .'], /sessions\.user_id/);

  // The ERD renderer draws the result with no render error.
  const rendered = renderDocument(document, 'sql');
  assert.equal(rendered.status, 0, rendered.stderr);
  for (const r of document.relationships) assert.match(rendered.html, new RegExp(`data-edge-id="${r.id}"`));
  assert.match(rendered.html, /Not read/);
  assert.match(rendered.html, /columns look like keys but declare no foreign key/);
});

test('erd: the lexer reads comments, strings, dollar quotes and every identifier quoting', () => {
  const statements = sqlStatements([
    "SELECT 'a;b', \"c;d\", `e;f`, [g h], $x$ i;j $x$; -- k;l",
    '/* m;n */ SELECT 1;',
    'SELECT int[] FROM t',
  ].join('\n'));
  assert.equal(statements.length, 3);
  assert.deepEqual(statements.map((s) => s.line), [1, 2, 3]);
  assert.deepEqual(statements[0].tokens.map((t) => t.value), ['SELECT', 'a;b', ',', 'c;d', ',', 'e;f', ',', 'g h', ',', ' i;j ']);
  assert.deepEqual(statements[0].tokens.map((t) => t.kind), ['word', 'string', 'punct', 'ident', 'punct', 'ident', 'punct', 'ident', 'punct', 'string']);
  assert.deepEqual(statements[2].tokens.map((t) => t.value), ['SELECT', 'int', '[', ']', 'FROM', 't'], 'an array type is not a bracketed name');

  // An unterminated string is a gap at its line, not a schema swallowed whole.
  const { document } = build({ 'a.sql': "CREATE TABLE t (id int PRIMARY KEY);\nINSERT INTO t VALUES ('oops);\nCREATE TABLE u (id int);\n" });
  assert.deepEqual(document.entities.map((e) => e.label), ['t']);
  assert.deepEqual(document.gaps.map((gap) => `${gap.kind} ${gap.path}`), ['unparsed-statement a.sql:2']);
  assert.match(document.gaps[0].detail, /unterminated/);
});

test('erd: a column named key or index is a column, and a MySQL KEY or INDEX line is not', () => {
  const { document } = build({ 'kv.sql': 'CREATE TABLE kv (key varchar(10) NOT NULL, index int, value text, KEY idx_value (value(10)), INDEX (index), PRIMARY KEY (key));\n' });
  assert.deepEqual(entity(document, 'kv').columns, [
    { name: 'key', type: 'varchar(10)', pk: true },
    { name: 'index', type: 'int', nullable: true },
    { name: 'value', type: 'text', nullable: true },
  ]);
  assert.deepEqual(document.gaps, []);
});

test('erd: names match exactly first (unquoted folds to lower case), and a name two tables share by case alone is a gap', () => {
  const { document } = build({ 'a.sql': [
    'CREATE TABLE "Mixed" (id int PRIMARY KEY);',
    'CREATE TABLE mixed (id int PRIMARY KEY);',
    'CREATE TABLE child (id int PRIMARY KEY, m_id int REFERENCES Mixed (id), q_id int REFERENCES "Mixed" (id));',
    'CREATE TABLE "Abc" (id int PRIMARY KEY);',
    'CREATE TABLE "ABC" (id int PRIMARY KEY);',
    'CREATE TABLE other (id int PRIMARY KEY, a_id int REFERENCES abc (id));',
    'ALTER TABLE abc ADD COLUMN note text;',
    '',
  ].join('\n') });
  const id = (label) => entity(document, label).id;
  assert.equal(column(document, 'child', 'm_id').fk.entity, id('mixed'), 'unquoted Mixed is mixed, not "Mixed"');
  assert.equal(column(document, 'child', 'q_id').fk.entity, id('Mixed'));
  assert.equal(column(document, 'other', 'a_id').fk, undefined);
  assert.equal(entity(document, 'Abc').columns.length, 1, 'an ambiguous ALTER is applied to neither');
  const gaps = document.gaps.map((gap) => `${gap.kind} ${gap.path}`).sort();
  assert.deepEqual(gaps, ['ambiguous-name a.sql:7', 'fk-unresolved a.sql:6']);
  assert.match(document.gaps.find((gap) => gap.kind === 'fk-unresolved').detail, /matches 2 tables that differ only in case/);
  const rendered = renderDocument(document, 'case');
  assert.equal(rendered.status, 0, rendered.stderr);
});

test('erd: block comments nest', () => {
  const { document } = build({ 'a.sql': '/* outer /* inner */ CREATE TABLE ghost (id int); */\nCREATE TABLE real (id int);\n' });
  assert.deepEqual(document.entities.map((e) => e.label), ['real']);
  assert.deepEqual(document.gaps, []);
});

test('erd: Prisma @@map and @map draw database names, keep model names, and agree with SQL that uses them', () => {
  const { document } = build({
    'prisma/schema.prisma': [
      'model User {',
      '  id    Int    @id',
      '  posts Post[]',
      '  @@map("users")',
      '}',
      'model Post {',
      '  id       Int  @id',
      '  author   User @relation(fields: [authorId], references: [id])',
      '  authorId Int  @map("author_id")',
      '  @@map(name: "posts")',
      '}',
      '',
    ].join('\n'),
    'db/schema.sql': 'CREATE TABLE users (id int PRIMARY KEY);\nCREATE TABLE posts (id int PRIMARY KEY, author_id int REFERENCES users (id));\n',
  });
  assert.deepEqual(document.entities.map((e) => e.label).sort(), ['posts (Post)', 'users (User)']);
  assert.deepEqual(column(document, 'posts (Post)', 'author_id (authorId)').fk, { entity: entity(document, 'users (User)').id, column: 'id' });
  assert.deepEqual(edges(document), ['posts (Post) -> users (User) N:1']);
  assert.deepEqual(document.gaps, [], 'the SQL agrees once compared by database name');
  assert.match(document.meta.subtitle, /database names are drawn, with the Prisma model or field name in parentheses/);
});

test('erd: a one-line enum still declares its type, and a single column like a key reads in the singular', () => {
  const { document } = build({ 'schema.prisma': [
    'datasource db { provider = "postgresql" }',
    'enum Role { USER ADMIN }',
    'model User {',
    '  id     Int  @id',
    '  role   Role',
    '  teamId Int',
    '}',
    '',
  ].join('\n') });
  assert.equal(column(document, 'User', 'role').type, 'Role');
  assert.deepEqual(document.gaps.map((gap) => gap.kind).sort(), ['enum-not-drawn', 'undeclared-keys']);
  assert.match(document.gaps.find((gap) => gap.kind === 'undeclared-keys').detail, /^1 column looks like a key but declares no foreign key/);
});

test('erd: migrations run in order -- path order, Flyway by version -- and down migrations are not replayed', () => {
  assert.deepEqual(orderMigrations([
    'db/V10__c.sql', 'db/V2__b.sql', 'db/V1_1__a.sql', 'db/R__views.sql',
    'prisma/migrations/20240102_b/migration.sql', 'prisma/migrations/20240101_a/migration.sql',
    'm/002_y.sql', 'm/001_x.sql',
  ]), [
    'db/V1_1__a.sql', 'db/V2__b.sql', 'db/V10__c.sql', 'db/R__views.sql',
    'm/001_x.sql', 'm/002_y.sql',
    'prisma/migrations/20240101_a/migration.sql', 'prisma/migrations/20240102_b/migration.sql',
  ]);

  const { document } = build({
    'db/V1__init.sql': 'CREATE TABLE a (id int PRIMARY KEY);',
    'db/V2__b.sql': 'CREATE TABLE b (id int PRIMARY KEY, a_id int REFERENCES a);',
    'db/V10__rename.sql': 'ALTER TABLE b RENAME TO c;',
    'db/U10__rename.sql': 'ALTER TABLE c RENAME TO b;',
    'go/001_x.up.sql': 'CREATE TABLE d (id int);',
    'go/001_x.down.sql': 'DROP TABLE d;',
    'dbmate/001_e.sql': '-- migrate:up\nCREATE TABLE e (id int);\n\n-- migrate:down\nDROP TABLE e;\n',
  });
  assert.deepEqual(document.entities.map((e) => e.label).sort(), ['a', 'c', 'd', 'e']);
  assert.deepEqual(edges(document), ['c -> a N:1']);
  const skipped = document.gaps.filter((gap) => gap.kind === 'source-skipped').map((gap) => gap.path).sort();
  assert.deepEqual(skipped, ['db/U10__rename.sql', 'go/001_x.down.sql']);
});

test('erd: a rename followed by a key to the new name, and a drop that removes a table and its keys', () => {
  const { document } = build({
    '1.sql': [
      'CREATE TABLE customers (id int PRIMARY KEY);',
      'CREATE TABLE carts (id int PRIMARY KEY, customer_id int REFERENCES customers(id));',
      'ALTER TABLE customers RENAME TO clients;',
      'CREATE TABLE invoices (id int PRIMARY KEY, client_id int NOT NULL REFERENCES clients(id));',
      'CREATE TABLE temp_notes (id int PRIMARY KEY, invoice_id int REFERENCES invoices(id));',
      'DROP TABLE temp_notes;',
      'DROP TABLE carts CASCADE;',
    ].join('\n'),
  });
  assert.deepEqual(document.entities.map((e) => e.label).sort(), ['clients', 'invoices']);
  assert.deepEqual(edges(document), ['invoices -> clients N:1']);
  assert.equal(document.gaps.length, 0, JSON.stringify(document.gaps));

  // A key whose parent is dropped out from under it (SQLite and MySQL allow
  // it with key checks off) points at a name, and rebinds when a table of
  // that name comes back: the SQLite table-rebuild pattern.
  const rebuilt = build({
    'a.sql': [
      'CREATE TABLE "User" (id int PRIMARY KEY);',
      'CREATE TABLE "Post" (id int PRIMARY KEY, "authorId" int NOT NULL REFERENCES "User" (id));',
      'PRAGMA foreign_keys=OFF;',
      'CREATE TABLE "new_User" (id int PRIMARY KEY, name text);',
      'INSERT INTO "new_User" SELECT id, NULL FROM "User";',
      'DROP TABLE "User";',
      'ALTER TABLE "new_User" RENAME TO "User";',
      'PRAGMA foreign_keys=ON;',
    ].join('\n'),
  }).document;
  assert.deepEqual(edges(rebuilt), ['Post -> User N:1']);
  assert.deepEqual(entity(rebuilt, 'User').columns.map((c) => c.name), ['id', 'name']);

  // Left dangling, it is a gap, and no line is drawn.
  const dangling = build({ 'a.sql': 'CREATE TABLE p (id int PRIMARY KEY);\nCREATE TABLE c (id int, p_id int REFERENCES p);\nDROP TABLE p;\n' }).document;
  assert.deepEqual(dangling.relationships, []);
  assert.equal(column(dangling, 'c', 'p_id').fk, undefined);
  // One gap, not two: a key that was declared is not also "a column that looks like one".
  assert.deepEqual(dangling.gaps.map((gap) => `${gap.kind} ${gap.path}`), ['fk-unresolved a.sql:2']);
  assert.match(dangling.gaps[0].detail, /c\.p_id references p, which was dropped at a\.sql:3/);
});

test('erd: schema.prisma models, a composite key and optional relations', () => {
  const SCHEMA = [
    '// A model in a comment is not one: model Ghost { id Int @id }',
    'generator client {',
    '  provider = "prisma-client-js"',
    '}',
    'datasource db {',
    '  provider = "postgresql"',
    '  url      = env("DATABASE_URL")',
    '}',
    'enum Role {',
    '  USER',
    '  ADMIN',
    '}',
    'model User {',
    '  id          Int          @id @default(autoincrement())',
    '  email       String       @unique',
    '  role        Role         @default(USER)',
    '  note        String?      @default("// not a comment")',
    '  tags        String[]',
    '  tenantId    Int',
    '  posts       Post[]',
    '  profile     Profile?',
    '  enrollments Enrollment[]',
    '}',
    '/// Doc comments are comments.',
    'model Profile {',
    '  id     Int     @id @default(autoincrement())',
    '  bio    String?',
    '  user   User    @relation(fields: [userId], references: [id])',
    '  userId Int     @unique',
    '}',
    'model Post {',
    '  id       Int    @id @default(autoincrement())',
    '  title    String',
    '  author   User?  @relation(fields: [authorId], references: [id], onDelete: SetNull)',
    '  authorId Int?',
    '  labels   Label[]',
    '  @@index([authorId])',
    '}',
    'model Label {',
    '  name  String @id',
    '  posts Post[]',
    '}',
    'model Enrollment {',
    '  courseId  Int',
    '  studentId Int',
    '  student   User   @relation(fields: [studentId], references: [id])',
    '  grade     Grade?',
    '  @@id([courseId, studentId])',
    '}',
    'model Grade {',
    '  id         Int        @id',
    '  courseId   Int',
    '  studentId  Int',
    '  enrollment Enrollment @relation(fields: [courseId, studentId], references: [courseId, studentId])',
    '  @@unique([courseId, studentId])',
    '}',
    'view ActiveUser {',
    '  id Int @unique',
    '}',
    '',
  ].join('\n');
  const { document } = build({ 'prisma/schema.prisma': SCHEMA }, { repository: { url: 'https://github.com/acme/shop', revision: 'a'.repeat(40) } });
  assert.deepEqual(document.entities.map((e) => e.label).sort(), ['Enrollment', 'Grade', 'Label', 'Post', 'Profile', 'User']);
  assert.deepEqual(entity(document, 'User').columns.map((c) => c.name), ['id', 'email', 'role', 'note', 'tags', 'tenantId'],
    'relation fields are not columns');
  assert.deepEqual(column(document, 'User', 'note'), { name: 'note', type: 'String', nullable: true, sources: [{ path: 'prisma/schema.prisma', line: lineOf(SCHEMA, '  note '), label: 'declared' }] });
  assert.equal(column(document, 'User', 'role').type, 'Role');
  assert.equal(column(document, 'User', 'tags').type, 'String[]');
  assert.equal(column(document, 'Enrollment', 'courseId').pk, true, '@@id makes a composite key');
  assert.equal(column(document, 'Enrollment', 'studentId').pk, true);
  assert.deepEqual(column(document, 'Grade', 'studentId').fk, { entity: entity(document, 'Enrollment').id, column: 'studentId' });
  assert.deepEqual(edges(document), [
    'Enrollment -> User N:1',
    'Grade -> Enrollment 1:1',
    'Post -> User N:1',
    'Profile -> User 1:1',
  ]);
  const profile = document.relationships.find((r) => r.from === entity(document, 'Profile').id);
  assert.deepEqual(profile.sources, [{ path: 'prisma/schema.prisma', line: lineOf(SCHEMA, '  user   User'), label: 'foreign key' }]);
  assert.deepEqual(entity(document, 'Post').sources, [{ path: 'prisma/schema.prisma', line: lineOf(SCHEMA, 'model Post'), label: 'created' }]);

  const gaps = document.gaps.map((gap) => `${gap.kind} ${gap.path}`).sort();
  assert.deepEqual(gaps, [
    'enum-not-drawn .',
    `implicit-many-to-many prisma/schema.prisma:${lineOf(SCHEMA, '  labels ')}`,
    'undeclared-keys .',
    `unparsed-prisma prisma/schema.prisma:${lineOf(SCHEMA, 'view ActiveUser')}`,
  ]);
  const detail = Object.fromEntries(document.gaps.map((gap) => [gap.kind, gap.detail]));
  assert.match(detail['enum-not-drawn'], /Role/);
  assert.match(detail['undeclared-keys'], /^2 columns .*Enrollment\.courseId.*User\.tenantId/);

  // Rendered uncited: a pinned document's citations are verified against a checkout, and this one has none.
  const rendered = renderDocument(build({ 'prisma/schema.prisma': SCHEMA }).document, 'prisma');
  assert.equal(rendered.status, 0, rendered.stderr);
});

test('erd: a table cap keeps the most connected tables and records the cut', () => {
  const files = { 'a.sql': ['CREATE TABLE hub (id int PRIMARY KEY);',
    ...Array.from({ length: 6 }, (_, i) => `CREATE TABLE leaf${i} (id int PRIMARY KEY, hub_id int NOT NULL REFERENCES hub(id));`),
    'CREATE TABLE lonely (id int PRIMARY KEY, team_id int);',
    'CREATE TABLE child (id int PRIMARY KEY, leaf5_id int REFERENCES leaf5(id));'].join('\n') };
  const { document, omitted } = build(files, { maxTables: 3 });
  assert.equal(omitted, 6);
  assert.equal(document.entities.length, 3);
  assert.equal(document.gaps.some((gap) => gap.kind === 'undeclared-keys'), false, 'lonely.team_id is not drawn, so it is not reported as drawn without a key');
  assert.ok(document.entities.some((e) => e.label === 'hub'));
  const cap = document.gaps.find((gap) => gap.kind === 'node-cap');
  assert.match(cap.detail, /^6 tables and \d+ relationships not drawn: an ERD here holds at most 3 tables/);
  // No key may point at a table the cap removed: the renderer would refuse it.
  const kept = new Set(document.entities.map((e) => e.id));
  for (const e of document.entities) for (const c of e.columns) if (c.fk) assert.ok(kept.has(c.fk.entity));
  assert.equal(renderDocument(document, 'capped').status, 0);
});

test('[1.26] mirofy erd replays SQL migrations in Postgres, MySQL and SQLite syntax, citing each table, column and key at the pinned revision', () => {
  const repo = path.join(tmp, 'shop');
  for (const [file, text] of Object.entries(SQL_FILES)) write(repo, file, text);
  const revision = gitRepo(repo);
  // Uncommitted: not at the revision, so not read there.
  write(repo, 'db/migrations/005_later.sql', 'CREATE TABLE later (id int);\n');

  const out = path.join(tmp, 'shop-out');
  const html = path.join(out, 'erd.html');
  const result = spawnSync(process.execPath, [mirofy, 'erd', repo, html, '--out', out, '--revision', revision], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mirofy erd: 9 table\(s\), 7 relationship\(s\) from 4 SQL file\(s\)/);
  const document = JSON.parse(fs.readFileSync(path.join(out, 'erd.json'), 'utf8'));
  assert.deepEqual(document.meta.repository, { url: 'https://github.com/acme/shop', revision });
  assert.ok(!document.entities.some((e) => e.label === 'later'));

  // Every entity, column and relationship cites the statement that last shaped it.
  const users = entity(document, 'users');
  assert.deepEqual(users.sources, [
    { path: 'db/migrations/001_init.sql', line: lineOf(PG_INIT, 'CREATE TABLE "users"'), label: 'created' },
    { path: 'db/migrations/002_more.sql', line: lineOf(PG_SECOND, 'DROP COLUMN legacy'), label: 'last changed' },
  ]);
  assert.deepEqual(column(document, 'users', 'display_name').sources, [{ path: 'db/migrations/002_more.sql', line: lineOf(PG_SECOND, 'RENAME COLUMN'), label: 'renamed' }]);
  assert.deepEqual(column(document, 'users', 'email').sources, [{ path: 'db/migrations/001_init.sql', line: lineOf(PG_INIT, 'email text'), label: 'declared' }]);
  assert.deepEqual(column(document, 'invites', 'invited_by').sources, [{ path: 'db/migrations/002_more.sql', line: lineOf(PG_SECOND, 'ADD CONSTRAINT invites_by_fk'), label: 'foreign key' }]);
  const label = new Map(document.entities.map((e) => [e.id, e.label]));
  const cite = Object.fromEntries(document.relationships.map((r) => [`${label.get(r.from)}->${label.get(r.to)}`, r.sources]));
  assert.deepEqual(cite['teams->organizations'], [{ path: 'db/migrations/002_more.sql', line: lineOf(PG_SECOND, 'CREATE TABLE teams'), label: 'foreign key' }]);
  assert.deepEqual(cite['orders->users'], [{ path: 'db/migrations/003_mysql.sql', line: lineOf(MYSQL, 'CONSTRAINT `orders_user_fk`'), label: 'foreign key' }]);
  assert.deepEqual(cite['line items->orders'], [{ path: 'db/migrations/004_sqlite.sql', line: lineOf(SQLITE, '[order id] INTEGER'), label: 'foreign key' }]);
  // Each citation names a line that holds what it claims.
  const texts = SQL_FILES;
  const cited = [
    ...document.entities.flatMap((e) => [...e.sources, ...e.columns.flatMap((c) => c.sources.map((s) => ({ ...s, name: c.name })))]),
    ...document.relationships.flatMap((r) => r.sources),
  ];
  for (const source of cited) {
    const text = texts[source.path].split('\n')[source.line - 1];
    assert.ok(text && text.trim(), `${source.path}:${source.line} is a real line`);
    if (source.name && source.label === 'declared') assert.ok(text.includes(source.name), `${source.path}:${source.line} declares ${source.name}`);
  }

  // The render verified every entity and relationship citation at the
  // revision, and shows the gaps.
  const artifact = fs.readFileSync(html, 'utf8');
  assert.match(artifact, new RegExp(revision));
  assert.match(artifact, /Not read/);
  assert.match(artifact, /no CREATE TABLE/);

  // Unpinned on a dirty tree: the working tree is drawn, uncited.
  const loose = spawnSync(process.execPath, [mirofy, 'erd', repo, path.join(out, 'loose.html'), '--out', path.join(out, 'loose')], { encoding: 'utf8' });
  assert.equal(loose.status, 0, loose.stderr);
  const unpinned = JSON.parse(fs.readFileSync(path.join(out, 'loose', 'erd.json'), 'utf8'));
  assert.ok(unpinned.entities.some((e) => e.label === 'later'));
  assert.equal(unpinned.meta.repository, undefined);
  assert.match(unpinned.meta.subtitle, /in the working tree/);
  assert.equal(unpinned.entities.some((e) => e.sources || e.columns.some((c) => c.sources)), false, 'unpinned, nothing is cited');
});

test('[1.26] mirofy erd reads schema.prisma over its own migrations, and records a second schema that disagrees', () => {
  const repo = path.join(tmp, 'blog');
  write(repo, 'prisma/schema.prisma', [
    'datasource db {',
    '  provider = "sqlite"',
    '  url      = "file:dev.db"',
    '}',
    'model Author {',
    '  id    Int    @id',
    '  books Book[]',
    '}',
    'model Book {',
    '  id       Int    @id',
    '  author   Author @relation(fields: [authorId], references: [id])',
    '  authorId Int',
    '}',
    '',
  ].join('\n'));
  write(repo, 'prisma/migrations/20240101000000_init/migration.sql', 'CREATE TABLE "Author" ("id" INTEGER NOT NULL PRIMARY KEY);\nCREATE TABLE "Old" ("id" INTEGER);\n');
  write(repo, 'prisma/migrations/migration_lock.toml', 'provider = "sqlite"\n');
  write(repo, 'sql/legacy.sql', 'CREATE TABLE legacy_audit (id int PRIMARY KEY);\n');
  // A CI checkout often keeps a token in the remote; it must never reach the page.
  const head = gitRepo(repo, 'https://ci-user:secret-token-123@example.com/acme/blog.git');

  const out = path.join(tmp, 'blog-out');
  const result = spawnSync(process.execPath, [mirofy, 'erd', repo, path.join(out, 'erd.html'), '--out', out], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(fs.readFileSync(path.join(out, 'erd.json'), 'utf8'));
  // A clean checkout is HEAD, so it is cited there.
  assert.deepEqual(document.meta.repository, { url: 'https://example.com/acme/blog', revision: head });
  for (const file of fs.readdirSync(out, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, file), 'utf8'), /secret-token-123|ci-user/, `${file} carries the remote's credentials`);
  }
  assert.doesNotMatch(result.stdout + result.stderr, /secret-token-123/);
  assert.deepEqual(document.entities.map((e) => e.label).sort(), ['Author', 'Book']);
  assert.deepEqual(edges(document), ['Book -> Author N:1']);
  const gaps = Object.fromEntries(document.gaps.map((gap) => [gap.kind, gap]));
  assert.equal(gaps['source-skipped'].path, 'prisma/migrations');
  assert.match(gaps['source-skipped'].detail, /1 SQL file .*schema\.prisma is authoritative/);
  assert.match(gaps['sources-disagree'].detail, /legacy_audit/);
  assert.equal(document.entities.some((e) => e.label === 'Old'), false, 'the skipped migrations draw nothing');
});

test('[1.26] mirofy erd refuses an output that would replace its erd.json, a schema file, or an erd.json it did not write', () => {
  const repo = path.join(tmp, 'clash');
  write(repo, 'schema.sql', 'CREATE TABLE t (id int PRIMARY KEY);\n');
  spawnSync('git', ['init', '-q'], { cwd: repo });

  const clash = spawnSync(process.execPath, [mirofy, 'erd', '.', 'scan/erd.json'], { cwd: repo, encoding: 'utf8' });
  assert.equal(clash.status, 2, clash.stderr);
  assert.match(clash.stderr, /^erd: /);
  assert.equal(clash.stderr.trim().split('\n').length, 1, `one line, not a stack trace: ${clash.stderr}`);

  const overSource = spawnSync(process.execPath, [mirofy, 'erd', '.', 'schema.sql'], { cwd: repo, encoding: 'utf8' });
  assert.equal(overSource.status, 2, overSource.stderr);
  assert.match(overSource.stderr, /^erd: .*schema\.sql/);
  assert.equal(fs.readFileSync(path.join(repo, 'schema.sql'), 'utf8'), 'CREATE TABLE t (id int PRIMARY KEY);\n');

  // A page is HTML: an output named like a schema file is a slip, refused
  // before it can shadow or replace one.
  for (const name of ['new.sql', 'db.prisma']) {
    const slip = spawnSync(process.execPath, [mirofy, 'erd', '.', name], { cwd: repo, encoding: 'utf8' });
    assert.equal(slip.status, 2, slip.stderr);
    assert.match(slip.stderr, new RegExp(`^erd: .*${name.replace('.', '\\.')}`));
    assert.equal(fs.existsSync(path.join(repo, name)), false);
  }

  fs.mkdirSync(path.join(repo, 'scan'), { recursive: true });
  const foreign = '{"diagram_type":"architecture"}\n';
  fs.writeFileSync(path.join(repo, 'scan', 'erd.json'), foreign);
  const refused = spawnSync(process.execPath, [mirofy, 'erd', '.'], { cwd: repo, encoding: 'utf8' });
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /^erd: .*erd\.json.*not written by mirofy erd/);
  assert.equal(fs.readFileSync(path.join(repo, 'scan', 'erd.json'), 'utf8'), foreign);

  fs.rmSync(path.join(repo, 'scan'), { recursive: true });
  for (let run = 0; run < 2; run += 1) {
    const again = spawnSync(process.execPath, [mirofy, 'erd', '.'], { cwd: repo, encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
  }
  assert.ok(fs.existsSync(path.join(repo, 'scan', 'erd.html')));

  // Nothing to draw is a clean refusal too.
  const empty = path.join(tmp, 'empty');
  write(empty, 'q.sql', 'SELECT 1;\n');
  const none = spawnSync(process.execPath, [mirofy, 'erd', empty], { encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /^Nothing to draw: no tables/);
});
