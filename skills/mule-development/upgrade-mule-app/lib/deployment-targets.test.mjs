// Run: node --test skills/mule-development/upgrade-mule-app/lib/deployment-targets.test.mjs
//
// Deployment-target <muleVersion> (mule-maven-plugin): detect, classify, and write
// ONLY operator-supplied values. The skill must never derive a deployment value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  findDeploymentTargets,
  parseDeploymentVersion,
  classifyDeploymentTarget,
  validateDeploymentValue,
  editDeploymentMuleVersions,
  editPomRuntime,
} from './pom-edit.mjs';

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-tags-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const pom = (props, deployments, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <properties>
    <app.runtime>4.9.16</app.runtime>
${props}
  </properties>
  <build>
    <plugins>
      <plugin>
        <groupId>org.mule.tools.maven</groupId>
        <artifactId>mule-maven-plugin</artifactId>
        <version>4.3.0</version>
        <configuration>
${deployments}
        </configuration>
      </plugin>
    </plugins>
  </build>
${extra}
</project>
`;

const T = (mule = '4.9.22', java = '17') => [mule, java];
const classifyAll = (text, ...t) => findDeploymentTargets(text).map((d) => classifyDeploymentTarget(d, ...T(...t)));

test('parseDeploymentVersion: recognized formats and nothing else', () => {
  assert.deepEqual(parseDeploymentVersion('4.9.24:18-java17'), { format: 'image', version: '4.9.24', line: '4.9', build: '18', channel: 'lts', java: '17' });
  assert.equal(parseDeploymentVersion('4.13.2:19e-java17').channel, 'edge');
  assert.equal(parseDeploymentVersion('4.9.16:4').java, null);
  assert.deepEqual(parseDeploymentVersion('4.9-java17'), { format: 'semantic', version: null, line: '4.9', build: null, channel: 'lts', java: '17' });
  assert.equal(parseDeploymentVersion('4.6-e-java17').channel, 'edge');
  assert.equal(parseDeploymentVersion('4.9.22').format, 'exact');
  assert.equal(parseDeploymentVersion('4.4.0-20230317').format, 'dated');
  for (const bad of ['4', '4.13.0-SNAPSHOT', '', 'latest', '4.9.22:x-java17', ' 4.9 ']) {
    assert.equal(parseDeploymentVersion(bad).format, 'unrecognized', bad);
  }
});

test('the reported case: RTF 4.9.16:4 is stale, CH1 4.9-java17 is already aligned', () => {
  const text = pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          <cloudHubDeployment><muleVersion>4.9-java17</muleVersion></cloudHubDeployment>`);
  const [rtf, ch1] = classifyAll(text);
  assert.equal(rtf.id, 'runtimeFabricDeployment#1');
  assert.equal(rtf.status, 'stale');
  assert.match(rtf.reason, /asks for 4\.9\.16, target is 4\.9\.22/);
  assert.match(rtf.reason, /Java 8/); // no -javaNN suffix → Java 8
  assert.equal(rtf.suggestion.value, null, 'build number must never be invented');
  assert.equal(rtf.suggestion.template, '4.9.22:<build>-java17');
  assert.equal(ch1.status, 'aligned');
});

test('classify: ${app.runtime} aligned, undefined ${prop} unresolved, defined ${prop} resolved, junk unknown', () => {
  const text = pom('    <ch2.version>4.9.22:3-java17</ch2.version>', `          <cloudhub2Deployment><muleVersion>\${app.runtime}</muleVersion></cloudhub2Deployment>
          <cloudhub2Deployment><muleVersion>\${ch2.version}</muleVersion></cloudhub2Deployment>
          <armDeployment><muleVersion>\${MULE_VERSION}</muleVersion></armDeployment>
          <standaloneDeployment><muleVersion>4.13.0-SNAPSHOT</muleVersion></standaloneDeployment>`);
  const [a, b, c, d] = classifyAll(text);
  assert.deepEqual([a.status, b.status, c.status, d.status], ['aligned', 'aligned', 'unresolved', 'unknown']);
  assert.equal(b.id, 'cloudhub2Deployment#2');
  assert.equal(b.resolved, '4.9.22:3-java17');
});

