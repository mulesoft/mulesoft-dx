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
  assert.match(ch2bare.reason, /defaults to Java 8 unless <javaVersion>/);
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
  assert.match(validateDeploymentValue('4.9.22', 'cloudhub2Deployment', '4.9.22', '17')[0], /defaults to Java 8/);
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
  assert.ok(log[0].changes.some((c) => /is shared with .*which was given '4\.9\.22:3-java17'/.test(c)));
}));

test('editPomRuntime no-op still surfaces WARN-only changes (regression: they used to be dropped)', () => withDir((dir) => {
  const p = join(dir, 'pom.xml');
  writeFileSync(p, pom('    <mule.maven.plugin.version>4.3.0</mule.maven.plugin.version>', `          <cloudHubDeployment>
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

// ── review follow-ups ────────────────────────────────────────────────────────
const classifyWith = (text, mule = '4.9.22', java = '17') => findDeploymentTargets(text).map((d) => classifyDeploymentTarget(d, mule, java));
const tmpPom = (dir, text) => { const p = join(dir, 'pom.xml'); writeFileSync(p, text); return p; };

test('chains: ${mv} → ${app.runtime} is aligned and never overwritten; ${app.runtime}:BUILD is version-aligned', () => withDir((dir) => {
  const text = pom('    <mv>${app.runtime}</mv>\n    <rtf>${app.runtime}:3-java17</rtf>\n    <rtf8>${app.runtime}:3-java8</rtf8>', `          <cloudhub2Deployment><muleVersion>\${mv}</muleVersion></cloudhub2Deployment>
          <runtimeFabricDeployment><muleVersion>\${rtf}</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>\${rtf8}</muleVersion></runtimeFabricDeployment>`);
  const [a, b, c] = classifyWith(text);
  assert.equal(a.status, 'aligned');
  assert.equal(b.status, 'aligned');
  assert.match(b.reason, /build number can't be verified/);
  assert.equal(c.status, 'stale');
  const p = tmpPom(dir, text);
  const log = [];
  editDeploymentMuleVersions(p, [{ id: 'cloudhub2Deployment#1', decision: 'set', to: '4.9.22:3-java17' }], '4.9.22', '17', log);
  assert.match(readFileSync(p, 'utf8'), /<mv>\$\{app\.runtime\}<\/mv>/); // link not severed
  assert.ok(log[0].changes.some((c2) => /follows \$\{app\.runtime\} — not overwritten/.test(c2)));
}));

test('chains: a write goes to the property holding the literal, not the intermediate link', () => withDir((dir) => {
  const text = pom('    <mv>${base}</mv>\n    <base>4.9.16:4</base>', `          <runtimeFabricDeployment><muleVersion>\${mv}</muleVersion></runtimeFabricDeployment>`);
  const [d] = findDeploymentTargets(text);
  assert.equal(d.resolved, '4.9.16:4');
  assert.equal(d.writeProperty, 'base');
  const p = tmpPom(dir, text);
  editDeploymentMuleVersions(p, [{ id: d.id, decision: 'set', to: '4.9.22:3-java17' }], '4.9.22', '17', []);
  const after = readFileSync(p, 'utf8');
  assert.match(after, /<mv>\$\{base\}<\/mv>/);
  assert.match(after, /<base>4\.9\.22:3-java17<\/base>/);
}));

test('chains: a broken link is unresolved and names it; a cycle does not hang', () => {
  const [a, b] = classifyWith(pom('    <mv>${nope}</mv>\n    <x>${y}</x>\n    <y>${x}</y>', `          <runtimeFabricDeployment><muleVersion>\${mv}</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>\${x}</muleVersion></runtimeFabricDeployment>`));
  assert.equal(a.status, 'unresolved');
  assert.match(a.reason, /\$\{nope\} \(reached via \$\{mv\}\).*parent POM/);
  assert.equal(b.status, 'unresolved');
});

test('profiles: top-level property wins for reading, every definition is written; another profile\'s property is invisible', () => withDir((dir) => {
  const text = `<project><properties><app.runtime>4.9.16</app.runtime><top>4.9.16:4</top></properties>
<profiles>
  <profile><id>a</id><properties><top>4.9.1:1</top><only.a>4.9.16:7</only.a></properties>
    <build><plugins><plugin><artifactId>mule-maven-plugin</artifactId><configuration>
      <runtimeFabricDeployment><muleVersion>\${top}</muleVersion></runtimeFabricDeployment>
      <cloudhub2Deployment><muleVersion>\${only.a}</muleVersion></cloudhub2Deployment>
    </configuration></plugin></plugins></build></profile>
  <profile><id>b</id>
    <build><plugins><plugin><artifactId>mule-maven-plugin</artifactId><configuration>
      <cloudhub2Deployment><muleVersion>\${only.a}</muleVersion></cloudhub2Deployment>
    </configuration></plugin></plugins></build></profile>
</profiles></project>`;
  const found = findDeploymentTargets(text);
  assert.equal(found[0].resolved, '4.9.16:4'); // top-level beats the profile's own
  assert.equal(found[1].resolved, '4.9.16:7'); // own profile
  assert.equal(found[2].resolved, null);       // profile a's property is not visible in b
  const p = tmpPom(dir, text);
  editDeploymentMuleVersions(p, [{ id: found[0].id, decision: 'set', to: '4.9.22:3-java17' }], '4.9.22', '17', []);
  const after = readFileSync(p, 'utf8');
  assert.match(after, /<top>4\.9\.22:3-java17<\/top><\/properties>\s*<profiles>/); // top-level edited
  assert.match(after, /<top>4\.9\.22:3-java17<\/top><only\.a>/); // and the profile's own copy — every definition gets the value
}));

test('semantic tag on a non-CH1 element is stale; a newer tag is `newer`, not prompted, INFO only', () => withDir((dir) => {
  const text = pom('', `          <runtimeFabricDeployment><muleVersion>4.9-java17</muleVersion></runtimeFabricDeployment>
          <armDeployment><muleVersion>4.9-java17</muleVersion></armDeployment>
          <runtimeFabricDeployment><muleVersion>4.9.24:18-java17</muleVersion></runtimeFabricDeployment>
          <cloudHubDeployment><muleVersion>4.10-java17</muleVersion></cloudHubDeployment>
          <runtimeFabricDeployment><muleVersion>4.9.24:18-java11</muleVersion></runtimeFabricDeployment>`);
  const [rtf, arm, newer, newerLine, mixed] = classifyWith(text);
  assert.equal(rtf.status, 'stale');
  assert.match(rtf.reason, /CloudHub 1\.0 semantic tag/);
  assert.match(rtf.suggestion.template, /^4\.9\.22:<build>-java17$/);
  assert.equal(arm.status, 'stale');
  assert.equal(arm.suggestion.value, '4.9.22');
  assert.equal(newer.status, 'newer');
  assert.equal(newer.suggestion, undefined);
  assert.equal(newerLine.status, 'newer');
  assert.equal(mixed.status, 'stale'); // newer version AND wrong Java → a real problem remains
  const p = tmpPom(dir, text);
  const log = [];
  editDeploymentMuleVersions(p, [], '4.9.22', '17', log);
  const ch = log[0].changes;
  assert.ok(ch.some((c) => /^INFO: .*4\.9\.24:18-java17.*newer than the target/.test(c)));
  assert.ok(!ch.some((c) => /^WARN: .*4\.9\.24:18-java17 /.test(c)));
}));

test('edit: "written as supplied" WARN only when the write happens; empty `to` gets its own WARN', () => withDir((dir) => {
  const text = pom('    <shared>4.9.16:4</shared>', `          <runtimeFabricDeployment><muleVersion>\${shared}</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>\${shared}</muleVersion></runtimeFabricDeployment>
          <cloudhub2Deployment><muleVersion>\${app.runtime}</muleVersion></cloudhub2Deployment>
          <armDeployment><muleVersion>4.9.16</muleVersion></armDeployment>`);
  const p = tmpPom(dir, text);
  const log = [];
  editDeploymentMuleVersions(p, [
    { id: 'runtimeFabricDeployment#1', decision: 'set', to: '4.9.21:3-java11' },
    { id: 'runtimeFabricDeployment#2', decision: 'set', to: '4.9.20:1-java11' }, // conflicts → not written
    { id: 'cloudhub2Deployment#1', decision: 'set', to: 'latest' },              // app.runtime → not written
    { id: 'armDeployment#1', decision: 'set', to: '  ' },                         // empty
  ], '4.9.22', '17', log);
  const ch = log[0].changes;
  assert.ok(ch.some((c) => /^WARN: runtimeFabricDeployment#1: .*asks for 4\.9\.21.*written as supplied/.test(c)));
  assert.ok(!ch.some((c) => /runtimeFabricDeployment#2: .*written as supplied/.test(c)));
  assert.ok(ch.some((c) => /runtimeFabricDeployment#2: .*not written/.test(c)));
  assert.ok(!ch.some((c) => /cloudhub2Deployment#1: .*written as supplied/.test(c)));
  assert.ok(ch.some((c) => /armDeployment#1: decision 'set' has no value — nothing written/.test(c)));
}));

test('edit: unknown formats go through `set`; multi-line values, CRLF and pluginManagement are handled', () => withDir((dir) => {
  const text = pom('', `          <runtimeFabricDeployment>
            <muleVersion>
              4.9.16:4
            </muleVersion>
          </runtimeFabricDeployment>
          <cloudhub2Deployment><muleVersion>4.13.0-SNAPSHOT</muleVersion></cloudhub2Deployment>`).replace(/\n/g, '\r\n');
  const found = findDeploymentTargets(text);
  assert.equal(found[0].muleVersion, '4.9.16:4');
  assert.equal(classifyWith(text)[1].status, 'unknown');
  const p = tmpPom(dir, text);
  editDeploymentMuleVersions(p, [
    { id: found[0].id, decision: 'set', to: '4.9.22:3-java17' },
    { id: found[1].id, decision: 'set', to: '4.9.22:3-java17' },
  ], '4.9.22', '17', []);
  const after = readFileSync(p, 'utf8');
  assert.equal((after.match(/\r\n/g) || []).length, (text.match(/\r\n/g) || []).length - 2); // CRLF elsewhere preserved (the 2 inside the replaced multi-line value go)
  assert.ok(!/[^\r]\n/.test(after)); // no bare LF introduced
  assert.equal((after.match(/4\.9\.22:3-java17/g) || []).length, 2);
  assert.ok(!/SNAPSHOT/.test(after));

  const managed = `<project><build><pluginManagement><plugins><plugin><artifactId>mule-maven-plugin</artifactId><configuration>
    <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment></configuration></plugin></plugins></pluginManagement></build></project>`;
  assert.equal(findDeploymentTargets(managed).length, 1);
}));

test('validateDeploymentValue: semantic branch', () => {
  assert.match(validateDeploymentValue('4.9-java17', 'runtimeFabricDeployment', '4.9.22', '17')[0], /CloudHub 1\.0 semantic tag/);
  assert.deepEqual(validateDeploymentValue('4.9-java17', 'cloudHubDeployment', '4.9.22', '17'), []);
  assert.match(validateDeploymentValue('4.8-java17', 'cloudHubDeployment', '4.9.22', '17')[0], /tracks 4\.8/);
  assert.match(validateDeploymentValue('4.9-java8', 'cloudHubDeployment', '4.9.22', '17')[0], /Java 8/);
});

function spawnScript(dir, script, args, { input, env } = {}) {
  try {
    const out = execFileSync('node', [join(SKILL_DIR, 'scripts', script), ...args], { cwd: dir, encoding: 'utf8', input, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) { return { code: e.status, out: e.stdout, err: e.stderr }; }
}
const seed = (dir, extraPom = '') => {
  mkdirSync(join(dir, 'tmp'));
  writeFileSync(join(dir, 'pom.xml'), extraPom || pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          <cloudHubDeployment><muleVersion>4.9-java17</muleVersion></cloudHubDeployment>`));
  writeFileSync(join(dir, 'tmp/upgrade-targets.json'), JSON.stringify({ mule: { to: '4.9.22' }, java: { to: '17' } }));
};

test('detect script: exit 1 on missing inputs and on a failed write; env paths resolve against projectDir; <parent> noted', () => withDir((dir) => {
  assert.equal(spawnScript(dir, 'detect_deployment_targets.mjs', ['.']).code, 1); // nothing there
  seed(dir);
  // a path under a regular file cannot be created → write fails → exit 1
  writeFileSync(join(dir, 'blocker'), 'x');
  const bad = spawnScript(dir, 'detect_deployment_targets.mjs', ['.'], { env: { DEPLOYMENT_TARGETS_FILE: 'blocker/out.json' } });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Failed to write/);
  // run from a different cwd: relative env paths follow projectDir, not cwd
  const other = mkdtempSync(join(tmpdir(), 'deploy-cwd-'));
  try {
    const ok = execFileSync('node', [join(SKILL_DIR, 'scripts/detect_deployment_targets.mjs'), dir], { cwd: other, encoding: 'utf8', env: { ...process.env, DEPLOYMENT_TARGETS_FILE: 'tmp/custom.json' } });
    assert.match(ok, /needsDecision=1/);
    assert.ok(JSON.parse(readFileSync(join(dir, 'tmp/custom.json'), 'utf8')).targets.length === 2);
  } finally { rmSync(other, { recursive: true, force: true }); }
  writeFileSync(join(dir, 'pom.xml'), pom('', '').replace('<modelVersion>', '<parent><groupId>g</groupId><artifactId>a</artifactId><version>1</version></parent><modelVersion>'));
  const withParent = spawnScript(dir, 'detect_deployment_targets.mjs', ['.']);
  assert.match(withParent.out, /note: pom\.xml declares a <parent>/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'tmp/deployment-targets.json'), 'utf8')).warnings.length, 1);
}));

