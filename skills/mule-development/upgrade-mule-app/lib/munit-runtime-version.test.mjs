// Run: node --test skills/mule-development/upgrade-mule-app/lib/munit-runtime-version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editMunitRuntimeVersion } from './pom-edit.mjs';

const PLUGIN = (inner = '') =>
  `<plugin><groupId>com.mulesoft.munit.tools</groupId><artifactId>munit-maven-plugin</artifactId><version>3.4.0</version>${inner}</plugin>`;
const POM = (body, props = '<app.runtime>4.9.16</app.runtime>') =>
  `<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>app</artifactId><version>1.0.0</version>` +
  `<properties>${props}</properties>${body}</project>`;
const RV = '<runtimeVersion>${app.runtime}</runtimeVersion>';

function run(pomText, target = '4.9.22') {
  const dir = mkdtempSync(join(tmpdir(), 'munit-rv-'));
  try {
    const pom = join(dir, 'pom.xml');
    writeFileSync(pom, pomText);
    const log = [];
    editMunitRuntimeVersion(pom, target, log);
    return { out: readFileSync(pom, 'utf8'), log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const inserted = (log) => log.filter((e) => e.changes?.[0]?.includes('(inserted)'));
const count = (s, re) => (s.match(re) || []).length;

test('inserts runtimeVersion into every munit block: pluginManagement + two profiles', () => {
  const profile = (id) =>
    `<profile><id>${id}</id><activation><activeByDefault>true</activeByDefault></activation>` +
    `<build><plugins>${PLUGIN()}</plugins></build></profile>`;
  const pom = POM(
    `<build><pluginManagement><plugins>${PLUGIN()}</plugins></pluginManagement></build>` +
      `<profiles>${profile('DeploymentToExchange')}${profile('DeploymentToCloudHubOrLocal')}</profiles>`
  );
  const { out, log } = run(pom);
  assert.equal(count(out, /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 3);
  // every munit block individually carries it (not three in one block)
  for (const m of out.matchAll(/<plugin>[\s\S]*?<\/plugin>/g)) assert.match(m[0], /<runtimeVersion>/);
  assert.equal(count(out, /<configuration>/g), 3);
  // one log entry per block
  assert.equal(inserted(log).length, 3);
});

test('adds to existing <configuration> in some blocks and creates it in others', () => {
  const pom = POM(
    `<build><plugins>${PLUGIN('<configuration><foo>1</foo></configuration>')}${PLUGIN()}</plugins></build>`
  );
  const { out } = run(pom);
  assert.equal(count(out, /<runtimeVersion>/g), 2);
  assert.equal(count(out, /<configuration>/g), 2);
  assert.match(out, /<foo>1<\/foo>/);
});

test('property-reference behavior unchanged: bumps the referenced property once', () => {
  const pom = POM(
    `<build><plugins>${PLUGIN('<configuration><runtimeVersion>${munit.runtime}</runtimeVersion></configuration>')}</plugins></build>`,
    '<munit.runtime>4.9.16</munit.runtime>'
  );
  const { out } = run(pom);
  assert.match(out, /<munit\.runtime>4\.9\.22<\/munit\.runtime>/);
  assert.equal(count(out, /<runtimeVersion>/g), 1);
});

test('literal pin behavior unchanged: left untouched', () => {
  const lit = '<configuration><runtimeVersion>4.9.0</runtimeVersion></configuration>';
  const pom = POM(`<build><plugins>${PLUGIN(lit)}</plugins></build>`);
  const { out, log } = run(pom);
  assert.equal(out, pom);
  assert.ok(log.some((e) => /literal pin/.test(e.reason)));
});

test('mixed blocks: literal pin is kept, the other block still gets the reference', () => {
  const lit = '<configuration><runtimeVersion>4.9.0</runtimeVersion></configuration>';
  const pom = POM(`<build><plugins>${PLUGIN(lit)}${PLUGIN()}</plugins></build>`);
  const { out } = run(pom);
  assert.match(out, /<runtimeVersion>4\.9\.0<\/runtimeVersion>/);
  assert.equal(count(out, /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 1);
});

test('no munit block: no-op', () => {
  const pom = POM('<build><plugins></plugins></build>');
  const { out, log } = run(pom);
  assert.equal(out, pom);
  assert.equal(log[0].status, 'no-op');
});

const MULTILINE_POM = (pluginInner, eol = '\n') =>
  [
    '<project>',
    '  <properties><app.runtime>4.9.16</app.runtime></properties>',
    '  <build><plugins>',
    '    <plugin>',
    '      <artifactId>munit-maven-plugin</artifactId>',
    '      <version>3.4.0</version>',
    ...(pluginInner ? [pluginInner] : []),
    '    </plugin>',
    '  </plugins></build>',
    '</project>',
    '',
  ].join(eol);

test('existing <configuration> with attributes: runtimeVersion goes inside it, no second <configuration>', () => {
  const { out } = run(MULTILINE_POM('      <configuration combine.self="override"><x>1</x></configuration>'));
  assert.equal(count(out, /<configuration[ >]/g), 1);
  assert.match(out, /<configuration combine\.self="override">\s*<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/);
});

test('self-closing <configuration/> is expanded rather than duplicated', () => {
  const { out } = run(MULTILINE_POM('      <configuration/>'));
  assert.equal(count(out, /<configuration/g), 1);
  assert.doesNotMatch(out, /<configuration\/>/);
  assert.equal(count(out, /<runtimeVersion>/g), 1);
});

test('plugin-level <configuration> is used even when an execution <configuration> comes first', () => {
  const { out } = run(
    MULTILINE_POM(
      '      <executions><execution><configuration><y>1</y></configuration></execution></executions>\n' +
        '      <configuration><x>1</x></configuration>'
    )
  );
  const executions = out.match(/<executions>[\s\S]*<\/executions>/)[0];
  assert.doesNotMatch(executions, /runtimeVersion/);
  assert.match(out.replace(executions, ''), /<runtimeVersion>/);
});

test('a commented-out runtimeVersion does not count as a pin', () => {
  const { out } = run(
    MULTILINE_POM('      <configuration>\n        <!-- <runtimeVersion>4.9.0</runtimeVersion> -->\n      </configuration>')
  );
  assert.equal(count(out.replace(/<!--[\s\S]*?-->/g, ''), /<runtimeVersion>\$\{app\.runtime\}/g), 1);
});

for (const [form, commented] of [
  ['self-closing', '<!-- <runtimeVersion/> -->'],
  ['empty pair', '<!-- <runtimeVersion></runtimeVersion> -->'],
]) {
  test(`a commented-out ${form} runtimeVersion is left alone and a real one is inserted`, () => {
    const { out, log } = run(MULTILINE_POM(`      <configuration>\n        ${commented}\n      </configuration>`));
    assert.ok(out.includes(commented), 'the comment is untouched');
    assert.equal(count(out.replace(/<!--[\s\S]*?-->/g, ''), /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 1);
    assert.equal(inserted(log).length, 1);
  });
}

test('a runtimeVersion only inside <executions> is ignored: the plugin-level config still gets one', () => {
  const executions = '<executions><execution><configuration><runtimeVersion>4.9.0</runtimeVersion></configuration></execution></executions>';
  const { out, log } = run(POM(`<build><plugins>${PLUGIN(executions)}</plugins></build>`));
  assert.ok(out.includes(executions), 'the execution-level setting is untouched');
  assert.equal(count(out.replace(executions, ''), /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 1);
  assert.equal(inserted(log).length, 1);
});

test('an empty runtimeVersion only inside <executions> is left alone and a plugin-level one is inserted', () => {
  const executions = '<executions><execution><configuration><runtimeVersion/></configuration></execution></executions>';
  const { out } = run(POM(`<build><plugins>${PLUGIN(executions)}</plugins></build>`));
  assert.ok(out.includes(executions));
  assert.equal(count(out.replace(executions, ''), /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 1);
});

test('a commented-out munit-maven-plugin block is ignored', () => {
  const commented = `<!-- ${PLUGIN()} -->`;
  const pom = POM(`<build><plugins>${commented}</plugins></build>`);
  const { out, log } = run(pom);
  assert.equal(out, pom);
  assert.equal(log[0].status, 'no-op');
});

test('indentation follows the POM: spaces, and CRLF stays CRLF', () => {
  const { out } = run(MULTILINE_POM('', '\r\n'));
  assert.doesNotMatch(out, /[^\r]\n/);
  assert.match(out, /\r\n      <configuration>\r\n        <runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>\r\n      <\/configuration>\r\n    <\/plugin>/);
});

test('property reference without a target runtime warns and changes nothing', () => {
  const pom = POM(
    `<build><plugins>${PLUGIN('<configuration><runtimeVersion>${munit.runtime}</runtimeVersion></configuration>')}</plugins></build>`,
    '<munit.runtime>4.9.16</munit.runtime>'
  );
  const { out, log } = run(pom, null);
  assert.equal(out, pom);
  assert.equal(log[0].status, 'warn');
});

test('one property referenced from several blocks is bumped and logged once', () => {
  const block = PLUGIN('<configuration><runtimeVersion>${munit.runtime}</runtimeVersion></configuration>');
  const pom = POM(`<build><plugins>${block}${block}</plugins></build>`, '<munit.runtime>4.9.16</munit.runtime>');
  const { out, log } = run(pom);
  assert.match(out, /<munit\.runtime>4\.9\.22<\/munit\.runtime>/);
  assert.equal(log.filter((e) => e.status === 'applied').length, 1);
});

test('insert entries are logged in document order', () => {
  const pom = POM(`<build><plugins>${PLUGIN()}${PLUGIN()}${PLUGIN()}</plugins></build>`);
  const { log } = run(pom);
  const labels = inserted(log).map((e) => e.changes[0].match(/\[block (\d) of 3\]/)[1]);
  assert.deepEqual(labels, ['1', '2', '3']);
});

test('bumps app.runtime in the same run that inserts the reference', () => {
  const { out, log } = run(POM(`<build><plugins>${PLUGIN()}</plugins></build>`));
  assert.match(out, /<app\.runtime>4\.9\.22<\/app\.runtime>/);
  assert.ok(log.some((e) => e.changes?.[0]?.startsWith('app.runtime=4.9.22')));
  assert.deepEqual(run(out).log.filter((e) => e.status === 'applied'), []);
});

test('fills an empty <runtimeVersion> instead of adding a duplicate', () => {
  for (const empty of ['<runtimeVersion></runtimeVersion>', '<runtimeVersion/>', '<runtimeVersion> </runtimeVersion>']) {
    const { out } = run(POM(`<build><plugins>${PLUGIN(`<configuration>${empty}</configuration>`)}</plugins></build>`));
    assert.equal(count(out, /<runtimeVersion/g), 1, empty);
    assert.ok(out.includes(RV), empty);
  }
});

test('single-line plugin gets a compact <configuration>', () => {
  const { out } = run(POM(`<build><plugins>${PLUGIN()}</plugins></build>`));
  assert.ok(out.includes(`<configuration>${RV}</configuration></plugin>`));
});

test('single-line <configuration> content stays on its line', () => {
  const { out } = run(POM(`<build><plugins>${PLUGIN('<configuration><environmentVariables/></configuration>')}</plugins></build>`));
  assert.ok(out.includes(`<configuration>${RV}<environmentVariables/></configuration>`));
});
