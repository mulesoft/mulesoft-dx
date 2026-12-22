// Run: node --test skills/mule-development/upgrade-mule-app/scripts/detect_current_munit_version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), 'detect_current_munit_version.mjs');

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
const managed = (...plugins) => `<build><pluginManagement><plugins>${plugins.join('')}</plugins></pluginManagement></build>`;
const deps = (...ds) => `<dependencies>${ds.join('')}</dependencies>`;
const managedDeps = (...ds) => `<dependencyManagement><dependencies>${ds.join('')}</dependencies></dependencyManagement>`;
// app/ -> parent/ -> grand/ layout under `dir`; returns the app dir.
function layout(dir, { app = '', parent = '', grand = null }) {
  for (const d of ['app', 'parent', ...(grand === null ? [] : ['grand'])]) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'app', 'pom.xml'), POM(app, PARENT));
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(parent, grand === null ? '' : GRANDPARENT, 'parent'));
  if (grand !== null) writeFileSync(join(dir, 'grand', 'pom.xml'), POM(grand, '', 'grand'));
  return join(dir, 'app');
}

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'current-munit-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Run the script on `dir`; returns { r, out } where out is the parsed tmp/current-munit.json.
function detect(dir, env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT_PATH, dir], { encoding: 'utf8', env: { ...process.env, ...env } });
  let out = null;
  try { out = JSON.parse(readFileSync(env.CURRENT_MUNIT_FILE || join(dir, 'tmp', 'current-munit.json'), 'utf8')); } catch { /* error cases */ }
  return { r, out };
}

test('plugin version from a property (MUnit 2.x) needs a bump; sites say property vs literal and where', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    props({ 'munit.version': '2.3.9' }) +
    build(plugin('${munit.version}')) +
    deps(dep('munit-runner', '${munit.version}'), dep('munit-tools', '${munit.version}')),
  ));
  const { r, out } = detect(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Current MUnit 2\.3\.9 \(2\.x/);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.munitMajor, 2);
  assert.equal(out.munitDefinedIn, join(dir, 'pom.xml'));
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.equal(out.sites.length, 3);
  assert.ok(out.sites.every((s) => s.versionKind === 'property' && s.property === 'munit.version' && s.definedIn === 'child'));
  assert.ok(out.sites.every((s) => s.propertyPom === join(dir, 'pom.xml') && s.version === '2.3.9'));
  assert.deepEqual(out.sites.map((s) => s.artifactId), ['munit-maven-plugin', 'munit-runner', 'munit-tools']);
  assert.equal(out.sites[0].kind, 'plugin');
  assert.equal(out.sites[0].section, 'build/plugins');
  assert.equal(out.sites[1].kind, 'dependency');
  assert.deepEqual(out.errors, []);
}));

test('literal plugin version (MUnit 2.x) needs a bump and is swappable', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('2.3.18'))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.18');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.equal(out.sites[0].versionKind, 'literal');
  assert.equal(out.sites[0].property, null);
}));

test('mixed sites: property on the plugin, literals on the dependencies', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    props({ 'munit.version': '2.2.5' }) +
    build(plugin('${munit.version}')) +
    deps(dep('munit-runner', '2.2.5'), dep('munit-tools', '${munit.version}')),
  ));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.2.5');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.deepEqual(out.sites.map((s) => s.versionKind), ['property', 'literal', 'property']);
}));

test('version declared in the parent pom: a property is swappable (overridden from the child), a literal is not', () => withDir((dir) => {
  mkdirSync(join(dir, 'app'));
  mkdirSync(join(dir, 'parent'));
  // property in the parent, referenced by the parent's plugin block
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(props({ 'munit.version': '2.3.9' }) + build(plugin('${munit.version}')), '', 'parent'));
  writeFileSync(join(dir, 'app', 'pom.xml'), POM('', PARENT));
  let { out } = detect(join(dir, 'app'));
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.munitDefinedIn, join(dir, 'parent', 'pom.xml'));
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.equal(out.sites[0].definedIn, 'parent');
  assert.equal(out.sites[0].propertyPom, join(dir, 'parent', 'pom.xml'));

  // literal in the parent
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(build(plugin('2.3.9')), '', 'parent'));
  ({ out } = detect(join(dir, 'app')));
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, false);
  assert.equal(out.sites[0].swappable, false);
  assert.match(out.sites[0].reason, /shared parent pom .*parent.pom\.xml; the skill never edits a shared ancestor/);
  assert.match(out.notes.join('\n'), /packaging-only baseline/);
}));

