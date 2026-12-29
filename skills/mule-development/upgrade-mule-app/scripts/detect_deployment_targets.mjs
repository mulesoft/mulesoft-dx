#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Step 11c — find every deployment `<muleVersion>` in mule-maven-plugin
// (cloudHubDeployment, cloudhub2Deployment, runtimeFabricDeployment, armDeployment,
// standaloneDeployment) and classify it against the upgrade target. Read-only.
//
// The skill never derives a new deployment value (an RTF/CH2 image tag carries a
// per-patch build number that can't be known offline): Step 12.4 asks the operator
// for each non-aligned entry, and Step 14 writes exactly what they supplied.
//
// Usage:
//   node detect_deployment_targets.mjs [projectDir]
//   Reads:  ${UPGRADE_TARGETS_FILE} or tmp/upgrade-targets.json (.mule.to, .java.to)
//   Output: ${DEPLOYMENT_TARGETS_FILE} or tmp/deployment-targets.json
//
// Output JSON: { target:{mule,java}, targets:[{id, element, profile, line, current,
//   property, resolved, status, format, reason, suggestion?}], needsDecision, warnings }
// status: aligned | stale | newer | unresolved | unknown. `newer` (asks for a runtime
// newer than the target) is reported but never prompted for. Prints one line per target,
// `note:` lines for `warnings` (e.g. a <parent> POM that isn't scanned) and
// `needsDecision=<n>` (stale + unknown).
// Exit 0 normally; exit 1 when the inputs are missing/invalid or the result can't be written.
// UPGRADE_TARGETS_FILE / DEPLOYMENT_TARGETS_FILE resolve against projectDir.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findDeploymentTargets, classifyDeploymentTarget } from '../lib/pom-edit.mjs';

process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); });

const projectDir = resolve(process.argv[2] || '.');
const targetsFile = resolve(projectDir, process.env.UPGRADE_TARGETS_FILE || 'tmp/upgrade-targets.json');
const outPath = resolve(projectDir, process.env.DEPLOYMENT_TARGETS_FILE || 'tmp/deployment-targets.json');

let targets;
try {
  targets = JSON.parse(readFileSync(targetsFile, 'utf8'));
} catch (e) {
  process.stderr.write(`❌ cannot read ${targetsFile}: ${e.message}\n`);
  process.exit(1);
}
const mule = targets?.mule?.to;
const java = targets?.java?.to;
if (!mule || !java) {
  process.stderr.write(`❌ ${targetsFile} is missing mule.to or java.to\n`);
  process.exit(1);
}
const pomPath = join(projectDir, 'pom.xml');
if (!existsSync(pomPath)) {
  process.stderr.write(`❌ ${pomPath} not found\n`);
  process.exit(1);
}

const pomText = readFileSync(pomPath, 'utf8');
const found = findDeploymentTargets(pomText);
const classified = found.map((d) => classifyDeploymentTarget(d, mule, String(java)));
const needsDecision = classified.filter((c) => c.status === 'stale' || c.status === 'unknown').length;
const warnings = [];
// Only this pom.xml is scanned. A `<parent>` may carry the mule-maven-plugin config or the
// `${prop}` a tag points at — say so instead of reporting a silent "nothing found".
if (/<parent>[\s\S]*?<\/parent>/.test(pomText.replace(/<!--[\s\S]*?-->/g, ''))) {
  warnings.push('pom.xml declares a <parent>; deployment blocks and properties defined in the parent POM are NOT scanned — check its mule-maven-plugin configuration by hand');
}
const result = { target: { mule, java: String(java) }, targets: classified, needsDecision, warnings };

try {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
} catch (e) {
  process.stderr.write(`❌ Failed to write ${outPath}: ${e.message}\n`);
  process.exit(1);
}
for (const c of classified) {
  process.stdout.write(`${c.status.padEnd(10)} ${c.id}  muleVersion=${c.current}${c.property && c.resolved != null ? ` (= ${c.resolved})` : ''}  — ${c.reason}\n`);
}
for (const w of warnings) process.stdout.write(`note: ${w}\n`);
process.stdout.write(`deploymentTargets=${classified.length} needsDecision=${needsDecision}\n`);
