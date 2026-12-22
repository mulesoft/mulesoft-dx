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
// <runtimeVersion> fixtures: the reference the skill writes, literal pins, a property reference.
const RV = '<runtimeVersion>${app.runtime}</runtimeVersion>';
const PIN = (version) => `<runtimeVersion>${version}</runtimeVersion>`;
const MUNIT_RUNTIME_REF = '<runtimeVersion>${munit.runtime}</runtimeVersion>';
const CONFIG = (children) => `<configuration>${children}</configuration>`;
const EXECUTION = (configuration, id = 'test') =>
  `<execution>${id ? `<id>${id}</id>` : ''}<phase>test</phase><goals><goal>test</goal></goals>` +
  `${CONFIG(configuration)}</execution>`;
const EXECUTIONS = (...executions) => `<executions>${executions.join('')}</executions>`;
const MUNIT_RUNTIME_PROPS = '<app.runtime>4.9.16</app.runtime><munit.runtime>4.9.0</munit.runtime>';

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
const runPlugin = (inner, props) => run(POM(`<build><plugins>${PLUGIN(inner)}</plugins></build>`, props));
const inserted = (log) => log.filter((e) => e.changes?.[0]?.includes('(inserted)'));
const filled = (log) => log.filter((e) => e.changes?.[0]?.includes('(filled)'));
const warnings = (log) => log.filter((e) => e.status === 'warn');
const applied = (log) => log.filter((e) => e.status === 'applied');
const count = (s, re) => (s.match(re) || []).length;
const countRv = (s) => count(s, /<runtimeVersion>\$\{app\.runtime\}<\/runtimeVersion>/g);

test('inserts runtimeVersion into every munit block: pluginManagement + two profiles', () => {
  const profile = (id) =>
    `<profile><id>${id}</id><activation><activeByDefault>true</activeByDefault></activation>` +
    `<build><plugins>${PLUGIN()}</plugins></build></profile>`;
  const pom = POM(
    `<build><pluginManagement><plugins>${PLUGIN()}</plugins></pluginManagement></build>` +
      `<profiles>${profile('DeploymentToExchange')}${profile('DeploymentToCloudHubOrLocal')}</profiles>`
  );
  const { out, log } = run(pom);
  assert.equal(countRv(out), 3);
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

test('a plugin-level literal pin is left untouched and warned about', () => {
  const pom = POM(`<build><plugins>${PLUGIN(CONFIG(PIN('4.9.0')))}</plugins></build>`);
  const { out, log } = run(pom);
  assert.equal(out, pom);
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion is pinned to 4.9.0 — left untouched; update or remove it to test on 4.9.22',
  ]);
});

test('a plugin-level pin that already matches the target is a no-op, not a warning', () => {
  const { log } = runPlugin(CONFIG(PIN('4.9.22')));
  assert.deepEqual(warnings(log), []);
  assert.ok(log.some((e) => e.reason === 'runtimeVersion is already pinned to 4.9.22 — left untouched'));
});

test('a runtimeVersion with attributes counts as present: nothing inserted next to it, and it is warned about', () => {
  const pom = POM(`<build><plugins>${PLUGIN(CONFIG('<runtimeVersion combine.self="override">4.9.0</runtimeVersion>'))}</plugins></build>`);
  const { out, log } = run(pom);
  assert.equal(out, pom);
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion has an unrecognized shape — left untouched; update or remove it to test on 4.9.22',
  ]);
});

test('mixed blocks: literal pin is kept, the other block still gets the reference', () => {
  const lit = '<configuration><runtimeVersion>4.9.0</runtimeVersion></configuration>';
  const pom = POM(`<build><plugins>${PLUGIN(lit)}${PLUGIN()}</plugins></build>`);
  const { out } = run(pom);
  assert.match(out, /<runtimeVersion>4\.9\.0<\/runtimeVersion>/);
  assert.equal(countRv(out), 1);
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
  assert.equal(applied(log).length, 1);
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
  assert.deepEqual(applied(run(out).log), []);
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

test('an execution-level literal pin is kept and warned about, even when the plugin level references ${app.runtime}', () => {
  const executions = EXECUTIONS(EXECUTION(PIN('4.9.0')));
  const { out, log } = runPlugin(CONFIG(RV) + executions);
  assert.ok(out.includes(executions), 'the execution-level pin is untouched');
  assert.match(out, /<app\.runtime>4\.9\.22<\/app\.runtime>/);
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion is pinned to 4.9.0, which overrides the plugin-level value during mvn test — left untouched; ' +
      'update or remove it to test on 4.9.22 [execution "test"]',
  ]);
});