test('the child property is the one the parent version rides on (child declares, parent references)', () => withDir((dir) => {
  mkdirSync(join(dir, 'app'));
  mkdirSync(join(dir, 'parent'));
  writeFileSync(join(dir, 'parent', 'pom.xml'), POM(managed(plugin('${munit.version}')), '', 'parent'));
  writeFileSync(join(dir, 'app', 'pom.xml'), POM(props({ 'munit.version': '2.4.0' }), PARENT));
  const { out } = detect(join(dir, 'app'));
  assert.equal(out.munitVersion, '2.4.0');
  assert.equal(out.sites[0].propertyPom, join(dir, 'app', 'pom.xml'));
  assert.equal(out.sites[0].section, 'build/pluginManagement');
  assert.equal(out.swappable, true);
}));

test('munit-maven-plugin in pluginManagement is a site', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(managed(plugin('2.3.9'))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.sites[0].section, 'build/pluginManagement');
}));

test('no MUnit at all is a clean no-op', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(props({ 'app.runtime': '4.4.0' })));
  const { r, out } = detect(dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /No MUnit in the app/);
  assert.equal(out.munitVersion, null);
  assert.equal(out.munitMajor, null);
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.munitPresent, false);
  assert.equal(out.swappable, false);
  assert.deepEqual(out.sites, []);
  assert.deepEqual(out.errors, []);
}));

test('MUnit 3.x does not need a bump', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(props({ 'munit.version': '3.7.6' }) + build(plugin('${munit.version}'))));
  const { r, out } = detect(dir);
  assert.match(r.stdout, /3\.x or later/);
  assert.equal(out.munitVersion, '3.7.6');
  assert.equal(out.munitMajor, 3);
  assert.equal(out.needsMunitBump, false);
}));

test('a composite version expression is not swappable', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(props({ 'munit.major': '2', 'munit.rest': '3.9' }) + build(plugin('${munit.major}.${munit.rest}'))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.sites[0].versionKind, 'composite');
  assert.equal(out.swappable, false);
}));

test('a property that cannot be resolved locally warns and does not request a bump', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('${munit.version}'))));
  const { r, out } = detect(dir);
  assert.equal(r.status, 0);
  assert.equal(out.munitVersion, null);
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.sites.length, 1);
  assert.match(out.warnings[0], /modelCacheFactory cannot be null/);
}));

test('a dependency-only declaration is read when no plugin version is declared', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(deps(dep('munit-runner', '2.3.9'))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.sites[0].kind, 'dependency');
}));

test('an unparseable pom reports no MUnit instead of crashing', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), 'this is not xml <<<');
  const { r, out } = detect(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(out.needsMunitBump, false);
  assert.deepEqual(out.sites, []);
}));

test('a missing pom.xml is a hard error (exit 1)', () => withDir((dir) => {
  const { r, out } = detect(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /MUnit version detection FAILED/);
  assert.match(out.errors[0], /No pom\.xml found/);
}));

test('CURRENT_MUNIT_FILE overrides the output path', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('2.3.9'))));
  const custom = join(dir, 'elsewhere', 'munit.json');
  const { r, out } = detect(dir, { CURRENT_MUNIT_FILE: custom });
  assert.equal(r.status, 0);
  assert.equal(out.munitVersion, '2.3.9');
  assert.match(r.stdout, /Saved to .*munit\.json/);
}));

// ---- which declaration is effective (verified against `mvn help:effective-pom`) ----

