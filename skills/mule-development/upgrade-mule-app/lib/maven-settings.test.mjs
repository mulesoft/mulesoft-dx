// Run: node --test skills/mule-development/upgrade-mule-app/lib/maven-settings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeMavenSettings, looksLikeAuthFailure, classifyMavenFailure, cleanupMavenSettings, detectCredentialKind, findDuplicateServerIds, duplicateServerIdsIn, MAVEN_NETWORK_TIMEOUT_ARGS, MAVEN_READ_TIMEOUT_MS, MAVEN_CONNECT_TIMEOUT_MS } from './maven-settings.mjs';
import { existsSync } from 'node:fs';

// These tests exercise the pure settings.xml patching path with a fixture
// source file. They don't depend on a real anypoint-cli-v4 session, so they
// stub readCredentials indirectly by pointing PATH at a fake `anypoint-cli-v4`
// shell shim that prints deterministic conf values.
// Shell-quote a value for safe embedding in the generated script below —
// confValues can contain `"`, `$`, backticks, etc. (e.g. a JSON-stringified
// token), and double-quoting without escaping lets those break out.
function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function withFakeCli(confValues, fn) {
  const binDir = mkdtempSync(join(tmpdir(), 'fake-anypoint-cli-'));
  const script = `#!/bin/sh
if [ "$1" = "conf" ]; then
  case "$2" in
    client_id) printf '%s' ${shQuote(confValues.client_id || '')} ;;
    client_secret) printf '%s' ${shQuote(confValues.client_secret || '')} ;;
    token) printf '%s' ${shQuote(confValues.token || '')} ;;
    username) printf '%s' ${shQuote(confValues.username || '')} ;;
    password) printf '%s' ${shQuote(confValues.password || '')} ;;
    *) printf '' ;;
  esac
  exit 0
fi
exit 1
`;
  const binPath = join(binDir, 'anypoint-cli-v4');
  writeFileSync(binPath, script, { mode: 0o755 });
  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    fn();
  } finally {
    process.env.PATH = prevPath;
    rmSync(binDir, { recursive: true, force: true });
  }
}

function fixtureSettings(dir) {
  const p = join(dir, 'settings.xml');
  writeFileSync(p, `<settings>
  <servers>
    <server>
      <id>nexus3</id>
      <username>marinarivero</username>
      <password>unrelated-nexus-secret</password>
    </server>
    <server>
      <username>stale-user</username>
      <password>stale-expired-token</password>
      <id>anypoint-exchange-v3</id>
    </server>
  </servers>
</settings>
`);
  return p;
}