test('deployment_decisions: validate and record, quoting-proof; bad input writes nothing', () => withDir((dir) => {
  seed(dir);
  assert.equal(spawnScript(dir, 'detect_deployment_targets.mjs', ['.']).code, 0);
  const v = spawnScript(dir, 'deployment_decisions.mjs', ['validate', '.'], { input: `runtimeFabricDeployment#1 4.9.21:3-java11\ncloudHubDeployment#1 4.9-java17\n` });
  const res = JSON.parse(v.out);
  assert.equal(res[0].warnings.length, 2);
  assert.deepEqual(res[1].warnings, []);
  const nasty = `4.9.22:3-java17 ' " \\ $(x)`;
  const r = spawnScript(dir, 'deployment_decisions.mjs', ['record', '.'], { input: `runtimeFabricDeployment#1 set ${nasty}\ncloudHubDeployment#1 keep\n` });
  assert.equal(r.code, 0);
  const saved = JSON.parse(readFileSync(join(dir, 'tmp/upgrade-targets.json'), 'utf8'));
  assert.deepEqual(saved.deploymentTargets, [{ id: 'runtimeFabricDeployment#1', decision: 'set', to: nasty }, { id: 'cloudHubDeployment#1', decision: 'keep' }]);
  assert.equal(saved.mule.to, '4.9.22'); // rest of the file preserved
  const before = readFileSync(join(dir, 'tmp/upgrade-targets.json'), 'utf8');
  for (const input of ['nope#1 keep\n', 'runtimeFabricDeployment#1 set\n', 'runtimeFabricDeployment#1 maybe\n', '']) {
    assert.equal(spawnScript(dir, 'deployment_decisions.mjs', ['record', '.'], { input }).code, 1, JSON.stringify(input));
  }
  assert.equal(readFileSync(join(dir, 'tmp/upgrade-targets.json'), 'utf8'), before);
}));

