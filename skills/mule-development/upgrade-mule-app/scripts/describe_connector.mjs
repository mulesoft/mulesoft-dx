#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill (adapted from
// build-mule-integration/scripts/describe_connector.mjs; adds Mode C and a
// Java-17+ gate).
//
// Runs `anypoint-cli-v4 dx mule describe-connector` for the drafted GAV
// and persists the full response under tmp/connector-metadata/. Echoes a
// human-readable digest to stdout.
//
// Three describe modes:
//   A — Connector summary (no flags)
//   B — Per-operation / per-source (--type operation|source --name <name>)
//   C — Per-config connection provider
//       (--type connection-provider --name <provider> --config-name <config>)
//
// Mode C exists because the connection-provider DSL
// `elementName` isn't in Mode-A output. Mode C's response carries it, so
// Phase C can write the right `<prefix:config>` child element.
//
// Usage:
//   node scripts/describe_connector.mjs <nickname>
//   node scripts/describe_connector.mjs <nickname> --type operation|source --name <name>
//   node scripts/describe_connector.mjs <nickname> --type connection-provider --name <provider> --config-name <config>
//
// Exit codes:
//   0  metadata fetched and digest written
//   1  bad args / missing GAV / Java gate / spawn or CLI failure / structural guard
//   5  CLI returned unparseable JSON
import { argv, exit, env, stderr, stdout } from 'node:process';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { mkdirp } from '../lib/fsx.mjs';
import { parseJavaVersion } from '../lib/platform.mjs';
import { findBundledJdk, javaHomeFixHint } from '../lib/jdk.mjs';
import { checkReleasesRepo, RELEASES_REPO_URL } from '../lib/releases-repo.mjs';
import { anypointEnv, checkDxPluginVersion, DX_PLUGIN_MIN_LABEL, DX_PLUGIN_UPGRADE_CMD, hasNoCliErrorText, stripJvmOptionsBanners } from '../lib/anypoint.mjs';
import { recordDescribe } from '../lib/step-timing.mjs';

// Correlate a describe-connector failure with an outdated DX plugin rather
// than guessing — Step 1 already gates on DX_PLUGIN_MIN_LABEL, but a plugin
// installed/upgraded after Step 1 ran (or a describe invoked outside the
// full skill flow) wouldn't have been caught there. Only attach the hint
// when the plugin is actually below floor; otherwise this is a different
// failure and the hint would mislabel it.
function dxPluginVersionHint() {
  const { parsed, inRange } = checkDxPluginVersion();
  if (!parsed || inRange) return '';
  return `   possible cause: @salesforce/anypoint-cli-dx-mule-plugin ${parsed.version} is below the required ${DX_PLUGIN_MIN_LABEL} — below this floor describe-connector's auth silently fails for some connectors, and the bundled Flow Design Service exits with no output against runtimes released from 2026-10-07 (e.g. 4.9.22). (This connector may not be affected, in which case the real cause is something else below.)\n` +
    `   fix: ${DX_PLUGIN_UPGRADE_CMD}, then re-run \`anypoint-cli-v4 plugins\` and confirm it now shows ${DX_PLUGIN_MIN_LABEL} or higher before retrying.\n`;
}

