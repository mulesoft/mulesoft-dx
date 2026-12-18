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

test('self-closing <configuration/> with attributes keeps them when expanded', () => {
  const multiLine = run(MULTILINE_POM('      <configuration combine.self="override"/>')).out;
  assert.match(multiLine, /<configuration combine\.self="override">\s*<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>\s*<\/configuration>/);
  const singleLine = run(POM(`<build><plugins>${PLUGIN('<configuration combine.self="override" />')}</plugins></build>`)).out;
  assert.ok(singleLine.includes(`<configuration combine.self="override">${RV}</configuration>`));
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

const EXECUTION = (configuration, id = 'test') =>
  `<execution>${id ? `<id>${id}</id>` : ''}<phase>test</phase><goals><goal>test</goal></goals>` +
  `<configuration>${configuration}</configuration></execution>`;
const EXECUTIONS = (...executions) => `<executions>${executions.join('')}</executions>`;
const runPlugin = (inner, props) => run(POM(`<build><plugins>${PLUGIN(inner)}</plugins></build>`, props));
const warnings = (log) => log.filter((e) => e.status === 'warn');

test('an execution-level literal pin is kept and warned about, even when the plugin level references ${app.runtime}', () => {
  const execution = EXECUTIONS(EXECUTION('<runtimeVersion>4.9.0</runtimeVersion>'));
  const { out, log } = runPlugin(`<configuration>${RV}</configuration>${execution}`);
  assert.ok(out.includes(execution), 'the execution-level pin is untouched');
  assert.match(out, /<app\.runtime>4\.9\.22<\/app\.runtime>/);
  assert.equal(warnings(log).length, 1);
  assert.match(warnings(log)[0].reason, /pinned to 4\.9\.0 in this execution.*\[execution "test"\]$/);
});

test('an execution-level pin that already matches the target is not warned about', () => {
  const { log } = runPlugin(`<configuration>${RV}</configuration>${EXECUTIONS(EXECUTION('<runtimeVersion>4.9.22</runtimeVersion>'))}`);
  assert.deepEqual(warnings(log), []);
});

test('an execution-level ${prop} is bumped even when the plugin level is a literal pin', () => {
  const props = '<app.runtime>4.9.16</app.runtime><munit.runtime>4.9.0</munit.runtime>';
  const { out, log } = runPlugin(
    `<configuration><runtimeVersion>4.9.10</runtimeVersion></configuration>${EXECUTIONS(EXECUTION('<runtimeVersion>${munit.runtime}</runtimeVersion>'))}`,
    props
  );
  assert.match(out, /<munit\.runtime>4\.9\.22<\/munit\.runtime>/);
  assert.match(out, /<configuration><runtimeVersion>4\.9\.10<\/runtimeVersion><\/configuration>/);
  assert.ok(log.some((e) => e.changes?.[0] === 'munit.runtime=4.9.22 (runtimeVersion property ref)'));
});

test('an execution-level pin with nothing at the plugin level: plugin level gets the reference, the pin is warned about', () => {
  const execution = EXECUTIONS(EXECUTION('<runtimeVersion>4.9.0</runtimeVersion>'));
  const { out, log } = runPlugin(execution);
  assert.ok(out.includes(execution));
  assert.equal(count(out.replace(execution, ''), /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 1);
  assert.equal(inserted(log).length, 1);
  assert.equal(warnings(log).length, 1);
});

test('an empty execution-level runtimeVersion is filled in place', () => {
  const { out, log } = runPlugin(`<configuration>${RV}</configuration>${EXECUTIONS(EXECUTION('<runtimeVersion/>'))}`);
  assert.ok(out.includes(EXECUTIONS(EXECUTION(RV))));
  assert.equal(count(out, /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g), 2);
  assert.match(inserted(log)[0].changes[0], /\[execution "test"\]$/);
});

test('an execution without runtimeVersion inherits the plugin level and adds no log entries', () => {
  const { log } = runPlugin(`<configuration>${RV}</configuration>${EXECUTIONS(EXECUTION('<skipMunitTests>false</skipMunitTests>'))}`);
  assert.deepEqual(warnings(log), []);
  assert.ok(log.every((e) => !(e.reason ?? e.changes?.[0] ?? '').includes('execution')));
});

test('a commented-out execution-level pin is ignored', () => {
  const { log } = runPlugin(`<configuration>${RV}</configuration>${EXECUTIONS(EXECUTION('<!-- <runtimeVersion>4.9.0</runtimeVersion> -->'))}`);
  assert.deepEqual(warnings(log), []);
});

test('execution labels use Maven\'s "default" id and the block number', () => {
  const block = PLUGIN(EXECUTIONS(EXECUTION('<runtimeVersion>4.9.0</runtimeVersion>', null)));
  const { log } = run(POM(`<build><pluginManagement><plugins>${block}</plugins></pluginManagement><plugins>${block}</plugins></build>`));
  assert.deepEqual(
    warnings(log).map((e) => e.reason.match(/\[.*\]$/)[0]),
    ['[block 1 of 2, execution "default"]', '[block 2 of 2, execution "default"]']
  );
});

test('rerunning after execution-level edits applies nothing', () => {
  const props = '<app.runtime>4.9.16</app.runtime><munit.runtime>4.9.0</munit.runtime>';
  const executions = EXECUTIONS(EXECUTION('<runtimeVersion>${munit.runtime}</runtimeVersion>', 'a'), EXECUTION('<runtimeVersion/>', 'b'));
  const first = runPlugin(executions, props);
  assert.ok(first.log.some((e) => e.status === 'applied'));
  assert.deepEqual(run(first.out).log.filter((e) => e.status === 'applied'), []);
});