test('classify: Java and line mismatches, bare version on image targets, Edge hint', () => {
  const text = pom('', `          <cloudHubDeployment><muleVersion>4.6-java8</muleVersion></cloudHubDeployment>
          <cloudhub2Deployment><muleVersion>4.9.22</muleVersion></cloudhub2Deployment>
          <cloudhub2Deployment><muleVersion>4.9.22</muleVersion><javaVersion>17</javaVersion></cloudhub2Deployment>
          <runtimeFabricDeployment><muleVersion>4.9.16:2e-java17</muleVersion></runtimeFabricDeployment>
          <armDeployment><muleVersion>4.9.22</muleVersion></armDeployment>`);
  const [ch1, ch2bare, ch2java, rtfEdge, arm] = classifyAll(text);
  assert.equal(ch1.status, 'stale');
  assert.equal(ch1.suggestion.value, '4.9-java17'); // fully derivable
  assert.equal(ch2bare.status, 'stale');
  assert.match(ch2bare.reason, /defaults to Edge \+ Java 8/);
  assert.equal(ch2java.status, 'aligned');
  assert.match(rtfEdge.suggestion.hint, /Edge/);
  assert.equal(rtfEdge.suggestion.template, '4.9.22:<build>e-java17');
  assert.equal(arm.status, 'aligned');
});

test('find: commented-out deployments and plugins are skipped; profiles get their own ids', () => {
  const text = pom('', `          <!-- <runtimeFabricDeployment><muleVersion>4.4.0</muleVersion></runtimeFabricDeployment> -->
          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>`, `  <profiles>
    <profile>
      <id>prod</id>
      <build><plugins>
        <plugin>
          <groupId>org.mule.tools.maven</groupId>
          <artifactId>mule-maven-plugin</artifactId>
          <configuration>
            <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          </configuration>
        </plugin>
        <!-- <plugin><artifactId>mule-maven-plugin</artifactId><configuration><cloudHubDeployment><muleVersion>3.9.0</muleVersion></cloudHubDeployment></configuration></plugin> -->
      </plugins></build>
    </profile>
  </profiles>`);
  const found = findDeploymentTargets(text);
  assert.deepEqual(found.map((d) => d.id), ['runtimeFabricDeployment#1', 'runtimeFabricDeployment@prod#1']);
  assert.equal(found[1].profile, 'prod');
  assert.ok(found[0].line > 0);
});

test('find: muleVersion outside mule-maven-plugin is ignored', () => {
  const text = `<project><build><plugins><plugin><artifactId>other-plugin</artifactId><configuration><cloudHubDeployment><muleVersion>4.1.1</muleVersion></cloudHubDeployment></configuration></plugin></plugins></build></project>`;
  assert.deepEqual(findDeploymentTargets(text), []);
});

test('validateDeploymentValue: flags off-target / unusual values, passes good ones', () => {
  assert.deepEqual(validateDeploymentValue('4.9.22:3-java17', 'runtimeFabricDeployment', '4.9.22', '17'), []);
  assert.deepEqual(validateDeploymentValue('4.9-java17', 'cloudHubDeployment', '4.9.22', '17'), []);
  assert.match(validateDeploymentValue('4.9.21:3-java17', 'runtimeFabricDeployment', '4.9.22', '17')[0], /asks for 4\.9\.21/);
  assert.match(validateDeploymentValue('4.9.22:3-java11', 'runtimeFabricDeployment', '4.9.22', '17')[0], /Java 11/);
  assert.match(validateDeploymentValue('4.9.22', 'cloudhub2Deployment', '4.9.22', '17')[0], /Edge \+ Java 8/);
  assert.match(validateDeploymentValue('latest', 'cloudhub2Deployment', '4.9.22', '17')[0], /not a recognized/);
});