// ------------------------------------------------------------------
// Java 17+ gate
// ------------------------------------------------------------------
// Under Java 8/11 the CLI still exits 0 but returns a DEGRADED describe —
// config-provider entries collapse to {name, connectionProviders: []} with
// no `parameters` / `attributes`, hiding required-attribute changes on
// config elements. Downstream Phase-C diffs then silently sign off, and
// mvn's XSD validator fails at process-classes.
// Override for legacy-JDK repro: ALLOW_LEGACY_JAVA_FOR_DESCRIBE=1.
if (!env.ALLOW_LEGACY_JAVA_FOR_DESCRIBE) {
  const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';
  // Parse the whole output, not line 1: _JAVA_OPTIONS / JAVA_TOOL_OPTIONS make the JVM print a `Picked up ...` banner first.
  const probeJava = (bin) => {
    const probe = spawnSync(bin, ['-version'], { encoding: 'utf8' });
    const out = (probe.stderr || probe.stdout || '').trim();
    const parsed = parseJavaVersion(out);
    const versionLine = out.split(/\r?\n/).find((l) => /\bversion "/.test(l)) ?? parsed.raw;
    return { major: parsed.major, out, versionLine, error: probe.error };
  };
  // JAVA_HOME's java if present, else `java` on PATH (spawnSync resolves PATH on every OS).
  let javaBin = 'java';
  if (env.JAVA_HOME) {
    const candidate = path.join(env.JAVA_HOME, 'bin', javaExe);
    if (existsSync(candidate)) javaBin = candidate;
  }
  let java = probeJava(javaBin);
  if (java.major === null || java.major < 17) {
    // Fall back to the JDK bundled with Anypoint Code Builder and point the CLI at it.
    const bundled = findBundledJdk(17);
    if (bundled) {
      process.env.JAVA_HOME = bundled.javaHome;
      process.env.PATH = `${path.join(bundled.javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`;
      stderr.write(`ℹ️  describe_connector.mjs: using bundled Java ${bundled.major} at ${bundled.javaHome}\n`);
      java = { ...java, major: bundled.major };
    }
  }
  if (java.major === null) {
    if (java.error?.code === 'ENOENT') {
      stderr.write('❌ describe_connector.mjs: no Java found (JAVA_HOME unset/invalid, none on PATH, no bundled JDK) — Java 17+ is required\n');
    } else {
      stderr.write(`❌ describe_connector.mjs: could not read a Java version from \`${javaBin} -version\`; Java 17+ is required\n`);
      stderr.write(`   output:\n${(java.out || java.error?.message || '(empty)').replace(/^/gm, '     ')}\n`);
    }
    stderr.write(`   Fix: ${javaHomeFixHint(17)} (or point at a Java 17+ install) and re-run.\n`);
    stderr.write('   Override: set ALLOW_LEGACY_JAVA_FOR_DESCRIBE=1 only if you truly need a legacy-JDK describe.\n');
    exit(1);
  }
  if (java.major < 17) {
    stderr.write(`❌ describe_connector.mjs: Java ${java.major} detected (${java.versionLine}); Java 17+ is required\n`);
    stderr.write('   Under Java 8/11 the describe returns a degraded schema (empty configs[].parameters) that hides required-attribute changes.\n');
    stderr.write(`   Fix: ${javaHomeFixHint(17)} (or point at a Java 17+ install) and re-run.\n`);
    stderr.write('   Or run scripts/resolve_jdk.mjs 17 to find/download a JDK and use its javaHome.\n');
    stderr.write('   Override: set ALLOW_LEGACY_JAVA_FOR_DESCRIBE=1 only if you truly need a legacy-JDK describe.\n');
    exit(1);
  }
}

// ------------------------------------------------------------------
// Usage + arg parsing
// ------------------------------------------------------------------

function usage() {
  const argv0 = argv[1] || 'describe_connector.mjs';
  stderr.write(`Usage: ${argv0} <nickname>\n`);
  stderr.write(`       ${argv0} <nickname> --type operation|source --name <name>\n`);
  stderr.write(`       ${argv0} <nickname> --type connection-provider --name <provider> --config-name <config>\n`);
  stderr.write(`  e.g. ${argv0} sfdc\n`);
  stderr.write(`       ${argv0} sfdc --type operation --name query\n`);
  stderr.write(`       ${argv0} sfdc --type connection-provider --name basic-connection --config-name sfdc-config\n`);
}

const rawArgs = argv.slice(2);
const NICKNAME = rawArgs.shift();
if (!NICKNAME) { usage(); exit(1); }

let TYPE = '';
let NAME = '';
let CONFIG_NAME = '';

while (rawArgs.length > 0) {
  const a = rawArgs.shift();
  if (a === '--type') {
    if (rawArgs.length < 1) { stderr.write('❌ --type requires a value\n'); usage(); exit(1); }
    TYPE = rawArgs.shift();
  } else if (a === '--name') {
    if (rawArgs.length < 1) { stderr.write('❌ --name requires a value\n'); usage(); exit(1); }
    NAME = rawArgs.shift();
  } else if (a === '--config-name') {
    if (rawArgs.length < 1) { stderr.write('❌ --config-name requires a value\n'); usage(); exit(1); }
    CONFIG_NAME = rawArgs.shift();
  } else {
    stderr.write(`❌ Unknown argument: ${a}\n`); usage(); exit(1);
  }
}

if (TYPE && !NAME) { stderr.write('❌ --type requires --name (both flags must be set together)\n'); usage(); exit(1); }
if (NAME && !TYPE) { stderr.write('❌ --name requires --type (both flags must be set together)\n'); usage(); exit(1); }
if (TYPE && TYPE !== 'operation' && TYPE !== 'source' && TYPE !== 'connection-provider') {
  stderr.write(`❌ --type must be 'operation', 'source', or 'connection-provider' (got '${TYPE}')\n`);
  usage();
  exit(1);
}
if (TYPE === 'connection-provider' && !CONFIG_NAME) {
  stderr.write('❌ --type connection-provider requires --config-name <config>\n');
  usage();
  exit(1);
}
if (CONFIG_NAME && TYPE !== 'connection-provider') {
  stderr.write('❌ --config-name is only valid with --type connection-provider\n');
  usage();
  exit(1);
}

// Path-traversal guards — NICKNAME/NAME/CONFIG_NAME land in filenames below.
function isUnsafeSegment(s) {
  return !s || s.includes('/') || s.includes('\\') || s === '..' || s === '.' || s.split(/[\\/]/).includes('..');
}
if (isUnsafeSegment(NICKNAME)) {
  stderr.write(`❌ Bad nickname: '${NICKNAME}' (must not contain path separators or '..')\n`);
  exit(1);
}
if (NAME && isUnsafeSegment(NAME)) {
  stderr.write(`❌ Bad name: '${NAME}' (must not contain path separators or '..')\n`);
  exit(1);
}
if (CONFIG_NAME && isUnsafeSegment(CONFIG_NAME)) {
  stderr.write(`❌ Bad config-name: '${CONFIG_NAME}' (must not contain path separators or '..')\n`);
  exit(1);
}

// ------------------------------------------------------------------
// Paths + GAV resolution
// ------------------------------------------------------------------

const CHOICES_DIR  = env.CONNECTOR_CHOICES_DIR  || 'tmp/connector-choices';
const VERSIONS_DIR = env.CONNECTOR_VERSIONS_DIR || 'tmp/connector-versions';
const METADATA_DIR = env.CONNECTOR_METADATA_DIR || 'tmp/connector-metadata';
const ERRORS_DIR   = env.CONNECTOR_ERRORS_DIR   || 'tmp/connector-errors';

let METADATA_JSON;
let ERRORS_JSON;
if (TYPE === 'connection-provider') {
  METADATA_JSON = path.join(METADATA_DIR, `${NICKNAME}-${CONFIG_NAME}-${NAME}.json`);
  ERRORS_JSON = path.join(ERRORS_DIR, `${NICKNAME}.${CONFIG_NAME}.${NAME}.json`);
} else if (NAME) {
  METADATA_JSON = path.join(METADATA_DIR, `${NICKNAME}-${NAME}.json`);
  ERRORS_JSON = path.join(ERRORS_DIR, `${NICKNAME}.${NAME}.json`);
} else {
  METADATA_JSON = path.join(METADATA_DIR, `${NICKNAME}.json`);
  ERRORS_JSON = path.join(ERRORS_DIR, `${NICKNAME}.json`);
}

const draftPath  = path.join(CHOICES_DIR,  `${NICKNAME}.json`);
const commitPath = path.join(VERSIONS_DIR, `${NICKNAME}.json`);
let GAV_JSON;
if (existsSync(draftPath)) {
  GAV_JSON = draftPath;
} else if (existsSync(commitPath)) {
  GAV_JSON = commitPath;
} else {
  stderr.write(`❌ No GAV file for '${NICKNAME}' in ${CHOICES_DIR}/ or ${VERSIONS_DIR}/\n`);
  stderr.write(`   Resolve the target version (resolve_target_connectors.mjs) and write tmp/connector-choices/${NICKNAME}-new.json first\n`);
  exit(1);
}

let gavObj;
try {
  gavObj = JSON.parse(readFileSync(GAV_JSON, 'utf8'));
} catch (e) {
  stderr.write(`❌ ${GAV_JSON} is not valid JSON: ${e.message}\n`);
  exit(1);
}
const jqInterp = (v) => v === undefined || v === null ? 'null' : String(v);
const GAV = `${jqInterp(gavObj?.groupId)}:${jqInterp(gavObj?.assetId)}:${jqInterp(gavObj?.version)}`;

mkdirp(METADATA_DIR);
mkdirp(ERRORS_DIR);

// ------------------------------------------------------------------
// Run the CLI
// ------------------------------------------------------------------
// Preserve caller's _JAVA_OPTIONS and append the LOOSE-enforcement flag so
// older-connector describes work under the CLI's bundled Java 17 runtime. The
// flag is needed when the connector, or a dependency it pulls in (http 1.5.0
// -> Sockets), declares only Java 8/11: under the default STRICT the Flow
// Design Service then exits 1 with no output. The plugin has no way to pass a
// JVM property other than the environment, so the JVM prints a
// `Picked up _JAVA_OPTIONS: ...` banner on every run; it is stripped from the
// CLI's error text below.
function buildChildEnv() {
  const childEnv = anypointEnv();
  const priorJavaOpts = (env._JAVA_OPTIONS ?? '').trim();
  childEnv._JAVA_OPTIONS = `${priorJavaOpts} -Dmule.jvm.version.extension.enforcement=LOOSE`.trim();
  return childEnv;
}
const CHILD_ENV = buildChildEnv();

// The CLI's stderr with the JVM options banners removed. When the JVM banner
// was the only thing in it (the Flow Design Service prints no cause for most
// failures) say so, instead of leaving the user to read the banner as the error.
function cliErrorText(stderrBuf, signal) {
  const cleaned = stripJvmOptionsBanners(stderrBuf.toString('utf8'), CHILD_ENV);
  if (!hasNoCliErrorText(cleaned)) return cleaned.endsWith('\n') ? cleaned : `${cleaned}\n`;
  // Killed (e.g. out of memory), not a describe failure: the checklist below would be the wrong advice.
  if (signal) return `   anypoint-cli-v4 was terminated by ${signal} before it reported anything.\n`;
  return '   no error text: the Flow Design Service exited without output, which is how it reports most failures.\n' +
    '   check: the GAV exists on Exchange; --name / --config-name are SDK names from Mode-A; a Mule >= 4.9 runtime is registered (`anypoint-cli-v4 dx mule runtime path`); you are logged in to Anypoint.\n';
}

// describe-connector resolves the connector's parent POMs, which are published
// only on the MuleSoft releases repository, and the plugin does not add that
// repository itself. Without it in ~/.m2/settings.xml the call exits non-zero
// with NO output (the plugin disables its own logging), so say so — but only
// when the settings really lack the repo, to avoid blaming it for other failures.
function releasesRepoHint() {
  let check;
  try {
    check = checkReleasesRepo();
  } catch {
    return '';
  }
  if (!check.needsAdd) return '';
  return `   likely cause: ${check.settingsPath} does not define the MuleSoft releases repository (${RELEASES_REPO_URL}), where the connector's parent POMs live; describe-connector fails silently without it.\n` +
    `   fix: run \`node scripts/ensure_mulesoft_releases_repo.mjs --apply\` (backs up settings.xml first) after the user confirms, or add this to ~/.m2/settings.xml:\n` +
    `     <profile><id>mulesoft-releases-repo</id><repositories><repository><id>mulesoft-releases</id><url>${RELEASES_REPO_URL}</url></repository></repositories></profile>\n` +
    `     plus <activeProfiles><activeProfile>mulesoft-releases-repo</activeProfile></activeProfiles>\n`;
}

const cmdArgs = ['dx', 'mule', 'describe-connector', '--connector', GAV, '--output', 'json'];
if (TYPE) cmdArgs.push('--type', TYPE, '--name', NAME);
if (CONFIG_NAME) cmdArgs.push('--config-name', CONFIG_NAME);

const cliStartedAt = Date.now();
const r = spawnSync('anypoint-cli-v4', cmdArgs, {
  env: CHILD_ENV,
  shell: false,
  encoding: 'buffer',
  maxBuffer: Infinity,
});

// Debug timing (no-op unless `step_timer.mjs init` was run for this app). Recorded
// right after the spawn so every failure exit below is covered.
recordDescribe('.', {
  nick: NICKNAME,
  mode: !TYPE ? 'A' : (TYPE === 'connection-provider' ? 'C' : 'B'),
  type: TYPE || undefined,
  name: NAME || undefined,
  configName: CONFIG_NAME || undefined,
  durationMs: Date.now() - cliStartedAt,
  cliStatus: r.status,
});

if (r.error) {
  stderr.write(`❌ failed to spawn anypoint-cli-v4: ${r.error.message}\n`);
  exit(1);
}

const stdoutBuf = r.stdout || Buffer.alloc(0);
const stderrBuf = r.stderr || Buffer.alloc(0);

if (r.status !== 0) {
  stderr.write(cliErrorText(stderrBuf, r.signal));
  if (TYPE === 'connection-provider') {
    stderr.write(`❌ describe-connector failed for ${GAV} (--type ${TYPE} --name ${NAME} --config-name ${CONFIG_NAME})\n`);
    stderr.write(`   hint: --name and --config-name must be the SDK-side names from ${METADATA_DIR}/${NICKNAME}.json — .configs[].name for --config-name, .configs[].connectionProviders[] entry for --name. Do NOT use flow XML names like 'Warehouse_DB_Config' or 'basic-connection'.\n`);
  } else if (TYPE) {
    stderr.write(`❌ describe-connector failed for ${GAV} (--type ${TYPE} --name ${NAME})\n`);
  } else {
    stderr.write(`❌ describe-connector failed for ${GAV}\n`);
  }
  stderr.write(dxPluginVersionHint());
  // Not after a signal kill: the CLI never ran to completion, so "fails silently" would be a guess.
  if (stdoutBuf.length === 0 && !r.signal) stderr.write(releasesRepoHint());
  exit(1);
}

// Empty-stdout guard: CLI's error formatter sometimes exits 0 with empty stdout
// (the JVM options banner may be all that is left of the error). Refuse to
// persist a 0-byte file.
if (stdoutBuf.length === 0) {
  const leftover = stripJvmOptionsBanners(stderrBuf.toString('utf8'), CHILD_ENV);
  if (!hasNoCliErrorText(leftover)) stderr.write(leftover.endsWith('\n') ? leftover : `${leftover}\n`);
  stderr.write(`❌ describe-connector returned empty JSON for ${GAV} (args: ${cmdArgs.join(' ')})\n`);
  stderr.write(`   hint: check --name / --config-name spelling against ${METADATA_DIR}/${NICKNAME}.json (SDK names, not flow XML names)\n`);
  stderr.write(dxPluginVersionHint());
  exit(1);
}

const rawMetadata = stdoutBuf.toString('utf8');

let parsed;
try {
  parsed = JSON.parse(rawMetadata);
} catch (e) {
  stderr.write(`jq: parse error: ${e.message}\n`);
  exit(5);
}

// Mode-A structural guard: .namespace must be an object with a non-empty .prefix.
// enumerate_usage reads it via jq/native indexing and errors out on a bare-string
// or null shape. Fail before writing so P5 can't inherit a corrupt file.
if (!TYPE) {
  const ns = parsed.namespace;
  const nsPrefix = (ns && typeof ns === 'object' && typeof ns.prefix === 'string') ? ns.prefix : '';
  if (!nsPrefix) {
    stderr.write(`❌ describe-connector output for ${GAV} has malformed .namespace (must be an object with a non-empty .prefix)\n`);
    stderr.write(`   actual: ${JSON.stringify(ns ?? null)}\n`);
    stderr.write('   expected: {"prefix": "<xsd-prefix>", "namespace": "...", "schemaLocation": "..."}\n');
    stderr.write(`   Refusing to persist ${METADATA_JSON} — P5 would blow up on indexing.\n`);
    exit(1);
  }
}

// Persist metadata + error-type cache.
writeFileSync(METADATA_JSON, stdoutBuf);
const errorTypes = Array.isArray(parsed.errorTypes) ? parsed.errorTypes : [];
writeFileSync(ERRORS_JSON, JSON.stringify({ errorTypes }, null, 2) + '\n');

// ------------------------------------------------------------------
// Digest to stdout
// ------------------------------------------------------------------

if (TYPE === 'connection-provider') {
  stdout.write(`✅ ${NICKNAME} [${TYPE}/${CONFIG_NAME}/${NAME}] → ${METADATA_JSON}\n`);
  stdout.write(`   GAV:        ${GAV}\n`);
  stdout.write(`   errors →    ${ERRORS_JSON}\n`);
  stdout.write('\n');
  stdout.write(`--- describe digest (--type ${TYPE} --config-name ${CONFIG_NAME} --name ${NAME}) ---\n`);
  const providers = Array.isArray(parsed.connectionProviders) ? parsed.connectionProviders : [];
  const selected = providers.find((p) => p && p.name === NAME) ?? null;
  const digest = {
    config: {
      name: parsed.name ?? '',
      prefix: parsed.prefix ?? '',
      elementName: parsed.elementName ?? '',
      attributes: Array.isArray(parsed.attributes) ? parsed.attributes : [],
      childElements: Array.isArray(parsed.childElements) ? parsed.childElements : [],
    },
    selected_provider: selected,
  };
  stdout.write(JSON.stringify(digest, null, 2) + '\n');
  exit(0);
}

if (TYPE) {
  stdout.write(`✅ ${NICKNAME} [${TYPE}/${NAME}] → ${METADATA_JSON}\n`);
  stdout.write(`   GAV:        ${GAV}\n`);
  stdout.write(`   errors →    ${ERRORS_JSON}\n`);
  stdout.write('\n');
  stdout.write(`--- describe digest (--type ${TYPE} --name ${NAME}) ---\n`);
  const digest = {
    name: parsed.name ?? null,
    prefix: parsed.prefix ?? null,
    elementName: parsed.elementName ?? null,
    attributes: Array.isArray(parsed.attributes) ? parsed.attributes : [],
    childElements: Array.isArray(parsed.childElements) ? parsed.childElements : [],
    errorTypes,
  };
  stdout.write(JSON.stringify(digest, null, 2) + '\n');
  exit(0);
}

// Mode-A digest.
stdout.write(`✅ ${NICKNAME} → ${METADATA_JSON}\n`);
stdout.write(`   GAV:        ${GAV}\n`);
stdout.write('\n');
stdout.write('--- describe digest ---\n');

const namespace_prefix = parsed.namespace?.prefix ?? null;
const sources = parsed.sources === undefined ? null : parsed.sources;
const configsArr = Array.isArray(parsed.configs) ? parsed.configs : [];
const configs = configsArr.map((c) => ({
  name: c?.name ?? null,
  providers: Array.isArray(c?.connectionProviders) ? c.connectionProviders : [],
}));
const opsArr = Array.isArray(parsed.operations) ? parsed.operations : [];
const operations_count = opsArr.length;
let operations_sample;
if (parsed.operations === undefined || parsed.operations === null) {
  operations_sample = null;
} else if (opsArr.length > 20) {
  operations_sample = [...opsArr.slice(0, 20), `... (see tmp/connector-metadata/${NICKNAME}.json for full list)`];
} else {
  operations_sample = opsArr;
}

const digest = {
  namespace_prefix,
  sources,
  configs,
  operations_count,
  operations_sample,
  error_types: errorTypes,
};
stdout.write(JSON.stringify(digest, null, 2) + '\n');

exit(0);