test('an execution-level pin that already matches the target is not warned about', () => {
  const { log } = runPlugin(CONFIG(RV) + EXECUTIONS(EXECUTION(PIN('4.9.22'))));
  assert.deepEqual(warnings(log), []);
});

test('an execution-level ${prop} is bumped even when the plugin level is a literal pin', () => {
  const pluginLevel = CONFIG(PIN('4.9.10'));
  const { out, log } = runPlugin(pluginLevel + EXECUTIONS(EXECUTION(MUNIT_RUNTIME_REF)), MUNIT_RUNTIME_PROPS);
  assert.match(out, /<munit\.runtime>4\.9\.22<\/munit\.runtime>/);
  assert.ok(out.includes(pluginLevel), 'the plugin-level pin is untouched');
  assert.ok(log.some((e) => e.changes?.[0] === 'munit.runtime=4.9.22 (runtimeVersion property ref)'));
  assert.equal(warnings(log).length, 1, 'the plugin-level pin is still warned about');
});

test('only an execution-level pin: a plugin-level ${app.runtime} is inserted too (new vs master), and the pin is warned about', () => {
  const executions = EXECUTIONS(EXECUTION(PIN('4.9.0')));
  const { out, log } = runPlugin(executions);
  assert.ok(out.includes(executions));
  assert.equal(countRv(out.replace(executions, '')), 1);
  assert.equal(inserted(log).length, 1);
  assert.equal(warnings(log).length, 1);
});

test('an empty execution-level runtimeVersion is filled in place', () => {
  const { out, log } = runPlugin(CONFIG(RV) + EXECUTIONS(EXECUTION('<runtimeVersion/>')));
  assert.ok(out.includes(EXECUTIONS(EXECUTION(RV))));
  assert.equal(countRv(out), 2);
  assert.equal(inserted(log).length, 0);
  assert.match(filled(log)[0].changes[0], /\(filled\) \[execution "test"\]$/);
});

test('an execution without runtimeVersion inherits the plugin level and adds no log entries', () => {
  const { log } = runPlugin(CONFIG(RV) + EXECUTIONS(EXECUTION('<skipMunitTests>false</skipMunitTests>')));
  assert.deepEqual(warnings(log), []);
  assert.ok(!JSON.stringify(log).includes('execution "'), 'no entry names an execution');
});

test('a commented-out execution-level pin is ignored', () => {
  const { log } = runPlugin(CONFIG(RV) + EXECUTIONS(EXECUTION(`<!-- ${PIN('4.9.0')} -->`)));
  assert.deepEqual(warnings(log), []);
});

test('execution labels use Maven\'s "default" id and the block number', () => {
  const block = PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'), null)));
  const profile = (id) => `<profile><id>${id}</id><build><plugins>${block}</plugins></build></profile>`;
  const { log } = run(POM(`<profiles>${profile('a')}${profile('b')}</profiles>`));
  assert.deepEqual(
    warnings(log).map((e) => e.reason.match(/\[.*\]$/)[0]),
    ['[block 1 of 2, execution "default"]', '[block 2 of 2, execution "default"]']
  );
});

test('an execution without its own <id> is labeled "default", even with an <id> nested in its configuration', () => {
  const execution = `<execution><phase>test</phase>${CONFIG(`${PIN('4.9.0')}<x><id>nested</id></x>`)}</execution>`;
  const { log } = runPlugin(CONFIG(RV) + EXECUTIONS(execution));
  assert.match(warnings(log)[0].reason, /\[execution "default"\]$/);
});

test('an execution-level pin with attributes is warned about, since it still overrides the plugin level', () => {
  const { log } = runPlugin(CONFIG(RV) + EXECUTIONS(EXECUTION('<runtimeVersion combine.self="override">4.9.0</runtimeVersion>')));
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion has an unrecognized shape, which overrides the plugin-level value during mvn test — left untouched; ' +
      'update or remove it to test on 4.9.22 [execution "test"]',
  ]);
});