test('edit: writes exactly the supplied values (literal + via property), leaves everything else byte-identical', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  const before = pom('    <rtf.version>4.9.16:4</rtf.version>', `          <!-- <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment> -->
          <runtimeFabricDeployment>
            <muleVersion>4.9.16:4</muleVersion>
          </runtimeFabricDeployment>
          <cloudhub2Deployment><muleVersion>\${rtf.version}</muleVersion></cloudhub2Deployment>
          <cloudHubDeployment><muleVersion>4.9-java17</muleVersion></cloudHubDeployment>`);
  writeFileSync(p, before);
  const log = [];
  editDeploymentMuleVersions(p, [
    { id: 'runtimeFabricDeployment#1', decision: 'set', to: '4.9.22:3-java17' },
    { id: 'cloudhub2Deployment#1', decision: 'set', to: '4.9.22:5-java17' },
  ], '4.9.22', '17', log);
  const after = readFileSync(p, 'utf8');
  const expected = before
    .replace('            <muleVersion>4.9.16:4</muleVersion>', '            <muleVersion>4.9.22:3-java17</muleVersion>')
    .replace('<rtf.version>4.9.16:4</rtf.version>', '<rtf.version>4.9.22:5-java17</rtf.version>');
  assert.equal(after, expected);
  assert.match(after, /<!-- <runtimeFabricDeployment><muleVersion>4\.9\.16:4/); // comment untouched
  assert.equal(log[0].status, 'applied');
  assert.ok(!log[0].changes.some((c) => c.startsWith('WARN')), log[0].changes.join('\n'));
}));

test('edit: no decision / remind / keep → nothing written; WARN for remind + missing, INFO for keep', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  const before = pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          <cloudhub2Deployment><muleVersion>4.9.16:4</muleVersion></cloudhub2Deployment>
          <armDeployment><muleVersion>4.9.16</muleVersion></armDeployment>
          <standaloneDeployment><muleVersion>\${MULE_VERSION}</muleVersion></standaloneDeployment>`);
  writeFileSync(p, before);
  const log = [];
  editDeploymentMuleVersions(p, [
    { id: 'cloudhub2Deployment#1', decision: 'keep' },
    { id: 'armDeployment#1', decision: 'remind' },
  ], '4.9.22', '17', log);
  assert.equal(readFileSync(p, 'utf8'), before);
  const ch = log[0].changes;
  assert.equal(log[0].status, 'no-op');
  assert.ok(ch.some((c) => /^WARN: runtimeFabricDeployment muleVersion=4\.9\.16:4 .*not aligned/.test(c)), ch.join('\n'));
  assert.ok(ch.some((c) => /^INFO: cloudhub2Deployment .*kept by operator/.test(c)));
  assert.ok(ch.some((c) => /^WARN: armDeployment .*not aligned/.test(c)));
  assert.ok(ch.some((c) => /^WARN: standaloneDeployment .*can't be checked/.test(c)));
}));

test('edit: an off-target supplied value is written as given, with a WARN', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  writeFileSync(p, pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>`));
  const log = [];
  editDeploymentMuleVersions(p, [{ id: 'runtimeFabricDeployment#1', decision: 'set', to: '4.9.21:2-java17' }], '4.9.22', '17', log);
  assert.match(readFileSync(p, 'utf8'), /<muleVersion>4\.9\.21:2-java17<\/muleVersion>/);
  assert.ok(log[0].changes.some((c) => /WARN: runtimeFabricDeployment#1: .*asks for 4\.9\.21.*written as supplied/.test(c)));
}));