test('pre-release target (4.9.25-rc1): older tags are stale, not "newer"; genuinely newer still is', () => {
  const text = pom('', `          <runtimeFabricDeployment><muleVersion>4.9.16:4-java17</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>4.9.16:4</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>4.9.26:1-java17</muleVersion></runtimeFabricDeployment>
          <runtimeFabricDeployment><muleVersion>4.9.25:1-java17</muleVersion></runtimeFabricDeployment>
          <armDeployment><muleVersion>4.9.25-rc1</muleVersion></armDeployment>`);
  const [old, oldJ8, newer, sameCore, exact] = classifyWith(text, '4.9.25-rc1', '17');
  assert.equal(old.status, 'stale');
  assert.match(old.reason, /asks for 4\.9\.16, target is 4\.9\.25-rc1/);
  assert.equal(oldJ8.status, 'stale');
  assert.doesNotMatch(oldJ8.reason, /newer/);
  assert.equal(newer.status, 'newer');
  assert.equal(sameCore.status, 'stale'); // GA tag vs RC target: not silently "aligned"
  assert.equal(exact.status, 'unknown'); // a pre-release isn't a recognized tag format — never edited
});

test('property defined in several profiles: one set writes every definition; any stale definition makes the tag stale', () => withDir((dir) => {
  const prof = (id) => `<profile><id>${id}</id><properties><mv>4.9.16:3-java17</mv></properties>
    <build><plugins><plugin><artifactId>mule-maven-plugin</artifactId><configuration>
      <runtimeFabricDeployment><muleVersion>\${mv}</muleVersion></runtimeFabricDeployment>
    </configuration></plugin></plugins></build></profile>`;
  const text = `<project><properties><app.runtime>4.9.16</app.runtime></properties><profiles>${prof('dev')}${prof('prod')}</profiles></project>`;
  const found = findDeploymentTargets(text);
  assert.deepEqual(found.map((f) => f.id), ['runtimeFabricDeployment@dev#1', 'runtimeFabricDeployment@prod#1']);
  const p = tmpPom(dir, text);
  const log = [];
  editDeploymentMuleVersions(p, [
    { id: found[0].id, decision: 'set', to: '4.9.22:18-java17' },
    { id: found[1].id, decision: 'set', to: '4.9.22:18-java17' }, // same value: no conflict
  ], '4.9.22', '17', log);
  const after = readFileSync(p, 'utf8');
  assert.equal((after.match(/<mv>4\.9\.22:18-java17<\/mv>/g) || []).length, 2);
  assert.ok(!/4\.9\.16:3/.test(after));
  assert.ok(!log[0].changes.some((c) => /^WARN/.test(c)), JSON.stringify(log[0].changes));
  // different values for the same property: first wins, the second is refused with an accurate message
  writeFileSync(p, text);
  const log2 = [];
  editDeploymentMuleVersions(p, [
    { id: found[0].id, decision: 'set', to: '4.9.22:18-java17' },
    { id: found[1].id, decision: 'set', to: '4.9.22:19-java17' },
  ], '4.9.22', '17', log2);
  assert.ok(log2[0].changes.some((c) => /is shared with runtimeFabricDeployment@dev#1/.test(c)));
}));

test('classify: a tag is as stale as its worst definition (top level aligned, a profile stale)', () => {
  const text = `<project><properties><app.runtime>4.9.22</app.runtime><mv>4.9.22:3-java17</mv></properties><profiles>
    <profile><id>prod</id><properties><mv>4.9.16:3-java17</mv></properties></profile></profiles>
    <build><plugins><plugin><artifactId>mule-maven-plugin</artifactId><configuration>
      <runtimeFabricDeployment><muleVersion>\${mv}</muleVersion></runtimeFabricDeployment>
    </configuration></plugin></plugins></build></project>`;
  const [c] = classifyWith(text);
  assert.equal(c.status, 'stale');
  assert.match(c.reason, /another definition of \$\{mv\} is '4\.9\.16:3-java17'/);
});