test('a pluginManagement execution pin overridden by a <plugins> execution with its own runtimeVersion is not warned about', () => {
  const managed = PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'))));
  const used = PLUGIN(CONFIG(RV) + EXECUTIONS(EXECUTION(RV)));
  const { log } = run(POM(`<build><pluginManagement><plugins>${managed}</plugins></pluginManagement><plugins>${used}</plugins></build>`));
  assert.deepEqual(warnings(log), []);
});

test('an override in a non-default profile does not hide a pluginManagement pin that a plain mvn test still uses', () => {
  const managed = PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'))));
  const inherits = PLUGIN(EXECUTIONS(EXECUTION('<skipMunitTests>false</skipMunitTests>')));
  const ciOverride = PLUGIN(CONFIG(RV) + EXECUTIONS(EXECUTION(RV)));
  const { log } = run(POM(
    `<build><pluginManagement><plugins>${managed}</plugins></pluginManagement><plugins>${inherits}</plugins></build>` +
      `<profiles><profile><id>ci</id><build><plugins>${ciOverride}</plugins></build></profile></profiles>`
  ));
  assert.equal(warnings(log).length, 1);
  assert.match(warnings(log)[0].reason, /pinned to 4\.9\.0.*\[block 1 of 3, execution "test"\]$/);
});

test('an override in an activeByDefault profile does hide the pluginManagement pin', () => {
  const managed = PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'))));
  const override = PLUGIN(CONFIG(RV) + EXECUTIONS(EXECUTION(RV)));
  const { log } = run(POM(
    `<build><pluginManagement><plugins>${managed}</plugins></pluginManagement></build>` +
      `<profiles><profile><id>ci</id><activation><activeByDefault>true</activeByDefault></activation>` +
      `<build><plugins>${override}</plugins></build></profile></profiles>`
  ));
  assert.deepEqual(warnings(log), []);
});

test('a pluginManagement execution pin is still warned about when the <plugins> execution has no runtimeVersion of its own', () => {
  const managed = PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'))));
  const used = PLUGIN(CONFIG(RV) + EXECUTIONS(EXECUTION('<skipMunitTests>false</skipMunitTests>')));
  const { log } = run(POM(`<build><pluginManagement><plugins>${managed}</plugins></pluginManagement><plugins>${used}</plugins></build>`));
  assert.equal(warnings(log).length, 1);
  assert.match(warnings(log)[0].reason, /\[block 1 of 2, execution "test"\]$/);
});

test('rerunning after execution-level edits applies nothing', () => {
  const executions = EXECUTIONS(EXECUTION(MUNIT_RUNTIME_REF, 'a'), EXECUTION('<runtimeVersion/>', 'b'));
  const first = runPlugin(executions, MUNIT_RUNTIME_PROPS);
  assert.ok(applied(first.log).length > 0);
  assert.deepEqual(applied(run(first.out).log), []);
});

test('multi-line plugin with executions and no <version>: new <configuration> is indented like its siblings', () => {
  const pom = [
    '<project>',
    '  <properties><app.runtime>4.9.16</app.runtime></properties>',
    '  <build><plugins>',
    '    <plugin>',
    '      <artifactId>munit-maven-plugin</artifactId>',
    '      <executions>',
    '        <execution>',
    '          <id>test</id>',
    '          <configuration>',
    '            <skipMunitTests>false</skipMunitTests>',
    '          </configuration>',
    '        </execution>',
    '      </executions>',
    '    </plugin>',
    '  </plugins></build>',
    '</project>',
    '',
  ].join('\n');
  const { out } = run(pom);
  assert.ok(out.includes('      </executions>\n      <configuration>\n        <runtimeVersion>${app.runtime}</runtimeVersion>\n      </configuration>\n    </plugin>'), out);
});

// A pluginManagement block's plugin level is replaced by any always-applying <plugins> block, since that block
// always ends the run with a plugin-level <runtimeVersion> of its own (kept, filled or inserted).
const MANAGED_AND_USED = (managedInner, usedInner, profiles = '') =>
  POM(
    `<build><pluginManagement><plugins>${PLUGIN(managedInner)}</plugins></pluginManagement>` +
      `<plugins>${PLUGIN(usedInner)}</plugins></build>${profiles}`
  );

