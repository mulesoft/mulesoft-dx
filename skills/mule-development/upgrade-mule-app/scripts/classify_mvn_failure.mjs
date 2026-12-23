#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Classify a FAILED mvn run so Step 16/17 can stop on a credential or network problem instead
// of spending a code/test-fix retry on it: whose credential was rejected, or a dependency
// download that stalled or could not connect (the skill's mvn calls pass
// the request/connect timeouts under both the Maven 3.9 (aether.connector.*) and Maven 3.10
// (aether.transport.http.*) names, so a hung download fails in minutes
// instead of Maven's 30 min default). Also names the one toolchain incompatibility Step 3c's
// baseline build hits on its own: MUnit 2.x on the required Maven 3.9.x.
//
// Usage: node scripts/classify_mvn_failure.mjs <mvn-log-file>
// Output JSON (stdout): { kind, repoId, url, artifact, hint }   (+ timeoutType on 'network-timeout')
//   kind: 'mulesoft-ee-auth' | 'exchange-auth' | 'other-repo-auth' | 'network-timeout' | 'munit-maven-incompat' | 'none'
//     mulesoft-ee-auth / other-repo-auth  the user's own repository credentials are needed
//     exchange-auth                       the Anypoint CLI session expired
//     network-timeout                     a dependency download stalled (timeoutType 'read': no data
//                                         for 120 s) or could not connect (timeoutType 'connect':
//                                         30 s); artifact / repoId / url name it. Not an app defect,
//                                         not a credential problem. The hint is a diagnosis
//                                         only; SKILL.md says what each step does next.
//                                         A credential rejection in the same log wins (auth kinds
//                                         come first).
//     munit-maven-incompat                munit-maven-plugin 2.x crashed on Maven 3.9.x
//                                         (`NullPointerException: modelCacheFactory cannot be
//                                         null`) — not an app defect, not a credential problem;
//                                         remedy: MUnit 3.x (or a packaging-only baseline)
//     none                                none of the above (a code/test/build defect)
// Exit code is always 0 for a readable log (the answer is in `kind`).
import { readFileSync } from 'node:fs';
import { classifyMavenFailure } from '../lib/maven-settings.mjs';

const file = process.argv[2];
if (!file) {
  process.stderr.write('usage: classify_mvn_failure.mjs <mvn-log-file>\n');
  process.exit(2);
}
let text;
try {
  text = readFileSync(file, 'utf8');
} catch (e) {
  process.stderr.write(`cannot read ${file}: ${e.message}\n`);
  process.exit(2);
}
process.stdout.write(JSON.stringify(classifyMavenFailure(text)) + '\n');
