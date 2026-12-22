// Run: node --test skills/mule-development/upgrade-mule-app/scripts/apply_runtime_bump.test.mjs
//
// Step 14's runtime bump, for the MUnit part (W-24949448): a `${munit.version}` that only a parent
// pom declares must be overridden in the app pom — the same child-only override the Step 3c
// baseline swap uses — and a shared parent must never be written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), 'apply_runtime_bump.mjs');

const POM = (body = '', parent = '', artifactId = 'app') =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifactId}</artifactId><version>1.0.0</version>${body}</project>`;
const PARENT = '<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version><relativePath>../parent/pom.xml</relativePath></parent>';
const props = (obj) => `<properties>${Object.entries(obj).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</properties>`;
const plugin = (version) =>
  `<plugin><groupId>com.mulesoft.munit.tools</groupId><artifactId>munit-maven-plugin</artifactId><version>${version}</version></plugin>`;
const dep = (artifactId, version) =>
  `<dependency><groupId>com.mulesoft.munit</groupId><artifactId>${artifactId}</artifactId><version>${version}</version><classifier>mule-plugin</classifier><scope>test</scope></dependency>`;
const build = (...plugins) => `<build><plugins>${plugins.join('')}</plugins></build>`;
const managed = (...plugins) => `<build><pluginManagement><plugins>${plugins.join('')}</plugins></pluginManagement></build>`;
const deps = (...ds) => `<dependencies>${ds.join('')}</dependencies>`;

const TARGET_MUNIT = '3.7.6';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'apply-bump-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Writes tmp/upgrade-targets.json + mule-artifact.json next to the app pom and runs the script.
function bump(dir, app, { munit = TARGET_MUNIT, skipped = false } = {}) {
  writeFileSync(join(app, 'mule-artifact.json'), JSON.stringify({ minMuleVersion: '4.4.0' }));
  const targets = join(dir, 'upgrade-targets.json');
  writeFileSync(targets, JSON.stringify({
    mule: { to: '4.9.19' }, java: { to: '17' }, muleMavenPlugin: { to: '4.6.1' },
    munit: { to: munit, ...(skipped ? { skipped: true } : {}) },
  }));
  const r = spawnSync(process.execPath, [SCRIPT_PATH, app], { encoding: 'utf8', env: { ...process.env, UPGRADE_TARGETS_FILE: targets } });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* keep null */ }
  return { r, out };
}

const read = (p) => readFileSync(p, 'utf8');
function layout(dir, { app = '', parent = '' }) {
  mkdirSync(join(dir, 'app'));
  mkdirSync(join(dir, 'parent'));
  writeFileSync(join(dir, 'app', 'pom.xml'), POM(app, PARENT));
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(parent, '', 'parent'));
  return join(dir, 'app');
}

test('a ${munit.version} declared only in the parent is overridden in the app pom; the parent pom is not written', () => withDir((dir) => {
  const parentBody = props({ 'munit.version': '2.3.9' }) + build(plugin('${munit.version}')) + deps(dep('munit-runner', '${munit.version}'));
  const app = layout(dir, { parent: parentBody });
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = bump(dir, app);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(read(join(app, 'pom.xml')), /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
  assert.ok(out.applied.some((e) => e.status === 'inserted' && e.property === 'munit.version' && e.to === TARGET_MUNIT));
}));

test('a parent that references a property the app declares: the app value is bumped and nothing is inserted', () => withDir((dir) => {
  const app = layout(dir, { parent: managed(plugin('${munit.version}')), app: props({ 'munit.version': '2.3.9' }) });
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = bump(dir, app);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = read(join(app, 'pom.xml'));
  assert.equal((after.match(/<munit\.version>/g) || []).length, 1);
  assert.match(after, /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
  assert.equal(out.applied.some((e) => e.status === 'inserted' && e.property === 'munit.version'), false);
}));

test('a literal MUnit version in the parent cannot be bumped from the app: a warn entry names it, the parent is untouched, exit stays 0', () => withDir((dir) => {
  const app = layout(dir, { parent: managed(plugin('2.3.9')) });
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = bump(dir, app);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
  const warn = out.applied.find((e) => e.status === 'warn' && /munit-maven-plugin not changed: .*never edits a shared ancestor/.test(e.reason));
  assert.ok(warn, JSON.stringify(out.applied));
}));

test('the app\'s own literal sites are still rewritten', () => withDir((dir) => {
  const app = layout(dir, { app: build(plugin('2.3.9')) + deps(dep('munit-runner', '2.3.9')) });
  const { r } = bump(dir, app);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = read(join(app, 'pom.xml'));
  assert.equal(after.includes('2.3.9'), false);
  assert.equal((after.match(/3\.7\.6/g) || []).length, 2);
}));

test('an app with no MUnit and a skipped target changes no MUnit site and inserts no property', () => withDir((dir) => {
  const app = layout(dir, { app: props({ 'app.runtime': '4.4.0' }) });
  const { r, out } = bump(dir, app, { munit: null, skipped: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(join(app, 'pom.xml')).includes('munit'), false);
  assert.equal(out.applied.some((e) => e.status === 'inserted' && e.property === 'munit.version'), false);
}));
