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
//   property, resolved, status, format, reason, suggestion?}], needsDecision }
// status: aligned | stale | unresolved | unknown. Prints one line per target and
// `needsDecision=<n>` (stale + unknown). Exit 0 always unless inputs are missing (1).
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findDeploymentTargets, classifyDeploymentTarget } from '../lib/pom-edit.mjs';

process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); });

const projectDir = resolve(process.argv[2] || '.');
const targetsFile = process.env.UPGRADE_TARGETS_FILE || 'tmp/upgrade-targets.json';
const outPath = process.env.DEPLOYMENT_TARGETS_FILE || 'tmp/deployment-targets.json';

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

const found = findDeploymentTargets(readFileSync(pomPath, 'utf8'));
const classified = found.map((d) => classifyDeploymentTarget(d, mule, String(java)));
const needsDecision = classified.filter((c) => c.status === 'stale' || c.status === 'unknown').length;
const result = { target: { mule, java: String(java) }, targets: classified, needsDecision };

try {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
} catch (e) {
  process.stderr.write(`⚠️  Failed to write ${outPath}: ${e.message}\n`);
}
for (const c of classified) {
  process.stdout.write(`${c.status.padEnd(10)} ${c.id}  muleVersion=${c.current}${c.property && c.resolved != null ? ` (= ${c.resolved})` : ''}  — ${c.reason}\n`);
}
process.stdout.write(`deploymentTargets=${classified.length} needsDecision=${needsDecision}\n`);