// emptyAcbTempDir() is declared below (used by the ACB-fallback tests) —
// hoisted here via function declaration, usable before its lexical position.
test('writeMavenSettings refreshes only the anypoint-exchange-v3 server, leaves others untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<id>anypoint-exchange-v3<\/id>/);
    assert.match(out, /<username>~~~Token~~~<\/username>/);
    assert.match(out, /<password>fresh-session-token<\/password>/);
    // Nexus entry is untouched.
    assert.match(out, /<username>marinarivero<\/username>/);
    assert.match(out, /<password>unrelated-nexus-secret<\/password>/);
    assert.doesNotMatch(out, /stale-expired-token/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

function fixtureSettingsV2Only(dir) {
  const p = join(dir, 'settings.xml');
  writeFileSync(p, `<settings>
  <servers>
    <server>
      <id>nexus3</id>
      <username>marinarivero</username>
      <password>unrelated-nexus-secret</password>
    </server>
    <server>
      <username>stale-user</username>
      <password>stale-expired-token</password>
      <id>anypoint-exchange-v2</id>
    </server>
  </servers>
</settings>
`);
  return p;
}

function fixtureSettingsV2AndV3(dir) {
  const p = join(dir, 'settings.xml');
  writeFileSync(p, `<settings>
  <servers>
    <server>
      <id>nexus3</id>
      <username>marinarivero</username>
      <password>unrelated-nexus-secret</password>
    </server>
    <server>
      <username>stale-user</username>
      <password>stale-expired-token</password>
      <id>anypoint-exchange-v2</id>
    </server>
    <server>
      <username>stale-user</username>
      <password>stale-expired-token</password>
      <id>anypoint-exchange-v3</id>
    </server>
  </servers>
</settings>
`);
  return p;
}

test('writeMavenSettings refreshes a legacy anypoint-exchange-v2 server when v3 is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettingsV2Only(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<id>anypoint-exchange-v2<\/id>/);
    assert.match(out, /<password>fresh-session-token<\/password>/);
    assert.doesNotMatch(out, /stale-expired-token/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings refreshes both anypoint-exchange-v2 and anypoint-exchange-v3 when both are present', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettingsV2AndV3(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, true);
    const out = readFileSync(result.path, 'utf8');
    const matches = out.match(/<password>fresh-session-token<\/password>/g) || [];
    assert.equal(matches.length, 2);
    assert.doesNotMatch(out, /stale-expired-token/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings prefers a Connected App over a bearer token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ client_id: 'abc', client_secret: 'def', token: 'should-not-be-used' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.credentialKind, 'client');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<username>~~~Client~~~<\/username>/);
    assert.match(out, /<password>abc~\?~def<\/password>/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings unwraps a JSON-object-shaped token from `anypoint-cli-v4 conf token`', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: JSON.stringify({ token: 'wrapped-session-token' }) }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<password>wrapped-session-token<\/password>/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings XML-escapes a credential value and is immune to $-pattern replacement expansion', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  // A token containing both an XML-special character and a String.replace
  // special pattern ($&) — a naive implementation would either corrupt the
  // XML or expand $& into the full matched substring. (No literal double
  // quote here: this value also has to survive the fake CLI's own shell
  // script, which wraps it in double quotes.)
  withFakeCli({ token: `wei<rd&'$&token` }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<password>wei&lt;rd&amp;&apos;\$&amp;token<\/password>/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings does not treat a commented-out anypoint-exchange-v3 block as live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = join(dir, 'settings.xml');
  writeFileSync(sourcePath, `<settings>
  <servers>
    <!--
    <server>
      <id>anypoint-exchange-v3</id>
      <username>disabled-user</username>
      <password>disabled-password</password>
    </server>
    -->
    <server>
      <id>nexus3</id>
      <username>marinarivero</username>
      <password>unrelated-nexus-secret</password>
    </server>
  </servers>
</settings>
`);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, true);
    const out = readFileSync(result.path, 'utf8');
    // The commented block is left byte-for-byte alone...
    assert.match(out, /<!--\s*\n\s*<server>\s*\n\s*<id>anypoint-exchange-v3<\/id>\s*\n\s*<username>disabled-user<\/username>\s*\n\s*<password>disabled-password<\/password>/);
    // ...and a brand-new, real block was added instead of being skipped.
    const matches = out.match(/<password>fresh-session-token<\/password>/g) || [];
    assert.equal(matches.length, 2);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

// No acbTempDir override here is deliberately wrong — a real ACB install can
// have a live acb_settings.xml under ~/AnypointCodeBuilder/.tmp, and this
// function is the "no session anywhere" case, so it must point at a
// guaranteed-empty directory instead of trusting the ambient default.
function emptyAcbTempDir() {
  return mkdtempSync(join(tmpdir(), 'acb-tmp-empty-'));
}

function writeAcbSettingsFixture(acbTempDir, pidDirName, username, password, mtimeOffsetMs = 0) {
  const pidDir = join(acbTempDir, pidDirName);
  mkdirSync(pidDir, { recursive: true });
  const p = join(pidDir, 'acb_settings.xml');
  writeFileSync(p, `<settings>
  <servers>
    <server>
      <id>nexus3</id>
      <username>acb-nexus-user</username>
      <password>acb-nexus-secret</password>
    </server>
    <server>
      <username>${username}</username>
      <password>${password}</password>
      <id>anypoint-exchange-v3</id>
    </server>
  </servers>
</settings>
`);
  if (mtimeOffsetMs !== 0) {
    const t = new Date(Date.now() + mtimeOffsetMs);
    utimesSync(p, t, t);
  }
  return p;
}

test('writeMavenSettings is a no-op (warning, original path) when no CLI credentials and no acb_settings.xml exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({}, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, false);
    assert.equal(result.credentialKind, null);
    assert.equal(result.path, sourcePath);
    assert.ok(result.warning);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings falls back to acb_settings.xml when the CLI session is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  writeAcbSettingsFixture(acbTempDir, '12345', '~~~Token~~~', 'acb-live-session-token');
  withFakeCli({}, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'acb');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<username>~~~Token~~~<\/username>/);
    assert.match(out, /<password>acb-live-session-token<\/password>/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings prefers the anypoint-cli-v4 session over acb_settings.xml when both exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  writeAcbSettingsFixture(acbTempDir, '12345', '~~~Token~~~', 'acb-session-should-not-be-used');
  withFakeCli({ token: 'cli-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<password>cli-session-token<\/password>/);
    assert.doesNotMatch(out, /acb-session-should-not-be-used/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings picks the most recently modified acb_settings.xml when several PID dirs exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  writeAcbSettingsFixture(acbTempDir, 'old-pid', '~~~Token~~~', 'stale-backend-session', -60_000);
  writeAcbSettingsFixture(acbTempDir, 'new-pid', '~~~Token~~~', 'active-backend-session', 0);
  withFakeCli({}, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.equal(result.credentialKind, 'acb');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<password>active-backend-session<\/password>/);
    assert.doesNotMatch(out, /stale-backend-session/);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings synthesizes both exchange blocks from scratch when settings.xml has neither (Scenario H)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = join(dir, 'settings.xml');
  writeFileSync(sourcePath, '<settings><servers><server><id>nexus3</id><username>u</username><password>p</password></server></servers></settings>\n');
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath });
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<id>anypoint-exchange-v2<\/id>/);
    assert.match(out, /<id>anypoint-exchange-v3<\/id>/);
    const matches = out.match(/<password>fresh-session-token<\/password>/g) || [];
    assert.equal(matches.length, 2);
    // nexus3 and the real settings.xml on disk are both untouched.
    assert.match(out, /<id>nexus3<\/id>/);
    assert.equal(readFileSync(sourcePath, 'utf8'), '<settings><servers><server><id>nexus3</id><username>u</username><password>p</password></server></servers></settings>\n');
  });
  rmSync(dir, { recursive: true, force: true });
});

test('writeMavenSettings synthesizes a <servers> container when settings.xml has none at all', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = join(dir, 'settings.xml');
  writeFileSync(sourcePath, '<settings></settings>\n');
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath });
    assert.equal(result.patched, true);
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<id>anypoint-exchange-v2<\/id>/);
    assert.match(out, /<id>anypoint-exchange-v3<\/id>/);
  });
  rmSync(dir, { recursive: true, force: true });
});

test('writeMavenSettings is a no-op when the source settings.xml has no <settings> root at all (Scenario F)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = join(dir, 'settings.xml');
  writeFileSync(sourcePath, '');
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath });
    assert.equal(result.patched, false);
    assert.equal(result.path, sourcePath);
    assert.ok(result.warning);
  });
  rmSync(dir, { recursive: true, force: true });
});

