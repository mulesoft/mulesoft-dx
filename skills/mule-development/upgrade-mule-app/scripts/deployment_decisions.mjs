#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Step 12.4 helper: validate operator-typed deployment muleVersion values and record
// the operator's per-target decisions into tmp/upgrade-targets.json. Input comes on
// stdin (use a QUOTED heredoc, <<'EOF') so operator text never passes through shell or
// jq quoting — a ', ", or \ in a typed value can't break anything.
//
// Usage:
//   node deployment_decisions.mjs validate [projectDir]   stdin lines: <id> <value…>
//   node deployment_decisions.mjs record   [projectDir]   stdin lines: <id> <set|keep|remind> [<value…>]
//   Reads: ${DEPLOYMENT_TARGETS_FILE} or tmp/deployment-targets.json (from Step 11c)
//   record also reads/writes ${UPGRADE_TARGETS_FILE} or tmp/upgrade-targets.json
//   (`.deploymentTargets[]`, replaced as a whole). Both paths resolve against projectDir.
//
// validate prints JSON: [{id, element, value, warnings:[…]}] — warnings never block.
// record prints one summary line. Exit 1 on bad input (unknown id, `set` without a value,
// unknown decision, unreadable/unwritable file); nothing is written in that case.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validateDeploymentValue } from '../lib/pom-edit.mjs';

const fail = (msg) => { process.stderr.write(`❌ ${msg}\n`); process.exit(1); };
const mode = process.argv[2];
if (mode !== 'validate' && mode !== 'record') fail('usage: deployment_decisions.mjs <validate|record> [projectDir]  (lines on stdin)');
const projectDir = resolve(process.argv[3] || '.');
const detectedFile = resolve(projectDir, process.env.DEPLOYMENT_TARGETS_FILE || 'tmp/deployment-targets.json');
const targetsFile = resolve(projectDir, process.env.UPGRADE_TARGETS_FILE || 'tmp/upgrade-targets.json');

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return fail(`cannot read ${f}: ${e.message}`); } };
const detected = readJson(detectedFile);
const byId = new Map((detected.targets || []).map((t) => [t.id, t]));

const lines = readFileSync(0, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
if (!lines.length) fail('no input lines on stdin');
const known = (id) => byId.get(id) || fail(`unknown deployment target id '${id}' (see ${detectedFile})`);

if (mode === 'validate') {
  const out = lines.map((l) => {
    const m = l.match(/^(\S+)\s+(.+)$/) || fail(`expected '<id> <value>', got '${l}'`);
    const t = known(m[1]);
    return { id: t.id, element: t.element, value: m[2], warnings: validateDeploymentValue(m[2], t.element, detected.target.mule, detected.target.java) };
  });
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else {
  const seen = new Set();
  const decisions = lines.map((l) => {
    const m = l.match(/^(\S+)\s+(\S+)(?:\s+(.+))?$/) || fail(`expected '<id> <set|keep|remind> [value]', got '${l}'`);
    const [, id, decision, value] = m;
    known(id);
    if (seen.has(id)) fail(`duplicate decision for '${id}'`);
    seen.add(id);
    if (!['set', 'keep', 'remind'].includes(decision)) fail(`unknown decision '${decision}' for '${id}' (set|keep|remind)`);
    if (decision === 'set' && !value) fail(`'set' for '${id}' needs a value`);
    return decision === 'set' ? { id, decision, to: value } : { id, decision };
  });
  const targets = readJson(targetsFile);
  targets.deploymentTargets = decisions;
  try {
    mkdirSync(dirname(targetsFile), { recursive: true });
    const tmp = `${targetsFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(targets, null, 2) + '\n');
    renameSync(tmp, targetsFile);
  } catch (e) { fail(`cannot write ${targetsFile}: ${e.message}`); }
  process.stdout.write(`recorded ${decisions.length} deployment decision(s) in ${targetsFile}\n`);
}