for (const [usedForm, usedInner] of [
  ['references ${app.runtime}', CONFIG(RV)],
  ['has no runtimeVersion (so one is inserted)', ''],
]) {
  test(`a pluginManagement plugin-level pin is a no-op, not a warn, when the <plugins> block ${usedForm}`, () => {
    const { out, log } = run(MANAGED_AND_USED(CONFIG(PIN('4.9.0')), usedInner));
    assert.deepEqual(warnings(log), []);
    assert.ok(log.some((e) => e.reason === 'runtimeVersion is pinned to 4.9.0, but a <plugins> block overrides it — left untouched [block 1 of 2]'));
    assert.ok(out.includes(PIN('4.9.0')), 'the managed pin is left in place');
    assert.equal(countRv(out), 1, 'the <plugins> block has the reference');
  });
}

test('a pluginManagement plugin-level pin with an unrecognized shape is a no-op when a <plugins> block overrides it', () => {
  const { log } = run(MANAGED_AND_USED(CONFIG('<runtimeVersion combine.self="override">4.9.0</runtimeVersion>'), CONFIG(RV)));
  assert.deepEqual(warnings(log), []);
});

test('a pluginManagement plugin-level pin is still warned about when only a non-default profile uses the plugin', () => {
  const profile = `<profiles><profile><id>ci</id><build><plugins>${PLUGIN(CONFIG(RV))}</plugins></build></profile></profiles>`;
  const pom = POM(`<build><pluginManagement><plugins>${PLUGIN(CONFIG(PIN('4.9.0')))}</plugins></pluginManagement></build>${profile}`);
  const { log } = run(pom);
  assert.deepEqual(warnings(log).map((e) => e.reason.match(/\[.*\]$/)[0]), ['[block 1 of 2]']);
});

test('a <plugins> block\'s own stale plugin-level pin is still warned about when it overrides a managed one', () => {
  const { log } = run(MANAGED_AND_USED(CONFIG(PIN('4.9.0')), CONFIG(PIN('4.9.10'))));
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion is pinned to 4.9.10 — left untouched; update or remove it to test on 4.9.22 [block 2 of 2]',
  ]);
});

test('a pin in a profile\'s own pluginManagement is warned about', () => {
  const profile =
    `<profiles><profile><id>ci</id><build><pluginManagement><plugins>${PLUGIN(EXECUTIONS(EXECUTION(PIN('4.9.0'))))}</plugins>` +
    `</pluginManagement></build></profile></profiles>`;
  const { log } = run(POM(`<build><plugins>${PLUGIN(CONFIG(RV))}</plugins></build>${profile}`));
  assert.deepEqual(warnings(log).map((e) => e.reason.match(/\[.*\]$/)[0]), ['[block 2 of 2, execution "test"]']);
});

test('an execution-level ${prop} without a target runtime warns and changes nothing', () => {
  const pom = POM(`<build><plugins>${PLUGIN(CONFIG(RV) + EXECUTIONS(EXECUTION(MUNIT_RUNTIME_REF)))}</plugins></build>`, MUNIT_RUNTIME_PROPS);
  const { out, log } = run(pom, null);
  assert.equal(out, pom);
  assert.deepEqual(warnings(log).map((e) => e.reason), [
    'runtimeVersion references ${app.runtime} but no target runtime was supplied — left untouched',
    'runtimeVersion references ${munit.runtime} but no target runtime was supplied — left untouched [execution "test"]',
  ]);
});

test('CRLF: an empty execution-level runtimeVersion is filled in place and line endings stay CRLF', () => {
  const executions = [
    '      <executions>',
    '        <execution>',
    '          <id>test</id>',
    '          <configuration>',
    '            <runtimeVersion/>',
    '          </configuration>',
    '        </execution>',
    '      </executions>',
  ].join('\r\n');
  const { out, log } = run(MULTILINE_POM(executions, '\r\n'));
  assert.doesNotMatch(out, /[^\r]\n/);
  assert.ok(out.includes('\r\n            <runtimeVersion>${app.runtime}</runtimeVersion>\r\n          </configuration>'), out);
  assert.equal(filled(log).length, 1);
  assert.equal(countRv(out), 2, 'the execution is filled and the plugin level gets the reference');
});