test('parent pluginManagement literal, child plugin on its own ${munit.version}: the child decides, so it is swappable', () => withDir((dir) => {
  const app = layout(dir, {
    parent: managed(plugin('2.3.9')),
    app: props({ 'munit.version': '2.4.0' }) + build(plugin('${munit.version}')),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.4.0');
  assert.equal(out.munitDefinedIn, join(app, 'pom.xml'));
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  const [childSite, parentSite] = out.sites;
  assert.equal(childSite.effective, true);
  assert.equal(childSite.shadowedBy, null);
  assert.equal(parentSite.effective, false);
  assert.equal(parentSite.shadowedBy, join(app, 'pom.xml'));
  assert.equal(parentSite.swappable, true);
  assert.equal(parentSite.reason, null);
}));

test('parent dependencyManagement literal, child dependency on ${munit.version}: the child decides', () => withDir((dir) => {
  const app = layout(dir, {
    parent: managedDeps(dep('munit-runner', '2.3.9')),
    app: props({ 'munit.version': '2.3.18' }) + build(plugin('${munit.version}')) + deps(dep('munit-runner', '${munit.version}')),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.18');
  assert.equal(out.swappable, true);
  assert.deepEqual(out.sites.map((s) => [s.section, s.effective]), [
    ['build/plugins', true], ['dependencies', true], ['dependencyManagement', false],
  ]);
}));

test('a literal in the parent still blocks the swap when nothing in the child shadows it', () => withDir((dir) => {
  const app = layout(dir, { parent: managed(plugin('2.3.9')), app: build('<plugin><groupId>com.mulesoft.munit.tools</groupId><artifactId>munit-maven-plugin</artifactId></plugin>') });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, false);
  assert.equal(out.sites[0].effective, true);
  assert.match(out.sites[0].reason, /shared parent pom/);
}));

test('a parent build/plugins literal beats the child pluginManagement (Maven applies pluginManagement only to a version-less plugin)', () => withDir((dir) => {
  const app = layout(dir, {
    parent: build(plugin('2.3.9')),
    app: props({ 'munit.version': '3.0.0' }) + managed(plugin('${munit.version}')),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9', 'what Maven runs is the parent literal, not the child property');
  assert.equal(out.munitDefinedIn, join(dir, 'parent', 'pom.xml'));
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, false);
  assert.deepEqual(out.sites.map((s) => [s.definedIn, s.section, s.effective]), [
    ['child', 'build/pluginManagement', false], ['parent', 'build/plugins', true],
  ]);
}));

test('a parent dependencies literal beats the child dependencyManagement', () => withDir((dir) => {
  const app = layout(dir, {
    parent: deps(dep('munit-runner', '2.3.9')),
    app: props({ 'munit.version': '3.0.0' }) + managedDeps(dep('munit-runner', '${munit.version}')),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.swappable, false);
}));

test('a grandparent-declared property that the child plugin references is swappable and names the grandparent', () => withDir((dir) => {
  const app = layout(dir, {
    grand: props({ 'munit.version': '2.3.9' }),
    parent: '',
    app: build(plugin('${munit.version}')),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.swappable, true);
  assert.equal(out.sites[0].propertyPom, join(dir, 'grand', 'pom.xml'));
  assert.equal(out.sites[0].definedIn, 'child');
}));

test('a grandparent literal shadowed by a parent literal: only the parent literal is effective (and it is still not swappable)', () => withDir((dir) => {
  const app = layout(dir, { grand: managed(plugin('2.0.0')), parent: managed(plugin('2.3.9')), app: '' });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9');
  assert.deepEqual(out.sites.map((s) => [s.definedIn, s.effective]), [['parent', true], ['ancestor', false]]);
  assert.equal(out.swappable, false);
}));

// ---- MUnit present but its version cannot be read from the local poms ----

test('a version-less munit-maven-plugin (version managed by a remote parent) is MUnit present, version not resolvable', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build('<plugin><groupId>com.mulesoft.munit.tools</groupId><artifactId>munit-maven-plugin</artifactId></plugin>')));
  const { r, out } = detect(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /MUnit is present, but its version is not resolvable locally/);
  assert.doesNotMatch(r.stdout, /No MUnit in the app/);
  assert.equal(out.munitPresent, true);
  assert.equal(out.munitVersion, null);
  assert.equal(out.needsMunitBump, false);
  assert.deepEqual(out.sites, []);
  assert.match(out.warnings[0], /MUnit is declared, but its version cannot be resolved/);
}));

test('an unresolvable ${property} version reports the same present-but-unresolvable state', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('${munit.version}'))));
  const { r, out } = detect(dir);
  assert.match(r.stdout, /MUnit is present, but its version is not resolvable locally/);
  assert.equal(out.munitPresent, true);
  assert.equal(out.munitVersion, null);
}));

// --- Profiles: real apps declare munit-maven-plugin in deployment profiles. Whether a
// profile is active cannot be told from the pom, so a profile site counts as effective.
const profile = (id, body) => `<profiles><profile><id>${id}</id>${body}</profile></profiles>`;

test('a munit-maven-plugin declared only in a profile is detected and swappable', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(profile('DeploymentToExchange', build(plugin('2.3.9')))));
  const { out } = detect(dir);
  assert.equal(out.munitPresent, true);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.equal(out.sites.length, 1);
  assert.equal(out.sites[0].section, 'profiles/DeploymentToExchange/build/plugins');
  assert.equal(out.sites[0].profile, 'DeploymentToExchange');
  assert.equal(out.sites[0].effective, true);
}));

test('a 2.x literal in a profile wins over a 3.x project-level pluginManagement version (lowest major reported)', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    props({ 'munit.version': '3.0.0' }) + managed(plugin('${munit.version}')) + profile('p', build(plugin('2.3.9'))),
  ));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
  assert.equal(out.sites.filter((s) => s.effective).length, 2);
}));

