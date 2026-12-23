// Run: node --test skills/mule-development/upgrade-mule-app/scripts/skill_mvn_network_timeouts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAVEN_NETWORK_TIMEOUT_ARGS, MAVEN_READ_TIMEOUT_MS, MAVEN_CONNECT_TIMEOUT_MS } from '../lib/maven-settings.mjs';

// Maven waits up to 30 minutes by default on a repository that stops answering, so an unreachable
// repository looked like a hung baseline build. Every `mvn` command the skill tells the agent to run
// must carry both timeouts under both names (Maven 3.9 `aether.connector.*`, Maven 3.10
// `aether.transport.http.*`), with the values the node scripts
// use (MAVEN_NETWORK_TIMEOUT_ARGS in lib/maven-settings.mjs).
const skillDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const FLAGS = MAVEN_NETWORK_TIMEOUT_ARGS;

// A "command" is an `mvn` invocation the agent would run, not a mention of Maven:
//  - every non-comment line inside a fenced code block that runs `mvn` (as its own word) with arguments;
//  - every inline code span that runs `mvn` with the `${MVN_SETTINGS...}` idiom, unless it is an
//    elided fragment (`...`), e.g. the write_maven_settings.mjs table row that explains when to omit `-s`.
// Out of scope on purpose: `mvn -v` / `mvn --version` (a version probe, no network), and prose spans
// such as `mvn clean package`, `mvn test` or `mvn clean package -DskipTests` that name the build or its
// gate rather than a command to run. Inline spans are only recognised by the `${MVN_SETTINGS` idiom
// because those prose spans are indistinguishable from a command by their text alone, so a stricter
// inline match would flag them; an inline command without the idiom is not caught (fenced ones are).
const MVN_WITH_ARGS = /(?:^|[\s`;|&(])mvn\s+(?!-v\b|--version\b)\S/;

function mvnCommands(md) {
  const found = [];
  let inFence = false;
  md.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
    if (inFence) {
      if (!/^\s*#/.test(line) && MVN_WITH_ARGS.test(line)) found.push({ line: i + 1, text: line.trim() });
      return;
    }
    for (const [, span] of line.matchAll(/`([^`\n]+)`/g)) {
      if (MVN_WITH_ARGS.test(span) && span.includes('${MVN_SETTINGS') && !span.includes('...')) {
        found.push({ line: i + 1, text: span });
      }
    }
  });
  return found;
}

const commands = mvnCommands(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'));

test('finds the skill\'s mvn commands (guards against the scanner matching nothing)', () => {
  // Step 3c baseline (4 variants), Step 16 build + Trigger A + Trigger B, Step 17 (local-runtime + loop),
  // Step 18 confirm, Quick Reference.
  assert.ok(commands.length >= 11, `expected at least 11 mvn commands, found ${commands.length}`);
});

test('every mvn command in SKILL.md carries all four network timeout flags', () => {
  for (const { line, text } of commands) {
    for (const flag of FLAGS) {
      assert.ok(text.split(/\s+/).includes(flag), `SKILL.md:${line} is missing ${flag}: ${text}`);
    }
  }
});

test('the timeout values are identical everywhere and never overridden', () => {
  const md = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const values = (prefix, name) => [...md.matchAll(new RegExp(`-Daether\\.${prefix}\\.${name}=(\\w+)`, 'g'))].map((m) => m[1]);
  for (const prefix of ['connector', 'transport\\.http']) {
    assert.deepEqual([...new Set(values(prefix, 'requestTimeout'))], [String(MAVEN_READ_TIMEOUT_MS)]);
    assert.deepEqual([...new Set(values(prefix, 'connectTimeout'))], [String(MAVEN_CONNECT_TIMEOUT_MS)]);
  }
});

test('the flags follow the settings idiom, which stays intact', () => {
  for (const { line, text } of commands.filter((c) => c.text.includes('${MVN_SETTINGS'))) {
    assert.ok(
      text.includes(`mvn \${MVN_SETTINGS:+-s} \${MVN_SETTINGS:+"$MVN_SETTINGS"} ${FLAGS.join(' ')}`),
      `SKILL.md:${line}: flags must directly follow the two-expansion settings idiom: ${text}`,
    );
  }
});
