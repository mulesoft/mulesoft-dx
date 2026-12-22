// Run: node --test skills/mule-development/upgrade-mule-app/lib/maven-version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAVEN_REQUIRED_LABEL, isMavenOnRequiredLine, parseMavenVersion } from './maven-version.mjs';

const mvnV = (v) => `Apache Maven ${v} (abc123; 2025-01-01T00:00:00Z)\nMaven home: /opt/maven\nJava version: 17.0.12`;

test('parses major, minor and patch as numbers', () => {
  assert.deepEqual(parseMavenVersion(mvnV('3.10.2')), { major: 3, minor: 10, patch: 2, version: '3.10.2' });
});

test('a version with no patch parses with patch 0', () => {
  assert.deepEqual(parseMavenVersion(mvnV('3.9')), { major: 3, minor: 9, patch: 0, version: '3.9' });
});

test('output with no Maven banner parses to null', () => {
  assert.equal(parseMavenVersion('zsh: command not found: mvn'), null);
});

for (const v of ['3.9.0', '3.9.15', '3.9', '3.10.0', '3.10.2']) {
  test(`Maven ${v} is accepted`, () => {
    assert.equal(isMavenOnRequiredLine(parseMavenVersion(mvnV(v))), true);
  });
}

// 3.8 vs 3.10 is where a string comparison ('3.10' < '3.9') would go wrong.
for (const v of ['3.8.8', '3.1.0', '3.11.0', '4.0.0', '2.9.0']) {
  test(`Maven ${v} is rejected`, () => {
    assert.equal(isMavenOnRequiredLine(parseMavenVersion(mvnV(v))), false);
  });
}

test('the label names both supported lines', () => {
  assert.equal(MAVEN_REQUIRED_LABEL, '3.9.x or 3.10.x');
});