test('profile dependencies and dependencyManagement are sites; project-level sites still get profile: null', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    build(plugin('3.7.7')) +
    `<profiles><profile><id>p</id>${deps(dep('munit-runner', '2.3.9'))}${managedDeps(dep('munit-tools', '2.3.9'))}</profile></profiles>`,
  ));
  const { out } = detect(dir);
  assert.deepEqual(out.sites.map((s) => [s.artifactId, s.section, s.profile]), [
    ['munit-maven-plugin', 'build/plugins', null],
    ['munit-runner', 'profiles/p/dependencies', 'p'],
    ['munit-tools', 'profiles/p/dependencyManagement', 'p'],
  ]);
  // The plugin decides: 3.x at the project level, no plugin in the profile.
  assert.equal(out.munitVersion, '3.7.7');
  assert.equal(out.needsMunitBump, false);
}));

test('a ${property} declared only in a profile <properties> resolves there; no top-level owner', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(profile('p', props({ 'munit.version': '2.3.18' }) + build(plugin('${munit.version}')))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.18');
  assert.equal(out.sites[0].propertyPom, null);
  assert.deepEqual(out.sites[0].propertyProfiles, [{ pom: join(dir, 'pom.xml'), profile: 'p' }]);
  assert.equal(out.swappable, true);
}));

// The cases below were checked against `mvn help:effective-pom` (Maven 3.9.16).

test('P1: project-level ${munit.version} set only in a profile <properties> is read (Maven uses 2.3.9 when active)', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('${munit.version}')) + profile('p', props({ 'munit.version': '2.3.9' }))));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, true);
}));

test('P2: a profile 2.3.9 overriding a top-level munit.version=3.0.0 needs a bump (lowest possible value)', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    props({ 'munit.version': '3.0.0' }) + build(plugin('${munit.version}')) + profile('p', props({ 'munit.version': '2.3.9' })),
  ));
  const { out } = detect(dir);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.sites[0].propertyPom, join(dir, 'pom.xml'));
}));

test('P3: a child build/plugins version shadows a parent profile build/plugins literal (Maven uses the child 3.7.7)', () => withDir((dir) => {
  const app = layout(dir, { app: build(plugin('3.7.7')), parent: profile('p', build(plugin('2.3.9'))) });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '3.7.7');
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.swappable, true);
  const parentSite = out.sites.find((s) => s.profile === 'p');
  assert.equal(parentSite.effective, false);
  assert.equal(parentSite.shadowedBy, join(app, 'pom.xml'));
}));

test('P4: a child build/plugins version shadows a parent profile pluginManagement literal', () => withDir((dir) => {
  const app = layout(dir, { app: build(plugin('3.7.7')), parent: profile('p', managed(plugin('2.3.9'))) });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '3.7.7');
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.swappable, true);
}));

test('a child profile pluginManagement literal is shadowed by the child build/plugins version', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(build(plugin('3.7.7')) + profile('p', managed(plugin('2.3.9')))));
  const { out } = detect(dir);
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.sites.find((s) => s.profile === 'p').effective, false);
}));

test('a parent profile literal is NOT shadowed by a child pluginManagement (managed loses to a plugin version)', () => withDir((dir) => {
  const app = layout(dir, { app: managed(plugin('3.7.7')), parent: profile('p', build(plugin('2.3.9'))) });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '2.3.9');
  assert.equal(out.swappable, false);
}));

test('P5: the child top-level munit.version beats a parent profile value (properties resolve against the app model)', () => withDir((dir) => {
  const app = layout(dir, {
    app: props({ 'munit.version': '3.0.0' }),
    parent: profile('p', props({ 'munit.version': '2.3.9' }) + build(plugin('${munit.version}'))),
  });
  const { out } = detect(app);
  assert.equal(out.munitVersion, '3.0.0');
  assert.equal(out.needsMunitBump, false);
  assert.equal(out.sites[0].propertyPom, join(app, 'pom.xml'));
}));

test('two profiles without an <id> get distinct sections', () => withDir((dir) => {
  writeFileSync(join(dir, 'pom.xml'), POM(
    `<profiles><profile>${build(plugin('2.3.9'))}</profile><profile>${build(plugin('2.3.18'))}</profile></profiles>`,
  ));
  const { out } = detect(dir);
  assert.deepEqual(out.sites.map((s) => s.section), ['profiles/#1/build/plugins', 'profiles/#2/build/plugins']);
}));

test('a literal in a parent profile is not swappable (shared ancestor) and the reason names the profile', () => withDir((dir) => {
  const app = layout(dir, { parent: profile('ci', build(plugin('2.3.9'))) });
  const { out } = detect(app);
  assert.equal(out.needsMunitBump, true);
  assert.equal(out.swappable, false);
  assert.match(out.sites[0].reason, /shared parent pom .* \(profile ci\)/);
}));