test('writeMavenSettings returns path: null when the source file does not exist AND no credential is found', () => {
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({}, () => {
    const result = writeMavenSettings({ sourcePath: '/nonexistent/path/settings.xml', acbTempDir });
    assert.equal(result.patched, false);
    assert.equal(result.path, null);
    assert.ok(result.warning);
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings synthesizes a brand-new settings.xml from a CLI token when the source file does not exist', () => {
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath: '/nonexistent/path/settings.xml', acbTempDir });
    assert.ok(result.path);
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'token');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<id>anypoint-exchange-v3<\/id>/);
    assert.match(out, /<password>fresh-session-token<\/password>/);
    cleanupMavenSettings(result.path);
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('writeMavenSettings synthesizes a brand-new settings.xml from ACB session when the source file does not exist and the CLI has none', () => {
  const acbTempDir = emptyAcbTempDir();
  writeAcbSettingsFixture(acbTempDir, '12345', '~~~Token~~~', 'acb-live-session-token');
  withFakeCli({}, () => {
    const result = writeMavenSettings({ sourcePath: '/nonexistent/path/settings.xml', acbTempDir });
    assert.ok(result.path);
    assert.equal(result.patched, true);
    assert.equal(result.credentialKind, 'acb');
    const out = readFileSync(result.path, 'utf8');
    assert.match(out, /<password>acb-live-session-token<\/password>/);
    cleanupMavenSettings(result.path);
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('cleanupMavenSettings removes a temp settings dir writeMavenSettings created', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'fresh-session-token' }, () => {
    const result = writeMavenSettings({ sourcePath, acbTempDir });
    assert.ok(existsSync(result.path));
    cleanupMavenSettings(result.path);
    assert.equal(existsSync(result.path), false);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('cleanupMavenSettings is a no-op for a path it did not create (real settings.xml, or null)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-fixture-'));
  const sourcePath = fixtureSettings(dir);
  cleanupMavenSettings(sourcePath);
  assert.ok(existsSync(sourcePath)); // still there — not a dir this function created
  cleanupMavenSettings(null);
  cleanupMavenSettings(undefined);
  rmSync(dir, { recursive: true, force: true });
});

test('looksLikeAuthFailure detects common Maven 401/Unauthorized phrasings', () => {
  assert.ok(looksLikeAuthFailure(
    'Could not transfer artifact ... from/to anypoint-exchange-v3: status code: 401, reason phrase: Unauthorized (401)'
  ));
  assert.ok(looksLikeAuthFailure('Return code is: 401, ReasonPhrase: Unauthorized.'));
  assert.ok(looksLikeAuthFailure('Not authorized to access group com.mulesoft.connectors'));
  assert.ok(looksLikeAuthFailure('401 Unauthorized'));
});

test('looksLikeAuthFailure does not flag an unrelated build failure', () => {
  assert.equal(looksLikeAuthFailure(
    '[ERROR] cvc-complex-type.3.2.2: Attribute \'method\' is not allowed to appear in element \'http:listener\''
  ), false);
  assert.equal(looksLikeAuthFailure(''), false);
  assert.equal(looksLikeAuthFailure(undefined), false);
});

test('looksLikeAuthFailure does not flag a bare 401/Unauthorized that appears in unrelated Maven output', () => {
  // A download-speed log line that happens to contain "401" (kB), not a 401 response.
  assert.equal(looksLikeAuthFailure(
    'Downloaded from central: https://repo.maven.apache.org/maven2/.../foo-1.2.3.jar (401 kB at 2.0 MB/s)'
  ), false);
  // An XSD validation error citing a line/column of 401 — nothing to do with auth.
  assert.equal(looksLikeAuthFailure(
    "[ERROR] flows.xml:[401,25] cvc-elt.1.a: Cannot find the declaration of element 'flow'."
  ), false);
});

// --- classifyMavenFailure ---------------------------------------------------

test('classifyMavenFailure: private/EE Nexus 401 is mulesoft-ee-auth, with repo id and url', () => {
  const log = [
    '[INFO] Downloading from mulesoft-private: https://repository.mulesoft.org/nexus/content/repositories/private/com/mulesoft/licm/licm/2.1.13/licm-2.1.13.pom',
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:3.7.3:test (test) on project batch-template: Execution test of goal com.mulesoft.munit.tools:munit-maven-plugin:3.7.3:test failed: Could not transfer artifact com.mulesoft.licm:licm:pom:2.1.13 from/to mulesoft-private (https://repository.mulesoft.org/nexus/content/repositories/private): status code: 401, reason phrase: Unauthorized (401) -> [Help 1]',
  ].join('\n');
  const r = classifyMavenFailure(log);
  assert.equal(r.kind, 'mulesoft-ee-auth');
  assert.equal(r.repoId, 'mulesoft-private');
  assert.equal(r.url, 'https://repository.mulesoft.org/nexus/content/repositories/private');
  assert.equal(r.artifact, 'com.mulesoft.licm:licm:pom:2.1.13');
  assert.match(r.hint, /<id>mulesoft-private<\/id>/);
  assert.match(r.hint, /NOT the Anypoint\/Exchange token/);
});

test('classifyMavenFailure: releases-ee 403 under MuleRepository is mulesoft-ee-auth', () => {
  const r = classifyMavenFailure(
    '[ERROR] Could not transfer artifact com.mulesoft.mule.distributions:mule-runtime-impl-no-services-bom:pom:4.6.14 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 403, reason phrase: Forbidden (403)'
  );
  assert.equal(r.kind, 'mulesoft-ee-auth');
  assert.equal(r.repoId, 'MuleRepository');
});

test('classifyMavenFailure: Exchange 401 is exchange-auth (CLI session expired)', () => {
  const r = classifyMavenFailure(
    '[ERROR] Failed to read artifact descriptor for org.mule.connectors:mule-http-connector:jar:1.10.3: Could not transfer artifact org.mule.connectors:mule-http-connector:pom:1.10.3 from/to anypoint-exchange-v3 (https://maven.anypoint.mulesoft.com/api/v3/maven): status code: 401, reason phrase: Unauthorized (401)'
  );
  assert.equal(r.kind, 'exchange-auth');
  assert.equal(r.repoId, 'anypoint-exchange-v3');
  assert.match(r.hint, /re-authenticate the Anypoint CLI/);
});

test('classifyMavenFailure: plugin-resolution "Failed to transfer file" form is parsed by url', () => {
  const r = classifyMavenFailure(
    '[ERROR] Plugin x:y:1 or one of its dependencies could not be resolved: Failed to transfer file https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/a/b/1/b-1.pom with status code 401'
  );
  assert.equal(r.kind, 'mulesoft-ee-auth');
  assert.equal(r.repoId, null);
});

test('classifyMavenFailure: an unknown repo 401 is other-repo-auth, not an Exchange re-login', () => {
  const r = classifyMavenFailure(
    '[ERROR] Could not transfer artifact a:b:jar:1 from/to corp-nexus (https://nexus.corp.example/repo): status code: 401, reason phrase: Unauthorized (401)'
  );
  assert.equal(r.kind, 'other-repo-auth');
  assert.match(r.hint, /<id>corp-nexus<\/id>/);
});

test('classifyMavenFailure: ignores harmless 401s on INFO lines of a build that failed for another reason', () => {
  const log = [
    '[INFO] Downloading from MuleRepository: https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/org/x/y/1/y-1.pom',
    '[WARNING] Could not transfer artifact org.x:y:pom:1 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 401, reason phrase: Unauthorized (401)',
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal munit:test: Build Failed: There was an error running MUnit tests',
  ].join('\n');
  assert.equal(classifyMavenFailure(log).kind, 'none');
});

test('classifyMavenFailure: ordinary test/XSD failures and empty input are none', () => {
  assert.equal(classifyMavenFailure("[ERROR] cvc-complex-type.3.2.2: Attribute 'method' is not allowed").kind, 'none');
  assert.equal(classifyMavenFailure('flows.xml:[401,25] (401 kB at 2.0 MB/s)').kind, 'none');
  assert.equal(classifyMavenFailure('').kind, 'none');
  assert.equal(classifyMavenFailure(undefined).kind, 'none');
});

test('classifyMavenFailure: a bare legacy 401 with no repo falls back to exchange-auth only on a failed build', () => {
  assert.equal(classifyMavenFailure('[ERROR] Return code is: 401, ReasonPhrase: Unauthorized.').kind, 'exchange-auth');
  assert.equal(classifyMavenFailure('[INFO] Return code is: 401, ReasonPhrase: Unauthorized.').kind, 'none');
});

// Trimmed, secret-scrubbed excerpt of a real baseline-build log (batch-template on
// Mule 4.3.0): munit-maven-plugin's embedded container cannot download the
// runtime BOM from the private `studio` group. Maven prints none of this as an
// `[ERROR]` line — the child JVM's stack trace is copied in with `Caused by:` at
// column 0 — and the only `[ERROR]` lines say "Build Failed" with no 401.
const MUNIT_EMBEDDED_BOM_401_LOG = [
  '[INFO] --- munit:2.2.5:test (test) @ batch-template ---',
  '[INFO] Running MULE_EE with version 4.3.0-20200824',
  'java.lang.IllegalStateException: Cannot start embedded container',
  '\tat org.mule.runtime.module.embedded.internal.DefaultEmbeddedContainerBuilder$1.start(DefaultEmbeddedContainerBuilder.java:169)',
  'Caused by: java.lang.IllegalArgumentException: Could not find embedded container bom artifact',
  '\tat org.mule.runtime.module.embedded.internal.MavenContainerClassLoaderFactory.create(MavenContainerClassLoaderFactory.java:83)',
  'Caused by: org.mule.maven.client.api.BundleDependenciesResolutionException: org.eclipse.aether.resolution.ArtifactResolutionException: Could not transfer artifact com.mulesoft.mule.distributions:mule-runtime-impl-bom:pom:4.3.0-20200824 from/to studio (https://repository.mulesoft.org/nexus/content/groups/studio): status code: 401, reason phrase: Unauthorized (401)',
  'Caused by: org.eclipse.aether.transfer.ArtifactTransferException: Could not transfer artifact com.mulesoft.mule.distributions:mule-runtime-impl-bom:pom:4.3.0-20200824 from/to studio (https://repository.mulesoft.org/nexus/content/groups/studio): status code: 401, reason phrase: Unauthorized (401)',
  'Caused by: org.apache.http.client.HttpResponseException: status code: 401, reason phrase: Unauthorized (401)',
  '\tat org.eclipse.aether.transport.http.HttpTransporter.handleStatus(HttpTransporter.java:466)',
  '[ERROR] An error occurred: java.lang.IllegalStateException: Cannot start embedded container',
  '[INFO] BUILD FAILURE',
  '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.2.5:test (test) on project batch-template: Build Failed: There was an error running MUnit tests -> [Help 1]',
].join('\n');

test('classifyMavenFailure: column-0 stack-trace "Caused by" 401 from the studio group is mulesoft-ee-auth', () => {
  const r = classifyMavenFailure(MUNIT_EMBEDDED_BOM_401_LOG);
  assert.equal(r.kind, 'mulesoft-ee-auth');
  assert.equal(r.repoId, 'studio');
  assert.equal(r.url, 'https://repository.mulesoft.org/nexus/content/groups/studio');
  assert.equal(r.artifact, 'com.mulesoft.mule.distributions:mule-runtime-impl-bom:pom:4.3.0-20200824');
  assert.match(r.hint, /<id>studio<\/id>/);
});

test('classifyMavenFailure: a top-level column-0 exception line carrying the transfer failure is inspected too', () => {
  const r = classifyMavenFailure([
    'org.eclipse.aether.resolution.ArtifactResolutionException: Could not transfer artifact a:b:pom:1 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 403, reason phrase: Forbidden (403)',
    '[ERROR] An error occurred: java.lang.IllegalStateException: Cannot start embedded container',
  ].join('\n'));
  assert.equal(r.kind, 'mulesoft-ee-auth');
  assert.equal(r.repoId, 'MuleRepository');
});

test('classifyMavenFailure: column-0 Exchange transfer 401 in a stack trace is exchange-auth', () => {
  const r = classifyMavenFailure([
    'Caused by: org.eclipse.aether.transfer.ArtifactTransferException: Could not transfer artifact a:b:pom:1 from/to anypoint-exchange-v3 (https://maven.anypoint.mulesoft.com/api/v3/maven): status code: 401, reason phrase: Unauthorized (401)',
    '[ERROR] An error occurred: java.lang.IllegalStateException: Cannot start embedded container',
  ].join('\n'));
  assert.equal(r.kind, 'exchange-auth');
});

test('classifyMavenFailure: column-0 stack-trace 401 with no repository is NOT the bare Exchange fallback', () => {
  // e.g. the app under test logged a downstream HTTP 401 — says nothing about whose credential failed.
  assert.equal(classifyMavenFailure([
    'Caused by: org.apache.http.client.HttpResponseException: status code: 401, reason phrase: Unauthorized (401)',
    '\tat org.eclipse.aether.transport.http.HttpTransporter.handleStatus(HttpTransporter.java:466)',
    '[ERROR] Failed to execute goal munit:test: Build Failed: There was an error running MUnit tests',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: a log4j-prefixed WARN transfer 401 stays none', () => {
  assert.equal(classifyMavenFailure([
    'WARN  2026-12-10 11:41:41,170 [main] org.eclipse.aether: Could not transfer artifact a:b:pom:1 from/to studio (https://repository.mulesoft.org/nexus/content/groups/studio): status code: 401, reason phrase: Unauthorized (401)',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.2.5:test (test) on project p: Build Failed',
  ].join('\n')).kind, 'none');
});

// The realistic shape of a handled transfer failure: log4j prints the prefixed WARN line and then
// the throwable at column 0. The build then fails for an unrelated reason (MUnit test failures name
// the same munit-maven-plugin as an embedded-container failure, so naming it must not open the gate).
const HANDLED_EE_401_THEN_TEST_FAILURE = [
  'WARN  2026-12-10 11:41:41,170 [main] org.eclipse.aether: Failed to resolve optional artifact',
  'org.eclipse.aether.transfer.ArtifactTransferException: Could not transfer artifact a:b:pom:1 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 401, reason phrase: Unauthorized (401)',
  'Caused by: org.eclipse.aether.transfer.ArtifactTransferException: Could not transfer artifact a:b:pom:1 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 401, reason phrase: Unauthorized (401)',
  '[INFO] MUnit Run Summary',
  '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.2.5:test (test) on project p: There are test failures',
].join('\n');

test('classifyMavenFailure: a handled transfer 401 whose throwable follows a WARN, then an unrelated MUnit test failure, is none', () => {
  assert.equal(classifyMavenFailure(HANDLED_EE_401_THEN_TEST_FAILURE).kind, 'none');
});

test('classifyMavenFailure: CRLF line endings do not change the result (stack-trace hit and handled 401)', () => {
  const crlf = (log) => log.split('\n').join('\r\n');
  const hit = classifyMavenFailure(crlf(MUNIT_EMBEDDED_BOM_401_LOG));
  assert.equal(hit.kind, 'mulesoft-ee-auth');
  assert.equal(hit.repoId, 'studio');
  assert.equal(classifyMavenFailure(crlf(HANDLED_EE_401_THEN_TEST_FAILURE)).kind, 'none');
});

test('classifyMavenFailure: harmless 401-looking text stays none in column-0 stack-trace form', () => {
  const log = [
    // XSD line/column reference
    'Caused by: org.xml.sax.SAXParseException: flows.xml:[401,25] cvc-elt.1.a: Cannot find the declaration of element \'flow\'.',
    // download-speed log
    'Caused by: java.io.IOException: Downloaded org/x/y/1/y-1.jar (401 kB at 2.0 MB/s)',
    // ignored anonymous 401 from an EE repo: Maven logs it with a [LEVEL] prefix, never at column 0
    '[INFO] Downloading from MuleRepository: https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/org/x/y/1/y-1.pom',
    '[WARNING] Could not transfer artifact org.x:y:pom:1 from/to MuleRepository (https://repository.mulesoft.org/nexus-ee/content/repositories/releases-ee/): status code: 401, reason phrase: Unauthorized (401)',
    '[INFO] Downloaded from MuleRepository: https://repository.mulesoft.org/nexus-ee/x.pom (401 kB at 2.0 MB/s)',
    '[ERROR] Failed to execute goal munit:test: Build Failed: There was an error running MUnit tests',
  ].join('\n');
  assert.equal(classifyMavenFailure(log).kind, 'none');
});

// Trimmed excerpt of a real baseline-build log (a Mule 4.4.0 app, munit-maven-plugin 2.3.9 on
// Maven 3.9): MUnit 2.x creates an Aether service built against Maven 3.8, which Maven 3.9
// no longer provides. The exception is a column-0 stack-trace line after a `[WARNING]`; the
// build then fails with the `[ERROR] Failed to execute goal ...munit-maven-plugin:2.3.9:test`
// line.
const MUNIT2_MAVEN39_LOG = [
  '[INFO] --- munit:2.3.9:test (test) @ munit2-maven39-app ---',
  '[WARNING] There was an error while creating an Aether service',
  'java.lang.NullPointerException: modelCacheFactory cannot be null',
  '    at java.util.Objects.requireNonNull (Objects.java:246)',
  '    at org.apache.maven.repository.internal.DefaultArtifactDescriptorReader.setModelCacheFactory (DefaultArtifactDescriptorReader.java:132)',
  '    at org.mule.maven.client.internal.AetherRepositoryState.createRepositorySystem (AetherRepositoryState.java:234)',
  '[WARNING] There was an error while creating an Aether service',
  'java.lang.NullPointerException: artifact descriptor reader cannot be null',
  '[INFO] BUILD FAILURE',
  '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.3.9:test (test) on project munit2-maven39-app: Fail to create application structure: NullPointerException -> [Help 1]',
].join('\n');

test('classifyMavenFailure: MUnit 2.x on Maven 3.9 (modelCacheFactory NPE) is munit-maven-incompat, naming the version and the remedy', () => {
  const r = classifyMavenFailure(MUNIT2_MAVEN39_LOG);
  assert.equal(r.kind, 'munit-maven-incompat');
  assert.equal(r.repoId, null);
  assert.equal(r.url, null);
  assert.equal(r.artifact, null);
  assert.match(r.hint, /munit-maven-plugin 2\.3\.9/);
  assert.match(r.hint, /modelCacheFactory cannot be null/);
  assert.match(r.hint, /MUnit 3\.x/);
  assert.match(r.hint, /-DskipTests/);
});

test('classifyMavenFailure: the MUnit 2.x incompatibility with CRLF line endings is still found', () => {
  assert.equal(classifyMavenFailure(MUNIT2_MAVEN39_LOG.split('\n').join('\r\n')).kind, 'munit-maven-incompat');
});

test('classifyMavenFailure: an ordinary MUnit 3.x test failure is none', () => {
  assert.equal(classifyMavenFailure([
    '[INFO] MUnit Run Summary - Product: MULE_EE, Version: 4.9.22',
    '[INFO]  >> tier-test-suite.xml test result: Tests: 1, Errors: 0, Failures: 1, Skipped: 0',
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:3.7.6:test (test) on project p: There are test failures',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: an ordinary MUnit 2.x test failure (no modelCacheFactory NPE) is none', () => {
  assert.equal(classifyMavenFailure([
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.3.9:test (test) on project p: There are test failures',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: the modelCacheFactory text only on [INFO] / [DEBUG] lines is none', () => {
  assert.equal(classifyMavenFailure([
    '[INFO] java.lang.NullPointerException: modelCacheFactory cannot be null',
    '[DEBUG] java.lang.NullPointerException: modelCacheFactory cannot be null',
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.3.9:test (test) on project p: Fail to create application structure: NullPointerException -> [Help 1]',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: the modelCacheFactory NPE from a plugin that is not MUnit 2.x (mule-maven-plugin 3.8, MUnit 3.x) is none', () => {
  // Swapping MUnit would not fix these, so they must not be routed to the MUnit remedy.
  assert.equal(classifyMavenFailure([
    '[WARNING] There was an error while creating an Aether service',
    'java.lang.NullPointerException: modelCacheFactory cannot be null',
    '[ERROR] Failed to execute goal org.mule.tools.maven:mule-maven-plugin:3.8.7:package (default-package) on project p: Fail to create application structure',
  ].join('\n')).kind, 'none');
  assert.equal(classifyMavenFailure([
    'java.lang.NullPointerException: modelCacheFactory cannot be null',
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:3.7.6:test (test) on project p: Build Failed',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: a credential failure wins over the MUnit 2.x incompatibility in the same log', () => {
  const r = classifyMavenFailure([
    MUNIT2_MAVEN39_LOG,
    '[ERROR] Could not transfer artifact a:b:pom:1 from/to anypoint-exchange-v3 (https://maven.anypoint.mulesoft.com/api/v3/maven): status code: 401, reason phrase: Unauthorized (401)',
  ].join('\n'));
  assert.equal(r.kind, 'exchange-auth');
});

// --- detectCredentialKind / findDuplicateServerIds ---------------------------

test('detectCredentialKind is null with no CLI session and no acb_settings.xml', () => {
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({}, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), null);
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('detectCredentialKind reports the kind of session without exposing it', () => {
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ token: 'tok-123' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'token');
  });
  withFakeCli({ client_id: 'id', client_secret: 'sec' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'client');
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('detectCredentialKind treats conf username + password as a CLI session (lazy auth)', () => {
  const acbTempDir = emptyAcbTempDir();
  withFakeCli({ username: 'u', password: 'p' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'password');
  });
  // only one of the two is not a session
  withFakeCli({ username: 'u' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), null);
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('detectCredentialKind: username + password outranks the ACB fallback, client/token outrank both', () => {
  const acbTempDir = mkdtempSync(join(tmpdir(), 'acbdir-'));
  mkdirSync(join(acbTempDir, '1'), { recursive: true });
  writeFileSync(join(acbTempDir, '1', 'acb_settings.xml'), '<settings><servers><server><id>anypoint-exchange-v3</id><username>a</username><password>b</password></server></servers></settings>');
  withFakeCli({}, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'acb');
  });
  withFakeCli({ username: 'u', password: 'p' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'password');
  });
  withFakeCli({ username: 'u', password: 'p', token: 't' }, () => {
    assert.equal(detectCredentialKind({ acbTempDir }), 'token');
  });
  rmSync(acbTempDir, { recursive: true, force: true });
});

test('findDuplicateServerIds reports ids declared twice and ignores unique ones', () => {
  const xml = `<settings><servers>
    <server><id>nexus3</id><username>a</username><password>b</password></server>
    <server><id>anypoint-exchange-v3</id><username>old</username><password>old</password></server>
    <server><id> anypoint-exchange-v3 </id><username>new</username><password>new</password></server>
  </servers></settings>`;
  assert.deepEqual(findDuplicateServerIds(xml), ['anypoint-exchange-v3']);
});

test('findDuplicateServerIds ignores commented-out blocks and empty input', () => {
  const xml = `<settings><servers>
    <server><id>nexus3</id></server>
    <!-- <server><id>nexus3</id></server> -->
  </servers></settings>`;
  assert.deepEqual(findDuplicateServerIds(xml), []);
  assert.deepEqual(findDuplicateServerIds(''), []);
  assert.deepEqual(findDuplicateServerIds(undefined), []);
});

test('duplicateServerIdsIn reads a file and returns [] when it is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maven-settings-dup-'));
  const p = join(dir, 'settings.xml');
  writeFileSync(p, '<settings><servers><server><id>x</id></server><server><id>x</id></server></servers></settings>');
  assert.deepEqual(duplicateServerIdsIn(p), ['x']);
  assert.deepEqual(duplicateServerIdsIn(join(dir, 'missing.xml')), []);
  rmSync(dir, { recursive: true, force: true });
});

// --- classifyMavenFailure: network-timeout ----------------------------------
//
// Maven 3.9.16 text, observed with -Daether.connector.requestTimeout / connectTimeout against a
// stalled / unreachable local server. The text before `Could not transfer` varies; the tail is stable.

const READ_JAR_LOG = [
  '[INFO] BUILD FAILURE',
  '[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.example:app:jar:1.0: Could not transfer artifact com.example:dummy:jar:1.0 from/to central (http://127.0.0.1:18005/): Read timed out -> [Help 1]',
].join('\n');

test('MAVEN_NETWORK_TIMEOUT_ARGS holds the Maven 3.9 and 3.10 aether flag pairs, built from the exported millisecond constants', () => {
  assert.equal(MAVEN_READ_TIMEOUT_MS, 120000);
  assert.equal(MAVEN_CONNECT_TIMEOUT_MS, 30000);
  assert.deepEqual(MAVEN_NETWORK_TIMEOUT_ARGS, [
    '-Daether.connector.requestTimeout=120000',
    '-Daether.connector.connectTimeout=30000',
    '-Daether.transport.http.requestTimeout=120000',
    '-Daether.transport.http.connectTimeout=30000',
  ]);
});

test('classifyMavenFailure: a jar "Read timed out" is network-timeout/read, with artifact, repo id and url', () => {
  const r = classifyMavenFailure(READ_JAR_LOG);
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.timeoutType, 'read');
  assert.equal(r.artifact, 'com.example:dummy:jar:1.0');
  assert.equal(r.repoId, 'central');
  assert.equal(r.url, 'http://127.0.0.1:18005/');
  assert.deepEqual(Object.keys(r).sort(), ['artifact', 'hint', 'kind', 'repoId', 'timeoutType', 'url']);
});

test('classifyMavenFailure: the network-timeout hint names artifact, repo, url and the stall, and says it is not an app defect', () => {
  const { hint } = classifyMavenFailure(READ_JAR_LOG);
  assert.match(hint, /com\.example:dummy:jar:1\.0/);
  assert.match(hint, /'central'/);
  assert.match(hint, /http:\/\/127\.0\.0\.1:18005\//);
  assert.match(hint, /download stalled \(no data received for 120 s\)/);
  assert.match(hint, /It needs working network, VPN and proxy access to http:\/\/127\.0\.0\.1:18005\//);
  // Diagnosis only: what to do next differs per step and is in SKILL.md, not in the hint.
  assert.doesNotMatch(hint, /re-run/i);
  assert.match(hint, /not a defect in the app/);
});

test('classifyMavenFailure: the pom / artifact-descriptor form names the pom that timed out', () => {
  const r = classifyMavenFailure(
    '[ERROR] Failed to execute goal on project app: Failed to read artifact descriptor for com.example:dummy:jar:1.0: The following artifacts could not be resolved: com.example:dummy:pom:1.0 (absent): Could not transfer artifact com.example:dummy:pom:1.0 from/to central (http://127.0.0.1:18005/): Read timed out'
  );
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.timeoutType, 'read');
  assert.equal(r.artifact, 'com.example:dummy:pom:1.0');
  assert.equal(r.repoId, 'central');
});

test('classifyMavenFailure: the plugin-resolution form is a network-timeout too', () => {
  const r = classifyMavenFailure(
    '[ERROR] Plugin org.apache.maven.plugins:maven-clean-plugin:3.2.0 or one of its dependencies could not be resolved: Failed to read artifact descriptor for org.apache.maven.plugins:maven-clean-plugin:jar:3.2.0: Could not transfer artifact org.apache.maven.plugins:maven-clean-plugin:pom:3.2.0 from/to bh (http://127.0.0.1:18080/): Read timed out -> [Help 1]'
  );
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.artifact, 'org.apache.maven.plugins:maven-clean-plugin:pom:3.2.0');
  assert.equal(r.repoId, 'bh');
  assert.equal(r.url, 'http://127.0.0.1:18080/');
});

test('classifyMavenFailure: "Connect timed out" is network-timeout/connect, and the hint says could not connect within 30 s', () => {
  const r = classifyMavenFailure(
    '[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.example:app:jar:1.0: Could not transfer artifact com.example:dummy:jar:1.0 from/to central (http://127.0.0.1:18009/): Connect to 127.0.0.1:18009 [/127.0.0.1] failed: Connect timed out -> [Help 1]'
  );
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.timeoutType, 'connect');
  assert.equal(r.artifact, 'com.example:dummy:jar:1.0');
  assert.equal(r.repoId, 'central');
  assert.equal(r.url, 'http://127.0.0.1:18009/');
  assert.match(r.hint, /could not connect within 30 s/);
  assert.doesNotMatch(r.hint, /no data received/);
});

test('classifyMavenFailure: "Operation timed out" (the OS gave up on the connect first) is network-timeout/connect', () => {
  const r = classifyMavenFailure(
    '[ERROR] Could not transfer artifact com.example:dummy:jar:1.0 from/to corp-nexus (https://nexus.corp.example/repo): Connect to nexus.corp.example:443 [nexus.corp.example/10.1.2.3] failed: Operation timed out'
  );
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.timeoutType, 'connect');
  assert.equal(r.repoId, 'corp-nexus');
  assert.equal(r.url, 'https://nexus.corp.example/repo');
});

test('classifyMavenFailure: "Connection timed out" (Linux ConnectException), with and without the trailing repeat, is network-timeout/connect', () => {
  for (const tail of ['Connection timed out', 'Connection timed out (Connection timed out)']) {
    const r = classifyMavenFailure(
      `[ERROR] Could not transfer artifact com.example:dummy:jar:1.0 from/to corp-nexus (https://nexus.corp.example/repo): Connect to nexus.corp.example:443 [nexus.corp.example/1.2.3.4] failed: ${tail}`
    );
    assert.equal(r.kind, 'network-timeout', tail);
    assert.equal(r.timeoutType, 'connect');
    assert.equal(r.repoId, 'corp-nexus');
    assert.equal(r.url, 'https://nexus.corp.example/repo');
    assert.match(r.hint, /could not connect within 30 s/);
  }
});

test('classifyMavenFailure: lowercase spellings ("connection timed out", "read timed out") are matched too', () => {
  const connect = classifyMavenFailure(
    '[ERROR] Could not transfer artifact a:b:jar:1 from/to central (http://h:1/): Connect to h:1 [h/10.0.0.1] failed: connection timed out'
  );
  assert.equal(connect.kind, 'network-timeout');
  assert.equal(connect.timeoutType, 'connect');
  const read = classifyMavenFailure('[ERROR] Could not transfer artifact a:b:jar:1 from/to central (http://h:1/): read timed out');
  assert.equal(read.kind, 'network-timeout');
  assert.equal(read.timeoutType, 'read');
});

test('classifyMavenFailure: network-timeout is found with CRLF line endings', () => {
  assert.equal(classifyMavenFailure(READ_JAR_LOG.split('\n').join('\r\n')).kind, 'network-timeout');
});

test('classifyMavenFailure: a column-0 stack-trace timeout counts only when the embedded container failed to boot', () => {
  const transfer = 'Caused by: org.eclipse.aether.transfer.ArtifactTransferException: Could not transfer artifact a:b:pom:1 from/to studio (https://repository.mulesoft.org/nexus/content/groups/studio): Read timed out';
  assert.equal(classifyMavenFailure([
    'java.lang.IllegalStateException: Cannot start embedded container',
    transfer,
    '[ERROR] An error occurred: java.lang.IllegalStateException: Cannot start embedded container',
  ].join('\n')).kind, 'network-timeout');
  // Same stack line after a handled WARN, build failed for another reason: not the cause.
  assert.equal(classifyMavenFailure([
    'WARN  2026-12-10 11:41:41,170 [main] org.eclipse.aether: Failed to resolve optional artifact',
    transfer,
    '[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.2.5:test (test) on project p: There are test failures',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: a recovered [WARNING] timeout on a build that failed for another reason stays none', () => {
  assert.equal(classifyMavenFailure([
    '[WARNING] Could not transfer artifact com.example:dummy:jar:1.0 from/to central (http://127.0.0.1:18005/): Read timed out',
    '[INFO] Downloaded from mirror: https://repo.example/com/example/dummy/1.0/dummy-1.0.jar (12 kB at 3.0 kB/s)',
    '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.14.1:compile (default-compile) on project app: Compilation failure',
  ].join('\n')).kind, 'none');
});

test('classifyMavenFailure: timeout-looking text outside a "Could not transfer" line is none', () => {
  assert.equal(classifyMavenFailure('[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project app: java.net.SocketTimeoutException: Read timed out').kind, 'none');
  assert.equal(classifyMavenFailure('[ERROR] Tests run: 3, Failures: 1 <<< FAILURE! testClient Connect timed out').kind, 'none');
});

// Precedence. Auth beats timeout: a rejected credential is deterministic and only the user can fix
// it, while a timeout can be transient, so a log holding both reports the auth failure (the
// existing kinds' results are unchanged by the timeout check). Timeout beats munit-maven-incompat:
// a download that timed out means the build did not get far enough for the MUnit crash to be why it
// failed.
const AUTH_ERROR_LINE = '[ERROR] Failed to read artifact descriptor for a:b:jar:1: Could not transfer artifact a:b:pom:1 from/to corp-nexus (https://nexus.corp.example/repo): status code: 401, reason phrase: Unauthorized (401)';
const TIMEOUT_ERROR_LINE = '[ERROR] Failed to read artifact descriptor for c:d:jar:1: Could not transfer artifact c:d:pom:1 from/to central (http://127.0.0.1:18005/): Read timed out';

test('classifyMavenFailure: precedence: a credential rejection beats a timeout in the same log, in either order', () => {
  for (const lines of [[AUTH_ERROR_LINE, TIMEOUT_ERROR_LINE], [TIMEOUT_ERROR_LINE, AUTH_ERROR_LINE]]) {
    const r = classifyMavenFailure(lines.join('\n'));
    assert.equal(r.kind, 'other-repo-auth');
    assert.equal(r.repoId, 'corp-nexus');
  }
  // Also the bare legacy 401 (no parsable repo) outranks a timeout.
  assert.equal(classifyMavenFailure([TIMEOUT_ERROR_LINE, '[ERROR] Return code is: 401, ReasonPhrase: Unauthorized.'].join('\n')).kind, 'exchange-auth');
});

test('classifyMavenFailure: precedence: a timeout beats the MUnit 2.x incompatibility in the same log', () => {
  const r = classifyMavenFailure([TIMEOUT_ERROR_LINE, MUNIT2_MAVEN39_LOG].join('\n'));
  assert.equal(r.kind, 'network-timeout');
  assert.equal(r.artifact, 'c:d:pom:1');
  // ...and the MUnit log alone is unchanged.
  assert.equal(classifyMavenFailure(MUNIT2_MAVEN39_LOG).kind, 'munit-maven-incompat');
});

test('classifyMavenFailure: ordinary failures keep their kind and carry no timeoutType', () => {
  for (const log of [
    "[ERROR] cvc-complex-type.3.2.2: Attribute 'method' is not allowed",
    '[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.14.1:compile (default-compile) on project app: Compilation failure',
    '[ERROR] Could not transfer artifact a:b:jar:1 from/to central (https://repo.maven.apache.org/maven2): status code: 404, reason phrase: Not Found (404)',
    '',
  ]) {
    const r = classifyMavenFailure(log);
    assert.equal(r.kind, 'none');
    assert.ok(!('timeoutType' in r));
  }
  assert.equal(classifyMavenFailure(AUTH_ERROR_LINE).kind, 'other-repo-auth');
});