test('edit: ${app.runtime} is never overwritten; conflicting values for a shared property are refused', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  const before = pom('    <dep.v>4.9.16:4</dep.v>', `          <runtimeFabricDeployment><muleVersion>\${app.runtime}</muleVersion></runtimeFabricDeployment>
          <cloudhub2Deployment><muleVersion>\${dep.v}</muleVersion></cloudhub2Deployment>
          <cloudhub2Deployment><muleVersion>\${dep.v}</muleVersion></cloudhub2Deployment>`);
  writeFileSync(p, before);
  const log = [];
  editDeploymentMuleVersions(p, [
    { id: 'runtimeFabricDeployment#1', decision: 'set', to: '4.9.22:3-java17' },
    { id: 'cloudhub2Deployment#1', decision: 'set', to: '4.9.22:3-java17' },
    { id: 'cloudhub2Deployment#2', decision: 'set', to: '4.9.22:9-java17' },
  ], '4.9.22', '17', log);
  const after = readFileSync(p, 'utf8');
  assert.match(after, /<app\.runtime>4\.9\.16<\/app\.runtime>/);
  assert.match(after, /<dep\.v>4\.9\.22:3-java17<\/dep\.v>/);
  assert.ok(log[0].changes.some((c) => /follows \$\{app\.runtime\} — not overwritten/.test(c)));
  assert.ok(log[0].changes.some((c) => /already set to '4\.9\.22:3-java17'/.test(c)));
}));

test('editPomRuntime no-op still surfaces WARN-only changes (regression: they used to be dropped)', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  writeFileSync(p, pom('    <mule.maven.plugin.version>4.3.0</mule.maven.plugin.version>'.replace('4.9.16', '4.9.22'), `          <cloudHubDeployment>
            <muleVersion>4.9-java17</muleVersion>
            <properties><maven.compiler.release>8</maven.compiler.release></properties>
          </cloudHubDeployment>`).replace('<app.runtime>4.9.16</app.runtime>', '<app.runtime>4.9.22</app.runtime>'));
  const log = [];
  editPomRuntime(p, '4.9.22', '17', '4.3.0', log);
  const e = log.find((x) => x.file === p && 'changes' in x);
  assert.equal(e.status, 'no-op');
  assert.ok(e.changes.some((c) => /maven\.compiler\.release=8 left unchanged/.test(c)), JSON.stringify(e));
}));

test('scripts: detect_deployment_targets → operator decisions → apply_runtime_bump end-to-end', () => withDir((dir) => {
  mkdirSync(join(dir, 'tmp'));
  writeFileSync(join(dir, 'pom.xml'), pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          <cloudHubDeployment><muleVersion>4.9-java17</muleVersion></cloudHubDeployment>`));
  writeFileSync(join(dir, 'mule-artifact.json'), JSON.stringify({ minMuleVersion: '4.9.0' }));
  const targets = { mule: { to: '4.9.22' }, java: { to: '17' }, muleMavenPlugin: { to: '4.6.0' }, munit: { to: null, skipped: true } };
  writeFileSync(join(dir, 'tmp/upgrade-targets.json'), JSON.stringify(targets));
  const run = (s) => execFileSync('node', [join(SKILL_DIR, 'scripts', s), '.'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const out = run('detect_deployment_targets.mjs');
  assert.match(out, /needsDecision=1/);
  const det = JSON.parse(readFileSync(join(dir, 'tmp/deployment-targets.json'), 'utf8'));
  assert.deepEqual(det.targets.map((t) => t.status), ['stale', 'aligned']);
  targets.deploymentTargets = [{ id: det.targets[0].id, decision: 'set', to: '4.9.22:3-java17' }];
  writeFileSync(join(dir, 'tmp/upgrade-targets.json'), JSON.stringify(targets));
  const res = JSON.parse(run('apply_runtime_bump.mjs'));
  const pomAfter = readFileSync(join(dir, 'pom.xml'), 'utf8');
  assert.match(pomAfter, /<muleVersion>4\.9\.22:3-java17<\/muleVersion>/);
  assert.match(pomAfter, /<muleVersion>4\.9-java17<\/muleVersion>/);
  assert.match(pomAfter, /<app\.runtime>4\.9\.22<\/app\.runtime>/);
  const dep = res.applied.find((x) => x.scope === 'deployment-targets');
  assert.equal(dep.status, 'applied');
  assert.ok(!dep.changes.some((c) => c.startsWith('WARN')));
}));
