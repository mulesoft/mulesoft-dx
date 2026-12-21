// Run: node --test skills/mule-development/upgrade-mule-app/scripts/munit_summary_grep.test.mjs
// Checks the Step 17 pass-gate grep documented in SKILL.md against MUnit summary logs:
// plain, more than one summary block, and ANSI-colored output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
const m = /`grep -nE '(MUnit Run Summary[^']*)' <log>`/.exec(skill);

// Lines as MUnit's MavenResultPrinter prints them, with per-suite lines from both runners.
const summary = (module, failures) => [
  `[INFO] --- munit:3.7.7:test (test) @ ${module} ---`,
  '[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 1.2 sec',
  `[INFO] Tests run: 2 - Failed: ${failures} - Errors: 0 - Skipped: 0 - Time elapsed: 0.8 sec`,
  '[INFO] MUnit Run Summary - Product: MULE_EE, Version: 4.9.22',
  '[INFO]  >> a-test-suite.xml test result: Tests: 3, Errors: 0, Failures: 0, Skipped: 0',
  `[INFO]  >> b-test-suite.xml test result: Tests: 2, Errors: 0, Failures: ${failures}, Skipped: 0`,
  ...(failures ? ['[INFO] \t --- b-flow-returns-tier <<< FAILED'] : []),
  '[INFO]  > Tests:   \t5',
  '[INFO]  > Errors:  \t0',
  `[INFO]  > Failures:\t${failures}`,
  '[INFO]  > Skipped: \t0',
];

const colorize = (line) => line.replace(/^\[INFO\]/, '[\x1b[1;34mINFO\x1b[m]');

function grep(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'munit-grep-'));
  try {
    const log = join(dir, 'munit.log');
    writeFileSync(log, lines.join('\n') + '\n');
    const r = spawnSync('grep', ['-nE', m[1], log], { encoding: 'utf8' });
    return r.stdout.split('\n').filter(Boolean).map((l) => l.replace(/^\d+:/, ''));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const totals = (out) => out.filter((l) => /> (Tests|Errors|Failures|Skipped):/.test(l));

test('SKILL.md documents the Step 17 grep', () => {
  assert.ok(m, 'no `grep -nE \'MUnit Run Summary…\' <log>` command found in SKILL.md');
});

test('plain log: matches the header and the four totals only', () => {
  const out = grep(summary('app', 1));
  assert.equal(out.length, 5);
  assert.match(out[0], /MUnit Run Summary/);
  assert.equal(totals(out).length, 4);
  assert.ok(out.every((l) => !/Tests run:| >> /.test(l)), 'per-suite lines must not match');
});

test('more than one summary block: every block is returned', () => {
  const out = grep([...summary('module-a', 0), '[INFO] Skipping execution of munit because it has already been run', ...summary('module-b', 1)]);
  assert.equal(out.filter((l) => /MUnit Run Summary/.test(l)).length, 2);
  assert.deepEqual(totals(out).filter((l) => /Failures/.test(l)).map((l) => l.trim().slice(-1)), ['0', '1']);
});

test('ANSI-colored log: the totals still match', () => {
  const out = grep(summary('app', 0).map(colorize));
  assert.equal(totals(out).length, 4);
  assert.ok(out.every((l) => !/Tests run:| >> /.test(l)), 'per-suite lines must not match');
});
