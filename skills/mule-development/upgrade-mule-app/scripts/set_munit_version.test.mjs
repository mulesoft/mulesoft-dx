// Run: node --test skills/mule-development/upgrade-mule-app/scripts/set_munit_version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), 'set_munit_version.mjs');

const POM = (body = '', parent = '', artifactId = 'app') =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifactId}</artifactId><version>1.0.0</version>${body}</project>`;
const PARENT = '<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version><relativePath>../parent/pom.xml</relativePath></parent>';
const GRANDPARENT = '<parent><groupId>g</groupId><artifactId>grand</artifactId><version>1</version><relativePath>../grand/pom.xml</relativePath></parent>';
const props = (obj) => `<properties>${Object.entries(obj).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</properties>`;
const plugin = (version) =>
  `<plugin><groupId>com.mulesoft.munit.tools</groupId><artifactId>munit-maven-plugin</artifactId><version>${version}</version></plugin>`;
const dep = (artifactId, version) =>
  `<dependency><groupId>com.mulesoft.munit</groupId><artifactId>${artifactId}</artifactId><version>${version}</version><classifier>mule-plugin</classifier><scope>test</scope></dependency>`;
const build = (...plugins) => `<build><plugins>${plugins.join('')}</plugins></build>`;
const deps = (...ds) => `<dependencies>${ds.join('')}</dependencies>`;
const managed = (...plugins) => `<build><pluginManagement><plugins>${plugins.join('')}</plugins></pluginManagement></build>`;
// app/ -> parent/ -> grand/ layout under `dir`; returns the app dir. Poms are written verbatim.
function layout(dir, { app = '', parent = '', grand = null }) {
  for (const d of ['app', 'parent', ...(grand === null ? [] : ['grand'])]) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'app', 'pom.xml'), POM(app, PARENT));
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(parent, grand === null ? '' : GRANDPARENT, 'parent'));
  if (grand !== null) writeFileSync(join(dir, 'grand', 'pom.xml'), POM(grand, '', 'grand'));
  return join(dir, 'app');
}

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'set-munit-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT_PATH, ...args], { encoding: 'utf8' });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* every path prints the JSON; keep null if it ever does not */ }
  return { r, out };
}

const read = (p) => readFileSync(p, 'utf8');

test('property-driven MUnit: the <munit.version> property is rewritten and every site follows it', () => withDir((dir) => {
  const pom = POM(
    props({ 'munit.version': '2.3.9' }) +
    build(plugin('${munit.version}')) +
    deps(dep('munit-runner', '${munit.version}'), dep('munit-tools', '${munit.version}')),
  );
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r, out } = run(['3.7.6', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(out.version, '3.7.6');
  const after = read(join(dir, 'pom.xml'));
  assert.equal(after, pom.replace('<munit.version>2.3.9<', '<munit.version>3.7.6<'));
}));

test('literal MUnit versions are rewritten on the plugin and both dependencies', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('2.3.18')) + deps(dep('munit-runner', '2.3.18'), dep('munit-tools', '2.3.18'))));
  const { r } = run(['3.7.6', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = read(join(dir, 'pom.xml'));
  assert.equal((after.match(/3\.7\.6/g) || []).length, 3);
  assert.equal(after.includes('2.3.18'), false);
}));

test('already at the target is a no-op that leaves the file byte-identical', () => withDir((dir) => {
  const pom = POM(props({ 'munit.version': '3.7.6' }) + build(plugin('${munit.version}')));
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r } = run(['3.7.6', dir]);
  assert.equal(r.status, 0);
  assert.equal(read(join(dir, 'pom.xml')), pom);
}));

test('a property declared in the parent is overridden in the child; the parent pom is not touched', () => withDir((dir) => {
  mkdirSync(join(dir, 'app'));
  mkdirSync(join(dir, 'parent'));
  const parentPom = POM(props({ 'munit.version': '2.3.9' }) + build(plugin('${munit.version}')), '', 'parent');
  writeFileSync(join(dir, 'parent', 'pom.xml'), parentPom);
  writeFileSync(join(dir, 'app', 'pom.xml'), POM('', PARENT));
  const { r, out } = run(['3.7.6', join(dir, 'app')]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentPom);
  assert.match(read(join(dir, 'app', 'pom.xml')), /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.ok(out.edits.some((e) => e.status === 'inserted' && e.property === 'munit.version' && e.to === '3.7.6'));
}));

test('a literal version in the parent pom cannot be switched: nothing is written and the exit is 1', () => withDir((dir) => {
  mkdirSync(join(dir, 'app'));
  mkdirSync(join(dir, 'parent'));
  const parentPom = POM(build(plugin('2.3.9')), '', 'parent');
  const childPom = POM('', PARENT);
  writeFileSync(join(dir, 'parent', 'pom.xml'), parentPom);
  writeFileSync(join(dir, 'app', 'pom.xml'), childPom);
  const { r, out } = run(['3.7.6', join(dir, 'app')]);
  assert.equal(r.status, 1);
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /cannot switch munit-maven-plugin: .*never edits a shared ancestor/);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentPom);
  assert.equal(read(join(dir, 'app', 'pom.xml')), childPom);
}));

test('a composite version expression is refused without writing', () => withDir((dir) => {
  const pom = POM(props({ a: '2', b: '3.9' }) + build(plugin('${a}.${b}')));
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r, out } = run(['3.7.6', dir]);
  assert.equal(r.status, 1);
  assert.equal(out.edits[0].status, 'error');
  assert.equal(read(join(dir, 'pom.xml')), pom);
}));

test('no MUnit in the pom is a no-op with exit 0', () => withDir((dir) => {
  const pom = POM(props({ 'app.runtime': '4.4.0' }));
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r, out } = run(['3.7.6', dir]);
  assert.equal(r.status, 0);
  assert.equal(out.edits[0].status, 'no-op');
  assert.equal(read(join(dir, 'pom.xml')), pom);
}));

test('a target below 3.x is refused (MUnit 2.x cannot run on Maven 3.9)', () => withDir((dir) => {
  const pom = POM(build(plugin('2.3.9')));
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r, out } = run(['2.3.18', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot run on Maven 3\.9\.x/);
  assert.equal(out.version, '2.3.18');
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /MUnit 2\.3\.18 cannot run on Maven 3\.9\.x \(needs 3\.x or later\) — nothing changed/);
  assert.equal(read(join(dir, 'pom.xml')), pom);
}));

test('a non-version target is refused', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('2.3.9'))));
  const { r, out } = run(['latest', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot run on Maven 3\.9\.x/);
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /MUnit latest cannot run/);
}));

test('a missing version argument prints usage and exits 1 with a JSON error entry carrying a reason', () => {
  const { r, out } = run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: set_munit_version\.mjs <version>/);
  assert.equal(out.version, null);
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /no MUnit version argument given/);
});

test('an empty version argument (an unset shell variable) is the same usage error, not a build on an unswapped pom', () => withDir((dir) => {
  const pom = POM(build(plugin('2.3.9')));
  writeFileSync(join(dir, 'pom.xml'), pom);
  const { r, out } = run(['', dir]);
  assert.equal(r.status, 1);
  assert.equal(out.edits[0].status, 'error');
  assert.equal(read(join(dir, 'pom.xml')), pom);
}));

test('a missing pom.xml is an error entry with exit 1', () => withDir((dir) => {
  const { r, out } = run(['3.7.6', dir]);
  assert.equal(r.status, 1);
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /No pom\.xml found/);
}));

test('defaults the project dir to the current directory', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('2.3.9'))));
  const r = spawnSync(process.execPath, [SCRIPT_PATH, '3.7.6'], { encoding: 'utf8', cwd: dir });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(read(join(dir, 'pom.xml')), /<version>3\.7\.6<\/version>/);
}));

// ---- effective-site semantics (see lib/munit-version.mjs) ----

test('parent pluginManagement literal 2.3.9 + child plugin on its own ${munit.version}: swapped in the child, parent untouched, nothing inserted', () => withDir((dir) => {
  const parentPom = POM(managed(plugin('2.3.9')), '', 'parent');
  const app = layout(dir, { parent: managed(plugin('2.3.9')), app: props({ 'munit.version': '2.3.9' }) + build(plugin('${munit.version}')) });
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(read(join(app, 'pom.xml')), /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentPom);
  assert.ok(out.edits.every((e) => e.status !== 'inserted' && e.status !== 'error'));
}));

test('child declares the property, the parent plugin references it: the child value is switched and no override is inserted', () => withDir((dir) => {
  const parentPom = POM(managed(plugin('${munit.version}')), '', 'parent');
  const app = layout(dir, { parent: managed(plugin('${munit.version}')), app: props({ 'munit.version': '2.3.9' }) });
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = read(join(app, 'pom.xml'));
  assert.equal((after.match(/<munit\.version>/g) || []).length, 1, 'the property is still declared exactly once');
  assert.match(after, /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentPom);
  assert.equal(out.edits.some((e) => e.status === 'inserted'), false);
  assert.equal(out.edits.some((e) => e.status === 'applied'), true);
}));

test('a property declared in the GRANDPARENT is overridden in the child; parent and grandparent are not touched', () => withDir((dir) => {
  const grandPom = POM(props({ 'munit.version': '2.3.9' }), '', 'grand');
  const app = layout(dir, { grand: props({ 'munit.version': '2.3.9' }), parent: '', app: build(plugin('${munit.version}')) });
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(read(join(app, 'pom.xml')), /<munit\.version>3\.7\.6<\/munit\.version>/);
  assert.equal(read(join(dir, 'grand', 'pom.xml')), grandPom);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
  assert.ok(out.edits.some((e) => e.status === 'inserted' && e.property === 'munit.version' && e.to === '3.7.6'));
}));

test('a parent build/plugins literal beats the child pluginManagement property: refused, nothing written', () => withDir((dir) => {
  const app = layout(dir, { parent: build(plugin('2.3.9')), app: props({ 'munit.version': '2.3.9' }) + managed(plugin('${munit.version}')) });
  const childBefore = read(join(app, 'pom.xml'));
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 1);
  assert.equal(out.edits[0].status, 'error');
  assert.match(out.edits[0].reason, /cannot switch munit-maven-plugin: .*shared parent pom/);
  assert.equal(read(join(app, 'pom.xml')), childBefore);
}));

const profile = (id, body) => `<profiles><profile><id>${id}</id>${body}</profile></profiles>`;

test('a 2.x literal in a profile is rewritten alongside the project-level property', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    props({ 'munit.version': '3.0.0' }) + managed(plugin('${munit.version}')) + profile('p', build(plugin('2.3.9'))),
  ));
  const { r } = run(['3.7.7', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(dir, 'pom.xml'));
  assert.doesNotMatch(pom, /2\.3\.9|3\.0\.0/);
  assert.equal((pom.match(/3\.7\.7/g) || []).length, 2);
}));

test('a parent-declared property is overridden in the child top-level <properties>, never in a profile <properties>', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'munit.version': '2.3.9' }) });
  const childPom = POM(build(plugin('${munit.version}')) + profile('p', props({ foo: 'bar' })), PARENT);
  writeFileSync(join(app, 'pom.xml'), childPom);
  const { r, out } = run(['3.7.7', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(app, 'pom.xml'));
  // The profile block is untouched; a new project-level <properties> holds the override.
  assert.match(pom, /<profile><id>p<\/id><properties><foo>bar<\/foo><\/properties><\/profile>/);
  const profilesAt = pom.indexOf('<profiles>');
  const overrideAt = pom.indexOf('<munit.version>3.7.7</munit.version>');
  assert.ok(overrideAt > 0 && overrideAt < profilesAt, pom);
  assert.ok(out.edits.some((e) => e.status === 'inserted' && e.property === 'munit.version'));
}));

test('a top-level <properties> that comes after <profiles> is the one the override goes into', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'munit.version': '2.3.9' }) });
  writeFileSync(join(app, 'pom.xml'), POM(
    build(plugin('${munit.version}')) + profile('p', props({ foo: 'bar' })) + props({ 'app.runtime': '4.4.0' }),
    PARENT,
  ));
  const { r } = run(['3.7.7', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(app, 'pom.xml'));
  assert.match(pom, /<profile><id>p<\/id><properties><foo>bar<\/foo><\/properties><\/profile>/);
  assert.match(pom, /<app\.runtime>4\.4\.0<\/app\.runtime>\s*<munit\.version>3\.7\.7<\/munit\.version>/);
  assert.equal((pom.match(/<properties>/g) || []).length, 2);
}));

test('a child profile-only munit.version over a parent top-level one: profile value rewritten AND a top-level override inserted', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'munit.version': '2.3.9' }) });
  writeFileSync(join(app, 'pom.xml'), POM(build(plugin('${munit.version}')) + profile('p', props({ 'munit.version': '2.3.18' })), PARENT));
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r } = run(['3.7.7', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(app, 'pom.xml'));
  assert.doesNotMatch(pom, /2\.3\.18/);
  // Inactive profile -> the parent's 2.3.9 would apply, so the child also declares it at the top level.
  assert.ok(pom.indexOf('<munit.version>3.7.7</munit.version>') < pom.indexOf('<profiles>'), pom);
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
}));

test('P3 through the writer: a parent profile literal shadowed by the child plugin version does not block the swap', () => withDir((dir) => {
  const app = layout(dir, { app: build(plugin('3.7.7')), parent: profile('p', build(plugin('2.3.9'))) });
  const { r } = run(['3.7.7', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
}));

// A `${prop}` reference in the PARENT is interpolated against the app's properties, so
// the app's own declaration of that property (top level or profile) must be rewritten.
test('parent plugin on ${mmp.v}, child sets mmp.v only in a profile: the profile value AND a top-level override are written', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'mmp.v': '2.3.0' }) + build(plugin('${mmp.v}')) });
  writeFileSync(join(app, 'pom.xml'), POM(profile('dep', props({ 'mmp.v': '2.3.1' })), PARENT));
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(app, 'pom.xml'));
  assert.doesNotMatch(pom, /2\.3\.1/);
  assert.match(pom, /<profile><id>dep<\/id><properties><mmp\.v>3\.7\.6<\/mmp\.v><\/properties>/);
  assert.ok(pom.indexOf('<mmp.v>3.7.6</mmp.v>') < pom.indexOf('<profiles>'), pom);
  assert.ok(out.edits.some((e) => e.status === 'inserted' && e.property === 'mmp.v'));
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
}));

test('parent plugin on ${mmp.v}, child sets mmp.v at its top level: the child value is rewritten, nothing inserted', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'mmp.v': '2.3.0' }) + build(plugin('${mmp.v}')) });
  writeFileSync(join(app, 'pom.xml'), POM(props({ 'mmp.v': '2.3.1' }), PARENT));
  const parentBefore = read(join(dir, 'parent', 'pom.xml'));
  const { r, out } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const pom = read(join(app, 'pom.xml'));
  assert.match(pom, /<properties><mmp\.v>3\.7\.6<\/mmp\.v><\/properties>/);
  assert.equal((pom.match(/<mmp\.v>/g) || []).length, 1);
  assert.ok(out.edits.some((e) => e.status === 'applied' && e.changes.some((c) => c.startsWith('mmp.v=3.7.6'))));
  assert.ok(!out.edits.some((e) => e.status === 'inserted'));
  assert.equal(read(join(dir, 'parent', 'pom.xml')), parentBefore);
}));

test('rerunning the swap on an already-swapped pom is a no-op (no duplicate declarations)', () => withDir((dir) => {
  const app = layout(dir, { parent: props({ 'mmp.v': '2.3.0' }) + build(plugin('${mmp.v}')) });
  writeFileSync(join(app, 'pom.xml'), POM(profile('dep', props({ 'mmp.v': '2.3.1' })), PARENT));
  run(['3.7.6', app]);
  const once = read(join(app, 'pom.xml'));
  const { r } = run(['3.7.6', app]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(join(app, 'pom.xml')), once);
}));
