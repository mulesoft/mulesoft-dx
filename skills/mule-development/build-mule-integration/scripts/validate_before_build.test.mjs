// Run: node --test skills/mule-development/build-mule-integration/scripts/validate_before_build.test.mjs
// Checks the [A-XSD] schemaLocation rule by running the validator on small generated projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'validate_before_build.mjs');
const NS = 'http://www.mulesoft.org/schema/mule';

/** Validates a project with one flow file that declares xmlns:<prefix> for <suffix> and points it at <xsd>. */
function validate({ prefix, suffix, xsd, artifactId }) {
  const dir = mkdtempSync(join(tmpdir(), 'validate-before-build-'));
  try {
    mkdirSync(join(dir, 'src', 'main', 'mule'), { recursive: true });
    writeFileSync(join(dir, 'pom.xml'), `<project><dependencies><dependency>
      <groupId>org.example</groupId>
      <artifactId>${artifactId}</artifactId>
    </dependency></dependencies></project>\n`);
    writeFileSync(join(dir, 'src', 'main', 'mule', 'interface.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="${NS}/core"
      xmlns:${prefix}="${NS}/${suffix}"
      xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
      xsi:schemaLocation="${NS}/core ${NS}/core/current/mule.xsd
        ${NS}/${suffix} ${NS}/${suffix}/current/${xsd}">
</mule>\n`);
    return spawnSync(process.execPath, [script, dir], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, DO_NOT_TRACK: '1' },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const apikit = { prefix: 'apikit', suffix: 'mule-apikit', artifactId: 'mule-apikit-module' };
const http = { prefix: 'http', suffix: 'http', artifactId: 'mule-http-connector' };

test('accepts mule-apikit.xsd for the mule-apikit namespace (#239)', () => {
  const r = validate({ ...apikit, xsd: 'mule-apikit.xsd' });
  assert.equal(r.status, 0, r.stderr);
});

test('still rejects a wrong XSD for the mule-apikit namespace, and suggests the real one', () => {
  const r = validate({ ...apikit, xsd: 'apikit.xsd' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\[A-XSD\].*Expected '[^']*\/mule-apikit\/current\/mule-apikit\.xsd'/);
});

test('still adds the mule- prefix for other namespaces', () => {
  assert.equal(validate({ ...http, xsd: 'mule-http.xsd' }).status, 0);
  const r = validate({ ...http, xsd: 'http.xsd' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\[A-XSD\].*Expected '[^']*\/http\/current\/mule-http\.xsd'/);
});
