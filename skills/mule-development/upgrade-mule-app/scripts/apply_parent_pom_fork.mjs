#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of upgrade-mule-app skill.
//
// Write the connector versions that a LOCAL ancestor POM owns (found through
// <parent><relativePath> or the default ../pom.xml). An ancestor is SHARED: other
// apps may use it through a relative path, so the operator picks, at the Step 12
// approval gate, how it is handled. The choice is the "mode" and lives in
// tmp/upgrade-targets.json as `.parentPom.mode` (`--mode=` overrides it):
//
//   direct  (the Step 12 recommendation; the operator still picks) — the shared
//           ancestors are edited IN PLACE (snapshotted first). Other apps that use
//           them through a relative path pick up the new connector versions on
//           their next build.
//   fork    (a local copy) — the shared ancestors are NEVER written. Every
//           POM from the app's immediate parent UP TO AND INCLUDING the topmost
//           ancestor that owns a connector version is copied into
//           <app>/parent-fork/<artifactId>/pom.xml, the copies carry the new
//           versions, and the app's <parent> is repointed at the first copy.
//
// Phases:
//   --phase=edit     (Step 14, default): write the chosen mode. Fork mode copies +
//                    repoints + edits the copies; direct mode edits the ancestors.
//                    Then verifies from the app's point of view.
//   --phase=verify   (Step 18, after a green build): WRITES NOTHING. Fork mode proves
//                    the original ancestors are byte-identical to the hashes recorded
//                    at copy time and the app's chain resolves through the copies;
//                    direct mode proves the connectors resolve and no ancestor's own
//                    <version> moved.
//   --phase=rollback (Step 16/17 give-up): fork mode deletes <app>/parent-fork/ and
//                    puts the app's <parent> block back from its backup — but only
//                    after checking that backup exists: if parent-fork/ exists and the
//                    app-POM backup is missing it exits 1 and deletes NOTHING. Direct
//                    mode restores every ancestor from tmp/pom-backups/ — but refuses (exit 1,
//                    nothing written) a POM that changed since the edit phase wrote it, or
//                    whose snapshot has no valid manifest entry. With no mode
//                    (no --mode, no .parentPom.mode) and nothing to undo (no
//                    parent-fork/, no ancestor snapshots) it is a no-op, exit 0 — so
//                    the give-up can run it for any app; with something present and no
//                    mode it still exits 1.
//   --dry-run        (edit phase only) plans without writing; the mode is optional
//                    there, so Step 12 can render the plan before the operator picks.
//
// The read side (extract_connectors.mjs, Step 5) already walks the full local
// ancestor chain and records, per connector, `resolvedFrom` (child/parent/
// ancestor) and `versionManagedIn` (the POM path whose <dependencyManagement>
// carries the version). This script is the WRITE-side counterpart: for every LOCAL
// ancestor that owns a CONNECTOR version it bumps every connector version that
// ancestor owns, following ${property} refs. FORK mode also follows a property
// defined in an ancestor ABOVE the POM that manages the dependency (that POM is an
// owner too, so it is copied and edited). DIRECT mode never edits a property defined
// above the owning POM on its own: editing it changes EVERY app that inherits from
// that higher POM. The edit phase detects every such connector before any write and
// exits 2 ("needs a decision") with `needsHigherEdit[]` — the caller asks the
// operator. Consent is `--allow-higher-edit` or `.parentPom.allowHigherEdit: true` in
// tmp/upgrade-targets.json (the flag wins); with it the higher POM is snapshotted to
// tmp/pom-backups/ and the property is edited there (its <version> and the app's
// <parent> still never change). --dry-run (neutral or --mode=direct) reports
// `needsHigherEdit[]` with exit 0. Fork mode is unaffected (it copies the higher POM).
//
// SCOPE: connectors ONLY. app.runtime / mule.maven.plugin.version / Java props are
// app-scoped decisions, NOT shared-BOM versions — they are always written to the
// CHILD by apply_runtime_bump.mjs (insert-if-absent when a property lives only in an
// ancestor; Maven nearest-wins makes the child override effective without touching
// the shared ancestor). This script never copies or edits an ancestor for them.
//
// Connector scope in an owning POM: ALL functional connectors declared in that POM
// are bumped to their resolved target (not just the subset this app resolves) — but
// only those with a target in target-connectors.json; a connector with no resolved
// target is reported and left unchanged. Test-scoped mule-plugins (MUnit tooling)
// are NOT connectors — they are excluded from this scan and upgraded child-only via
// the MUnit path.
//
// FORK MODE DETAILS
//   - Chain: immediate parent .. topmost owner, inclusive. POMs above the topmost
//     owner are NOT copied: the topmost copy's <parent> keeps its original version and
//     its <relativePath> is recomputed for the new location. (Repointing a shared POM
//     would affect every other app.)
//   - Copy edits: <modules> dropped (a copy is not an aggregator); own <version> set to
//     <original>-fork (a plain append; `1.0.0-SNAPSHOT` -> `1.0.0-SNAPSHOT-fork`); a POM
//     that inherits its version declares an explicit <inherited>-fork; each copy's
//     <parent> points at the next copy (version + relativePath); the app's <parent>
//     points at the first copy. Other <parent> fields are untouched.
//   - Only pom.xml is copied. Sibling files of the original parent (anything
//     referenced through ${project.basedir}, ${basedir} or relative paths) are NOT
//     copied — the result carries a warning, naming the POMs where such references were
//     seen.
//   - Originals: a sha256 of every original chain POM is recorded in the result at
//     copy time (`originals[]`); --phase=verify proves they never changed. The app's
//     own pom.xml is snapshotted to tmp/pom-backups/ (create-if-absent, same keying as
//     the ancestor snapshots) before its <parent> is repointed.
//   - Re-run: originals are never written, so a re-run regenerates parent-fork/ from
//     them. When the app's <parent> already points into parent-fork/ (a previous run)
//     the true originals are recovered from the app-POM backup's <parent> block; with
//     no backup the run exits 1 (it cannot tell what the originals are). Version
//     qualifiers are always appended to the ORIGINAL's version, so `-fork-fork` cannot
//     occur.
//   - Property-driven versions (a ${...} own <version>, inherited version or
//     <parent><version> that would have to be rewritten) are not supported for
//     forking: exit 1 with nothing written — they need a manual decision.
//
// PREFLIGHT: everything that can be checked statically is checked BEFORE the first
// write, and a failure exits 1 with every POM untouched.
//
// Verify never trusts an edit log: an ancestor-owned connector counts as done only
// when it re-resolves to its target from the app. That includes a connector the app
// declares version-less whose owner the Step-5 provenance could not name — so an edit
// that found nothing to change fails verify with the reason, instead of reporting
// success.
//
// Preconditions handled upstream: a remote-only owning ancestor is a hard stop at
// Step 1 (parent-missing gate) / Step 5 (parentDeclaredButMissing). This script
// operates only on POMs present on the local filesystem.
//
// Inputs (all under <projectDir>/tmp, all produced by earlier steps — offline):
//   connectors.json         Step 5  — provenance (resolvedFrom, versionManagedIn)
//   target-connectors.json  Step 6  — NEW target version per nick
//   upgrade-targets.json    Step 12 — `.parentPom.mode` (fork | direct)
//
// Usage:
//   node scripts/apply_parent_pom_fork.mjs [<app-project-dir>] [--phase=edit|verify|rollback] [--mode=fork|direct] [--allow-higher-edit] [--dry-run]
//   Default app-project-dir = cwd; default phase = edit. The mode comes from
//   `--mode=` or, when absent, `.parentPom.mode` in tmp/upgrade-targets.json; it is
//   required whenever an ancestor owns a connector (except for an edit-phase dry-run).
//
// Output JSON (file): tmp/parent-pom-<phase>[-dryrun].json — { childPomPath, phase,
//   mode, dryRun, allowHigherEdit, owners[], copies[], originals[], edits[],
//   needsHigherEdit[], backedUp[], preflight{}, verify{}, warnings[] }; preflight/verify are { checks[], ok }, a
//   failing check carries a human-readable `message` (also printed to stderr).
//   needsHigherEdit[] (direct mode / neutral dry-run) = { connector, property,
//   ownerPom, definedInPom } — paths relative to the app; empty in fork mode.
//   owners[] = { pomPath, depth, artifactId, connectors[] } (the POMs that declare a
//   connector with a target). copies[] (fork mode) = { source, dest, destRel,
//   artifactId, depth, ownVersion:{from,to,inherited}, parentVersion:{from,to},
//   parentRelativePath, aboveOriginal }. backedUp[] lists the POMs snapshotted pristine this
//   run (see snapshotPom). Stdout gets a short summary only.
//   Exit 0 on success / no-op / dry-run; exit 1 when preflight or verify fails, the
//   mode is missing/invalid, or inputs are missing/bad (a no-op — no ancestor owns a
//   connector — exits 0); exit 2 when direct mode would have to edit a POM above the
//   owner and has no consent (nothing written; the caller decides — same meaning as
//   verify_dependency_tree.mjs).

import { argv, exit, env, stdout, stderr } from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { readJson, readJsonOrNull, isFile, isDir, mkdirp, writeJson } from '../lib/fsx.mjs';
import {
  bumpDependencyVersionSites,
  setProperty,
  bumpOwnVersion,
  insertOwnVersion,
  repointParentVersion,
  setParentRelativePath,
  removeModules,
  restoreParentBlock,
} from '../lib/pom-edit.mjs';
import {
  parseXml,
  child,
  children,
  textOf,
  projectOf,
  extractProperties,
  resolveValue,
  findParentPomPath,
  findManagedVersion,
  readPomProject,
} from './_pom_utils.mjs';

const MULE_PLUGIN_CLASSIFIER = 'mule-plugin';
const FORK_DIR_NAME = 'parent-fork';
const FORK_SUFFIX = '-fork';
const PROP_REF_ANYWHERE = /\$\{[^}]*\}/;
const MODES = ['fork', 'direct'];

// ---- args -----------------------------------------------------------------
let projectDir = '.';
let phase = 'edit';
let modeArg = null;
let dryRun = false;
let allowHigherArg = false;
for (const a of argv.slice(2)) {
  if (a === '--dry-run') dryRun = true;
  else if (a === '--allow-higher-edit') allowHigherArg = true;
  else if (a.startsWith('--phase=')) phase = a.slice('--phase='.length);
  else if (a.startsWith('--mode=')) modeArg = a.slice('--mode='.length);
  else if (!a.startsWith('--')) projectDir = a;
}
if (!['edit', 'verify', 'rollback'].includes(phase)) {
  stderr.write(`❌ --phase must be one of edit|verify|rollback (got ${phase})\n`);
  exit(1);
}
if (modeArg !== null && !MODES.includes(modeArg)) {
  stderr.write(`❌ --mode must be one of ${MODES.join('|')} (got ${modeArg})\n`);
  exit(1);
}
if (dryRun && phase !== 'edit') {
  stderr.write(`❌ --dry-run only applies to --phase=edit (got --phase=${phase})\n`);
  exit(1);
}
projectDir = path.resolve(projectDir);

// ---- helpers --------------------------------------------------------------

const toPosix = (p) => p.split(path.sep).join('/');
const sha256 = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const isInside = (dir, p) => { const r = path.relative(dir, p); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r); };

/** Every FUNCTIONAL mule-plugin dependency declared directly in one project's
 *  <dependencies> OR <dependencyManagement>, with its groupId/artifactId and raw
 *  <version> text. Used to apply the "bump ALL connectors in this POM" policy.
 *  Test-scoped mule-plugins (MUnit tooling: munit-runner/munit-tools) are
 *  EXCLUDED — they are not functional connectors and are upgraded child-only via
 *  the MUnit path (editMunitVersion, tied to munit.version), never edited here.
 *  This matches extract_connectors.mjs, which routes test-scoped mule-plugins to
 *  excluded[] so they never enter connectors[]. Without this guard an
 *  ancestor-declared munit-runner/munit-tools would surface here with no target
 *  and trigger a false "app-unused connector" warning. */
function declaredPluginDeps(project) {
  const out = [];
  const scan = (depsParent) => {
    if (!depsParent) return;
    for (const dep of children(depsParent, 'dependency')) {
      if (textOf(child(dep, 'classifier')) !== MULE_PLUGIN_CLASSIFIER) continue;
      if ((textOf(child(dep, 'scope')) || 'compile') === 'test') continue;
      out.push({
        groupId: textOf(child(dep, 'groupId')),
        artifactId: textOf(child(dep, 'artifactId')),
        version: textOf(child(dep, 'version')),
      });
    }
  };
  scan(child(project, 'dependencies'));
  const dm = child(project, 'dependencyManagement');
  if (dm) scan(child(dm, 'dependencies'));
  return out;
}

// Snapshot directory + per-POM key. A snapshot is named sha256(absolute-pomPath) hex +
// '.pom' — fixed length, so any POM path fits a filename (an encoding of the path itself
// overruns the 255-byte limit on deep trees). manifest.json next to the snapshots maps each
// snapshot name back to the POM path it covers (rollback relies on that) and, in direct
// mode, to the sha256 the POM had right after the edit phase wrote it (`editedSha256`) —
// rollback restores a snapshot only over a POM that still has that hash. tmp/ is just
// files in the project, so a missing / corrupt entry is never trusted: rollback refuses it.
const backupDir = path.join(projectDir, 'tmp', 'pom-backups');
const manifestFile = path.join(backupDir, 'manifest.json');
const backupName = (pomPath) => createHash('sha256').update(pomPath).digest('hex') + '.pom';
function backupFileFor(pomPath) {
  return path.join(backupDir, backupName(pomPath));
}

/** { <snapshot name>: { pomPath, editedSha256 } }; {} when the manifest is missing or corrupt. */
function readManifest() {
  const m = readJsonOrNull(manifestFile);
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

function writeManifest(manifest) {
  mkdirp(backupDir);
  writeJson(manifestFile, manifest);
}

/** The manifest entry for snapshot `name`, or null unless it is well-formed and really
 *  belongs to that name (name === backupName(pomPath)). */
function manifestEntry(manifest, name) {
  const e = manifest[name];
  return e && typeof e.pomPath === 'string' && backupName(e.pomPath) === name ? e : null;
}

/** Snapshot a POM to tmp/pom-backups/ BEFORE its first write, CREATE-IF-ABSENT: an
 *  existing snapshot is never overwritten, so the pristine baseline survives a
 *  re-run. The script owns this — it backs up exactly the POMs it is about to
 *  mutate (direct mode: the owning ancestors; fork mode: the app's own pom.xml, for
 *  its <parent> block), so the snapshot set can never drift from the written set. A
 *  Step-16 build give-up restores from it (--phase=rollback). Returns true when a new
 *  snapshot was taken.
 *  Direct mode only: tmp/ survives an abandoned run, so a leftover snapshot may predate
 *  a change to the shared POM (git pull, a teammate's commit). It is kept only while the
 *  live POM still equals it or equals what the edit phase last wrote; otherwise it is
 *  stale and is replaced by a fresh snapshot (with a warning), so verify and rollback
 *  work from the current baseline. */
function snapshotPom(pomPath, { direct = false } = {}) {
  const name = backupName(pomPath);
  const dest = path.join(backupDir, name);
  const manifest = readManifest();
  const entry = manifestEntry(manifest, name);
  if (isFile(dest)) {
    if (!direct) return false; // already snapshotted — keep the pristine copy
    const live = sha256(pomPath);
    if (live === sha256(dest) || (entry && live === entry.editedSha256)) {
      if (!entry) { manifest[name] = { pomPath, editedSha256: null }; writeManifest(manifest); }
      return false;
    }
    result.warnings.push(`${pomPath} changed since its snapshot in ${path.relative(projectDir, backupDir)}/ was taken (and is not what a previous edit run wrote) — the old snapshot was stale, so a fresh one of the current file replaces it.`);
  }
  mkdirp(backupDir);
  fs.copyFileSync(pomPath, dest);
  manifest[name] = { pomPath, editedSha256: null };
  writeManifest(manifest);
  return true;
}

/** Direct mode: record the sha256 each POM has now, right after the edit phase wrote it.
 *  Rollback restores a snapshot only over a POM that still has this hash. */
function recordEditedHashes(pomPaths) {
  const manifest = readManifest();
  for (const pomPath of pomPaths) manifest[backupName(pomPath)] = { pomPath, editedSha256: sha256(pomPath) };
  writeManifest(manifest);
}

/** The local ancestor chain (nearest first) of `startProject`/`startPath`, read from
 *  disk: [{ pomPath, project, depth }], depth 1 = direct parent. Stops at the first
 *  missing / unreadable / repeated POM (warning pushed for an unreadable one). */
function walkChain(startProject, startPath, warn = null) {
  const out = [];
  const seen = new Set([startPath]);
  let curProject = startProject;
  let curPath = startPath;
  while (true) {
    const nextPath = findParentPomPath(curProject, curPath);
    if (!nextPath || seen.has(nextPath)) break;
    seen.add(nextPath);
    let nextProject;
    try {
      nextProject = readPomProject(nextPath);
    } catch (e) {
      if (warn) warn(`Failed to read ancestor POM ${nextPath}: ${e.message}`);
      break;
    }
    out.push({ pomPath: nextPath, project: nextProject, depth: out.length + 1 });
    curProject = nextProject;
    curPath = nextPath;
  }
  return out;
}

// ---- load inputs ----------------------------------------------------------
const childPomPath = path.join(projectDir, 'pom.xml');
if (!isFile(childPomPath)) {
  stderr.write(`❌ no pom.xml at ${childPomPath}\n`);
  exit(1);
}

const connectorsFile = env.CONNECTORS_FILE || path.join(projectDir, 'tmp', 'connectors.json');
const targetConnectorsFile = env.TARGET_CONNECTORS_FILE || path.join(projectDir, 'tmp', 'target-connectors.json');
const upgradeTargetsFile = env.UPGRADE_TARGETS_FILE || path.join(projectDir, 'tmp', 'upgrade-targets.json');
const forkDir = path.join(projectDir, FORK_DIR_NAME);

// Per-phase result file; dry-run gets its own name so it never clobbers a real run.
const resultFile = path.join(projectDir, 'tmp', `parent-pom-${phase}${dryRun ? '-dryrun' : ''}.json`);
const editResultFile = path.join(projectDir, 'tmp', 'parent-pom-edit.json');

// The mode: --mode wins, else what Step 12 persisted. null when neither is set.
let mode = modeArg;
if (mode === null) {
  const persisted = readJsonOrNull(upgradeTargetsFile)?.parentPom?.mode;
  if (MODES.includes(persisted)) mode = persisted;
  else if (persisted !== undefined && persisted !== null) {
    stderr.write(`❌ ${upgradeTargetsFile} .parentPom.mode must be one of ${MODES.join('|')} (got ${JSON.stringify(persisted)})\n`);
    exit(1);
  }
}

// Consent to edit a POM ABOVE the one that owns a dependency (direct mode only): the
// flag wins, else what Step 12 persisted as `.parentPom.allowHigherEdit`.
let allowHigherEdit = allowHigherArg;
if (!allowHigherEdit) {
  const persisted = readJsonOrNull(upgradeTargetsFile)?.parentPom?.allowHigherEdit;
  if (persisted === true) allowHigherEdit = true;
  else if (persisted !== undefined && persisted !== null && persisted !== false) {
    stderr.write(`❌ ${upgradeTargetsFile} .parentPom.allowHigherEdit must be true or false (got ${JSON.stringify(persisted)})\n`);
    exit(1);
  }
}

const result = {
  childPomPath,
  phase,
  mode,
  dryRun,
  allowHigherEdit,
  owners: [],
  copies: [],
  originals: [],
  edits: [],
  needsHigherEdit: [], // direct mode: connectors whose ${property} lives ABOVE the owning POM (needs consent)
  backedUp: [], // POMs snapshotted pristine this run (create-if-absent)
  preflight: { checks: [], ok: true }, // preconditions, evaluated before any write
  verify: { checks: [], ok: true },
  warnings: [],
};

// Write the full result JSON to tmp/; a failure is reported on stdout, never thrown.
function saveResult() {
  try {
    mkdirp(path.dirname(resultFile));
    writeJson(resultFile, result);
    stdout.write(`Saved to ${resultFile}\n`);
  } catch (e) {
    stdout.write(`⚠️  Failed to write ${resultFile}: ${e.message}\n`);
  }
}

// Write the full result to tmp/ and print a short summary to stdout (never the blob).
function emit() {
  const dry = dryRun ? ' (dry-run)' : '';
  const label = `${phase} phase${result.mode ? ` [${result.mode}]` : ''}${dry}`;
  if (!result.preflight.ok) {
    stdout.write(`❌ ${label}: preflight FAILED — no POM was modified.\n`);
  } else if (result.owners.length) {
    const mark = result.verify.ok ? '✅' : '❌';
    stdout.write(`${mark} ${label}: ${result.owners.length} owning ancestor POM(s)\n`);
    for (const a of result.owners) {
      stdout.write(`   • ${a.artifactId}${a.connectors.length ? ` — ${a.connectors.join(', ')}` : ''}\n`);
    }
    for (const c of result.copies) {
      stdout.write(`   ↳ ${c.destRel}  (${c.artifactId} ${c.ownVersion.from} → ${c.ownVersion.to})\n`);
    }
  } else {
    stdout.write(`ℹ️  ${label}: no owning ancestor — nothing to do.\n`);
  }
  for (const n of result.needsHigherEdit) {
    stdout.write(`   ↑ ${n.connector}: \${${n.property}} is defined in ${n.definedInPom}, above ${n.ownerPom}${result.allowHigherEdit ? ' (edit allowed)' : ' (needs consent)'}\n`);
  }
  if (result.backedUp.length) {
    stdout.write(`   backed up ${result.backedUp.length} POM(s) pristine → ${path.relative(projectDir, backupDir) || backupDir}/\n`);
  }
  if (result.verify.checks.length) {
    stdout.write(`   verify: ${result.verify.ok ? 'OK' : 'FAILED'} (${result.verify.checks.length} check(s))\n`);
  }
  for (const w of result.warnings) stdout.write(`   ⚠️  ${w}\n`);
  for (const c of [...result.preflight.checks, ...result.verify.checks]) {
    if (!c.ok && c.message) stderr.write(`❌ ${c.message}\n`);
  }
  saveResult();
}

function failPreflight(kind, message, extra = {}) {
  result.preflight.ok = false;
  result.preflight.checks.push({ kind, ...extra, ok: false, message });
}

function failVerify(kind, message, extra = {}) {
  result.verify.ok = false;
  result.verify.checks.push({ kind, ...extra, ok: false, message });
}

// ---- rollback phase (no plan needed) ---------------------------------------
if (phase === 'rollback') {
  // Ancestor snapshots (direct mode's restore set): every snapshot except the app's own.
  // No filename filter: <relativePath> may name any *.xml file (e.g. shared-parent.xml), and
  // the edit phase snapshots whatever it edits. Which POM a snapshot covers comes only from
  // the manifest (resolved below), never from its name.
  const appBackupName = backupName(childPomPath);
  const ancestorSnapshots = isDir(backupDir)
    ? fs.readdirSync(backupDir).filter((n) => n.endsWith('.pom') && n !== appBackupName).sort()
    : [];
  if (mode === null) {
    // No mode recorded: either this app never had a parent-POM step (nothing to undo —
    // Step 16/17's give-up runs rollback for every app) or something exists and the
    // operator must say which mode wrote it.
    if (!fs.existsSync(forkDir) && ancestorSnapshots.length === 0) {
      result.warnings.push('Nothing to roll back: no parent-POM mode recorded, no parent-fork/ directory and no ancestor snapshots.');
      stdout.write('ℹ️  rollback: nothing to roll back — no parent-POM change was made.\n');
      saveResult();
      exit(0);
    }
    stderr.write(`❌ rollback needs the parent-POM mode: pass --mode=fork|direct or set .parentPom.mode in ${upgradeTargetsFile}\n`);
    exit(1);
  }
  const log = [];
  if (mode === 'fork') {
    const appBackup = backupFileFor(childPomPath);
    if (fs.existsSync(forkDir) && !isFile(appBackup)) {
      // Deleting the copies without being able to put the app's <parent> back would leave
      // it pointing at a POM that no longer exists — so delete NOTHING.
      failVerify('rollback', `${FORK_DIR_NAME}/ exists but there is no backup of the app's pom.xml in ${path.relative(projectDir, backupDir)}/ to restore its <parent> from — nothing was deleted. Repoint the app's <parent> at the original parent POM by hand, then remove ${FORK_DIR_NAME}/.`);
      stderr.write(`❌ ${result.verify.checks[0].message}\n`);
      saveResult();
      exit(1);
    }
    if (fs.existsSync(forkDir)) {
      fs.rmSync(forkDir, { recursive: true, force: true });
      log.push({ file: forkDir, status: 'ok', removed: `${FORK_DIR_NAME}/` });
    }
    if (isFile(appBackup)) restoreParentBlock(childPomPath, appBackup, log);
    // After rollback the app's <parent> must no longer resolve into parent-fork/. The
    // fork dir is already gone, so a still-pointing <parent> simply fails to resolve
    // locally — detect it from the declared relativePath instead.
    const rel = textOf(child(child(readPomProject(childPomPath), 'parent'), 'relativePath'));
    const stillForked = rel && isInside(forkDir, path.resolve(projectDir, rel));
    if (stillForked) {
      failVerify('rollback', `the app's <parent> still points into ${FORK_DIR_NAME}/ and there is no backup in ${path.relative(projectDir, backupDir)}/ to restore it from — repoint <parent> by hand.`);
    } else if (log.length === 0) {
      result.warnings.push('Nothing to roll back: no parent-fork/ directory and no app-POM backup.');
    }
  } else {
    // The manifest names the path to overwrite, and tmp/ is just files in the project — so only
    // restore into a POM that is still part of THIS app's parent chain (direct mode never
    // repoints the app's <parent>, so the chain is the one the edit phase walked), is an *.xml
    // file, and still has the hash the edit phase left it with (otherwise it changed since — a
    // pull, a teammate's commit — and the snapshot would overwrite newer content). Anything else
    // is refused, not silently skipped: the rollback did not fully happen. A snapshot with no
    // valid manifest entry is refused too.
    let liveChain = new Set();
    try { liveChain = new Set(walkChain(readPomProject(childPomPath), childPomPath).map((a) => a.pomPath)); } catch { /* unreadable app POM: nothing is in the chain, so nothing is restored */ }
    const manifest = readManifest();
    for (const f of ancestorSnapshots) {
      const snapshot = path.join(backupDir, f);
      const entry = manifestEntry(manifest, f);
      if (!entry) {
        failVerify('rollback', `refused to restore snapshot ${f}: it has no valid entry in ${path.relative(projectDir, manifestFile)} naming the POM it covers — nothing was written.`);
        continue;
      }
      const pomPath = entry.pomPath;
      if (!liveChain.has(pomPath) || !pomPath.endsWith('.xml')) {
        failVerify('rollback', `refused to restore ${pomPath}: it is not an *.xml POM in this app's parent chain (snapshot ${f}) — nothing was written there.`);
        continue;
      }
      let live = null;
      try { live = sha256(pomPath); } catch { /* reported below */ }
      let snap = null;
      try { snap = sha256(snapshot); } catch { /* reported below */ }
      if (snap === null) {
        failVerify('rollback', `refused to restore ${pomPath}: its snapshot ${snapshot} is not readable — nothing was written there.`);
        continue;
      }
      // Equal to the snapshot (the edit never wrote it, or it was reverted): restoring is a no-op.
      if (live === null || (live !== snap && live !== entry.editedSha256)) {
        failVerify('rollback', `refused to restore ${pomPath}: it changed since the skill edited it, so restoring the snapshot would overwrite newer content — nothing was written there. Review the file and, if the snapshot is still what you want, restore it by hand from ${snapshot}.`);
        continue;
      }
      try {
        fs.copyFileSync(snapshot, pomPath);
        log.push({ file: pomPath, status: 'ok', restored: 'pristine snapshot' });
        result.backedUp.push(pomPath);
      } catch (e) {
        failVerify('rollback', `could not restore ${pomPath}: ${e.message}`);
      }
    }
    if (log.length === 0) result.warnings.push(`Nothing to roll back: no ancestor snapshots in ${path.relative(projectDir, backupDir)}/.`);
  }
  result.edits.push(...log);
  result.verify.checks.push({ kind: 'rollback', ok: result.verify.ok, restored: log.filter((e) => e.status === 'ok').length });
  stdout.write(`${result.verify.ok ? '✅' : '❌'} rollback [${mode}]: ${log.filter((e) => e.status === 'ok').length} change(s)\n`);
  for (const w of result.warnings) stdout.write(`   ⚠️  ${w}\n`);
  for (const c of result.verify.checks) if (!c.ok && c.message) stderr.write(`❌ ${c.message}\n`);
  saveResult();
  exit(result.verify.ok ? 0 : 1);
}

if (!isFile(connectorsFile)) {
  stderr.write(`❌ missing ${connectorsFile} — run Step 5 (extract_connectors.mjs) first\n`);
  exit(1);
}
const connectors = readJson(connectorsFile).connectors || [];

// target version per nick (Step 6). A missing file means there is nothing for this
// script to do.
const targetByNick = new Map();
if (isFile(targetConnectorsFile)) {
  for (const c of (readJson(targetConnectorsFile).connectors || [])) {
    if (c.targetVersion) targetByNick.set(c.nick, c.targetVersion);
  }
} else {
  result.warnings.push(`${targetConnectorsFile} not found — connector target versions unavailable; nothing to do.`);
}

// ---- build the local ancestor chain (nearest first) -----------------------
const childProject = readPomProject(childPomPath);
const appBackupFile = backupFileFor(childPomPath);
let chain = walkChain(childProject, childPomPath, (w) => result.warnings.push(w));

// Re-run detection: the app's <parent> already points at a copy under parent-fork/.
// In fork mode the plan must be computed from the TRUE originals, found through the
// <parent> block of the app-POM backup taken before the first repoint.
const pointsIntoFork = chain.length > 0 && isInside(forkDir, chain[0].pomPath);
let rerunNoBackup = false;
if (pointsIntoFork && phase === 'edit') {
  if (isFile(appBackupFile)) {
    chain = walkChain(projectOf(parseXml(fs.readFileSync(appBackupFile, 'utf8'))), childPomPath, (w) => result.warnings.push(w));
  } else {
    rerunNoBackup = true;
  }
}

// ---- determine what each ancestor owns ------------------------------------
// For every ancestor (deepest first), collect the CONNECTOR versions it owns: every
// mule-plugin declared in THIS ancestor, mapped to a target version (by matching
// app-connector nick; otherwise the connector is app-unused and flagged if no
// target). A connector owned by the CHILD is NOT handled here — Step 14's child
// writers own it.

// nick lookup by groupId:artifactId for connectors the app resolves.
const nickByGa = new Map();
const currentByNick = new Map(); // resolved version the app has today (Step 5)
for (const c of connectors) {
  nickByGa.set(`${c.groupId}:${c.artifactId}`, c.nick);
  currentByNick.set(c.nick, c.version);
}

const ancestorsDeepestFirst = [...chain].sort((a, b) => b.depth - a.depth);

// Pass 1 (read-only): which ancestors own a connector, and which connectors each owns.
const plan = []; // { anc, owns } deepest-first — only ancestors that own something
for (const anc of ancestorsDeepestFirst) {
  const owns = { connectors: [] };
  for (const ga of declaredPluginDeps(anc.project)) {
    const key = `${ga.groupId}:${ga.artifactId}`;
    const nick = nickByGa.get(key);
    const target = nick ? targetByNick.get(nick) : null;
    if (target && currentByNick.get(nick) === target) continue; // already at target: nothing to write, nothing to fork
    if (target) {
      owns.connectors.push({ ...ga, nick: nick || null, targetVersion: target });
    } else {
      // Declared in the ancestor but the app doesn't resolve it (or no target
      // computed). Flag for operator attention — never a hard stop here.
      result.warnings.push(
        `${key} is declared in ${anc.pomPath} but has no resolved target version ` +
        `(app-unused connector, or Step 6 produced no candidate). Left unchanged — operator attention.`
      );
    }
  }
  if (owns.connectors.length === 0) continue; // owns no connector we need to bump
  plan.push({ anc, owns });
}

if (plan.length === 0) {
  result.warnings.push('No ancestor owns any connector version — nothing to do. (All connectors are child-owned; the child writers in Step 14 handle those, and runtime/plugin properties are always child-written.)');
  emit();
  exit(0);
}

const idxOf = (anc) => anc.depth - 1; // index into `chain`

// The nearest POM, at or above chain index `from`, whose <properties> declares `name`.
function nearestDefiner(name, from) {
  for (let j = from; j < chain.length; j++) {
    if (name in extractProperties(chain[j].project)) return j;
  }
  return null;
}

// Fork mode (and the mode-neutral Step 12 dry-run that plans it) follows a ${property}
// UP the chain into the copies. Direct mode does so only with the operator's consent
// (--allow-higher-edit / .parentPom.allowHigherEdit): without it a property defined
// above the POM that owns the dependency is never edited, and the edit phase stops
// BEFORE any write (exit 2, needsHigherEdit[]).
const followProps = mode !== 'direct' || allowHigherEdit;

// The connectors whose version rides a ${property} that the owning POM does not declare
// but an ancestor above it does. Read-only: each owner is probed on a scratch copy with
// the very same site-bumping logic the edit uses, so the answer cannot drift from it.
const relToApp = (p) => toPosix(path.relative(projectDir, p));
function wantedProperties(connLog, target) {
  const want = new Map();
  const summary = [...connLog].reverse().find((e) => e.sites);
  for (const s of summary?.sites ?? []) {
    if (s.status === 'via-property') want.set(s.property, target);
    if (s.status === 'via-composite') for (const [k, v] of Object.entries(s.properties)) want.set(k, v);
  }
  return want;
}
function findHigherEdits() {
  const out = [];
  const seen = new Set();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'parent-pom-probe-'));
  try {
    const probe = path.join(scratch, 'pom.xml');
    for (const { anc, owns } of plan) {
      for (const c of owns.connectors) {
        fs.copyFileSync(anc.pomPath, probe);
        const connLog = [];
        bumpDependencyVersionSites(probe, { groupId: c.groupId, artifactId: c.artifactId, version: c.targetVersion }, connLog);
        const want = wantedProperties(connLog, c.targetVersion);
        for (const e of connLog.filter((x) => x.status === 'not-found' && x.property && want.has(x.property))) {
          const j = nearestDefiner(e.property, idxOf(anc) + 1);
          if (j === null) continue;
          const key = `${c.groupId}:${c.artifactId}|${e.property}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ connector: c.nick || c.artifactId, property: e.property, ownerPom: relToApp(anc.pomPath), definedInPom: relToApp(chain[j].pomPath) });
        }
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return out;
}

// Owner POMs = every POM declaring a targeted connector, plus (fork mode) the POM
// defining each ${property} such a declaration references (it may sit above the
// managing POM, so it must be copied and edited too).
const ownerIdx = new Set();
for (const { anc, owns } of plan) {
  ownerIdx.add(idxOf(anc));
  if (!followProps) continue;
  for (const c of owns.connectors) {
    for (const m of c.version.matchAll(/\$\{([^}]+)\}/g)) {
      const j = nearestDefiner(m[1], idxOf(anc));
      if (j !== null) ownerIdx.add(j);
    }
  }
}
const topIdx = Math.max(...ownerIdx);

// Direct mode edits a POM only where a version is actually written. An owner that merely
// DECLARES a dependency whose version a POM above it manages (a version-less <dependency>)
// is a no-op there, so the plan must not tell the operator it will be edited. Probed on a
// scratch copy with the very same site-bumping logic the edit uses (read-only), so the
// answer cannot drift from it. A ${property} the owner does not declare is not counted
// here — that POM is reported through needsHigherEdit[] instead.
function ownerWritesVersion(anc, owns) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'parent-pom-probe-'));
  try {
    const probe = path.join(scratch, 'pom.xml');
    return owns.connectors.some((c) => {
      fs.copyFileSync(anc.pomPath, probe);
      const connLog = [];
      bumpDependencyVersionSites(probe, { groupId: c.groupId, artifactId: c.artifactId, version: c.targetVersion }, connLog);
      return connLog.some((e) => e.status === 'ok');
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

for (const { anc, owns } of plan) {
  const owner = {
    pomPath: anc.pomPath,
    depth: anc.depth,
    artifactId: textOf(child(anc.project, 'artifactId')),
    connectors: owns.connectors.map((c) => `${c.artifactId} -> ${c.targetVersion}`),
  };
  // Edit phase, direct or mode-neutral dry-run only: verify/rollback run after the edit
  // (every site is already at target), and fork copies every owner regardless.
  if (phase === 'edit' && mode !== 'fork') owner.willEdit = ownerWritesVersion(anc, owns);
  result.owners.push(owner);
}

// groupId:artifactId of every connector some ancestor owns in THIS run's own scan —
// independent of the Step-5 provenance, so a provenance miss cannot hide an owner.
const ownedGa = new Set(plan.flatMap((p) => p.owns.connectors.map((c) => `${c.groupId}:${c.artifactId}`)));

// Edit misses per connector ("g:a" -> [reason, ...]): an edit that found no
// property/dependency to change. Surfaced in the verify message when the connector
// then fails to resolve to its target.
const editMisses = new Map();

// ---- fork plan (pure: reads, never writes) --------------------------------
// Returns { copies, errors[] }. Every error is a precondition failure.
function planFork() {
  const errors = [];
  const copies = [];
  const refsSeen = [];

  if (rerunNoBackup) {
    errors.push({ kind: 'fork-rerun-no-backup', message:
      `the app's <parent> already points into ${FORK_DIR_NAME}/ (a previous fork run) but ${path.relative(projectDir, appBackupFile)} ` +
      `is missing, so the original parent POMs cannot be determined. Restore the app's original <parent> block by hand ` +
      `and delete ${FORK_DIR_NAME}/, then re-run.` });
    return { copies, errors };
  }
  if (!pointsIntoFork && fs.existsSync(forkDir)) {
    errors.push({ kind: 'fork-dir-exists', message:
      `${forkDir} already exists but the app's <parent> does not point into it, so it is not the product of a previous fork run. ` +
      `Move or delete it, then re-run.` });
    return { copies, errors };
  }
  if (fs.existsSync(forkDir) && fs.lstatSync(forkDir).isSymbolicLink()) {
    errors.push({ kind: 'fork-dir-symlink', message: `${forkDir} is a symbolic link; refusing to write through it.` });
    return { copies, errors };
  }

  const appParentRaw = textOf(child(child(childProject, 'parent'), 'version'));
  if (!appParentRaw) {
    errors.push({ kind: 'app-parent-version-missing', message: `${childPomPath} has no <parent><version> to repoint at the fork.` });
  } else if (PROP_REF_ANYWHERE.test(appParentRaw) && !pointsIntoFork) {
    errors.push({ kind: 'app-parent-version-property', message:
      `${childPomPath} declares its <parent><version> as the property reference ${appParentRaw}. Property-driven versions are not ` +
      `supported for forking (the fork would overwrite the indirection with a literal) — this needs a manual decision.` });
  }

  const seenNames = new Map();
  for (let i = 0; i <= topIdx; i++) {
    const anc = chain[i];
    const artifactId = textOf(child(anc.project, 'artifactId'));
    const dest = path.resolve(forkDir, artifactId, 'pom.xml');
    const rel = path.relative(forkDir, dest);
    const safeName = artifactId && !/[\\/]/.test(artifactId) && !PROP_REF_ANYWHERE.test(artifactId)
      && !rel.startsWith('..') && !path.isAbsolute(rel) && path.dirname(rel) === artifactId;
    if (!safeName) {
      errors.push({ kind: 'fork-path-outside-app', pomPath: anc.pomPath, message:
        `cannot copy ${anc.pomPath}: its artifactId ${JSON.stringify(artifactId)} would place the copy outside ${forkDir}.` });
      continue;
    }
    if (seenNames.has(artifactId)) {
      errors.push({ kind: 'fork-duplicate-artifactId', pomPath: anc.pomPath, message:
        `${anc.pomPath} and ${seenNames.get(artifactId)} share the artifactId ${artifactId}; both would be copied to ${FORK_DIR_NAME}/${artifactId}/.` });
      continue;
    }
    seenNames.set(artifactId, anc.pomPath);

    const ownRaw = textOf(child(anc.project, 'version'));
    const parentBlock = child(anc.project, 'parent');
    const inheritedRaw = textOf(child(parentBlock, 'version'));
    const inherited = !ownRaw;
    const fromVersion = ownRaw || inheritedRaw;
    if (!fromVersion) {
      errors.push({ kind: 'ancestor-version-missing', pomPath: anc.pomPath, message:
        `${artifactId} (${anc.pomPath}) declares no <version> and has no <parent><version> to inherit one from.` });
      continue;
    }
    if (PROP_REF_ANYWHERE.test(fromVersion)) {
      errors.push({ kind: 'ancestor-version-property', pomPath: anc.pomPath, got: fromVersion, message:
        `${artifactId} (${anc.pomPath}) ${inherited ? 'inherits' : 'declares'} the version ${fromVersion}, a property reference. Property-driven ` +
        `versions are not supported for forking — the fork needs a manual decision (e.g. make the version a literal, or bump the property by hand).` });
      continue;
    }
    const copy = {
      idx: i,
      source: anc.pomPath,
      dest,
      destRel: toPosix(path.relative(projectDir, dest)),
      artifactId,
      depth: anc.depth,
      ownVersion: { from: fromVersion, to: `${fromVersion}${FORK_SUFFIX}`, inherited },
      parentVersion: { from: inheritedRaw || null, to: null },
      parentRelativePath: null,
      aboveOriginal: null,
    };
    copies.push(copy);

    const text = fs.readFileSync(anc.pomPath, 'utf8');
    const scan = text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<relativePath\s*>[^<]*<\/relativePath>/g, '')
      .replace(/<modules>[\s\S]*?<\/modules>/g, '');
    if (/\$\{(?:project\.|parent\.)*basedir\}|\$\{project\.parent\.basedir\}/.test(scan) || /(^|[^\w.])\.\.\//.test(scan)) {
      refsSeen.push(artifactId);
    }
  }
  if (errors.length) return { copies, errors };

  // Wire each copy to the next one (the topmost keeps its original <parent> version).
  for (let i = 0; i < copies.length; i++) {
    const c = copies[i];
    const next = copies[i + 1];
    if (next) {
      if (PROP_REF_ANYWHERE.test(c.parentVersion.from || '')) {
        errors.push({ kind: 'ancestor-parent-version-property', pomPath: c.source, got: c.parentVersion.from, message:
          `${c.artifactId} (${c.source}) declares its <parent><version> as the property reference ${c.parentVersion.from}. Property-driven ` +
          `versions are not supported for forking — the fork needs a manual decision.` });
        continue;
      }
      c.parentVersion.to = next.ownVersion.to;
      c.parentRelativePath = toPosix(path.relative(path.dirname(c.dest), next.dest));
    } else {
      c.parentVersion.to = c.parentVersion.from; // unchanged
      const above = chain[c.idx + 1];
      if (above) {
        c.aboveOriginal = above.pomPath;
        c.parentRelativePath = toPosix(path.relative(path.dirname(c.dest), above.pomPath));
      }
    }
  }
  if (errors.length === 0) {
    result.warnings.push(
      `Only each ancestor's pom.xml is copied into ${FORK_DIR_NAME}/ — sibling files of the original parent (anything referenced ` +
      `through \${project.basedir}, \${basedir} or relative paths) are NOT copied.` +
      (refsSeen.length ? ` Such references were seen in: ${refsSeen.join(', ')}.` : ''));
  }
  return { copies, errors };
}

// The original chain's POM hashes — recorded at copy time, proven at verify time.
function recordOriginals() {
  return chain.map((a) => ({ pomPath: a.pomPath, sha256: sha256(a.pomPath) }));
}

// ---- mode gating -----------------------------------------------------------
const neutralDryRun = dryRun && mode === null;
if (mode === null && !neutralDryRun) {
  stderr.write(
    `❌ an ancestor owns a connector version, so the parent-POM mode is required: pass --mode=fork|direct, or record the Step 12 ` +
    `answer as .parentPom.mode in ${upgradeTargetsFile}. Nothing was modified.\n`);
  exit(1);
}

if (mode === 'direct' && pointsIntoFork) {
  failPreflight('direct-after-fork',
    `the app's <parent> points into ${FORK_DIR_NAME}/ (a previous fork-mode run). Run --phase=rollback --mode=fork first, then edit again in direct mode.`);
}

let forkPlan = null;
if (phase === 'edit' && (mode === 'fork' || neutralDryRun)) {
  forkPlan = planFork();
  if (forkPlan.errors.length) {
    if (neutralDryRun) {
      // Informational only: Step 12 runs before the operator picks a mode. Choosing fork
      // later stops with these same messages (exit 1) — no alternative is offered.
      for (const e of forkPlan.errors) result.warnings.push(`fork mode would stop: ${e.message}`);
    } else {
      for (const e of forkPlan.errors) failPreflight(e.kind, e.message, e.pomPath ? { pomPath: e.pomPath } : {});
    }
  } else {
    result.copies = forkPlan.copies;
  }
}

if (!result.preflight.ok) {
  emit();
  exit(1);
}

// Direct mode (and the mode-neutral Step 12 dry-run, which cannot yet know the mode)
// reports every connector whose ${property} lives above the POM that owns it. Editing
// such a POM affects every app that inherits from it, so the edit phase stops BEFORE
// any write (exit 2 = "the caller decides") unless the operator consented.
if (phase === 'edit' && (mode === 'direct' || neutralDryRun)) {
  result.needsHigherEdit = findHigherEdits();
  if (result.needsHigherEdit.length) {
    const list = result.needsHigherEdit.map((n) => `${n.connector} (\${${n.property}} in ${n.definedInPom}, above ${n.ownerPom})`).join('; ');
    if (dryRun) {
      if (!allowHigherEdit) result.warnings.push(`direct mode would need the operator's consent to edit a POM above the one that owns the dependency: ${list}.`);
    } else if (mode === 'direct' && !allowHigherEdit) {
      failPreflight('needs-higher-edit',
        `direct mode: ${list} — the version is a property defined in a POM ABOVE the parent that manages the dependency. ` +
        `Editing it changes every app that inherits from that POM, so nothing was modified. Ask the operator; to proceed re-run with --allow-higher-edit ` +
        `(or set .parentPom.allowHigherEdit in ${upgradeTargetsFile}), or choose fork mode.`,
        { needsHigherEdit: result.needsHigherEdit });
      emit();
      exit(2);
    }
  }
}

// ---- edit phase -----------------------------------------------------------
// Apply every connector edit. `pathOf(i)` is the file to write for chain index i (the
// copy in fork mode, the ancestor itself in direct mode). In fork mode a ${property}
// that the managing POM does not declare is followed UP the chain to its nearest
// definer; in direct mode it is not (the miss is reported and verify fails).
function applyConnectorEdits(pathOf) {
  for (const { anc, owns } of plan) {
    const idx = idxOf(anc);
    for (const c of owns.connectors) {
      const connLog = [];
      bumpDependencyVersionSites(pathOf(idx), { groupId: c.groupId, artifactId: c.artifactId, version: c.targetVersion }, connLog);

      // Properties this connector's sites ride, with the value each must take.
      const want = wantedProperties(connLog, c.targetVersion);
      const followed = new Set();
      for (const e of connLog.filter((x) => x.status === 'not-found' && x.property && want.has(x.property))) {
        const j = followProps ? nearestDefiner(e.property, idx + 1) : null;
        if (j === null) continue;
        const propLog = [];
        setProperty(pathOf(j), e.property, want.get(e.property), propLog);
        connLog.push(...propLog);
        if (propLog.some((x) => x.status === 'ok' || x.status === 'no-op')) followed.add(e.property);
      }
      const misses = connLog
        .filter((e) => (e.status === 'not-found' || e.status === 'error') && !(e.property && followed.has(e.property)))
        .map((e) => `${e.property ? `property ${e.property}: ` : ''}${e.reason}`);
      if (misses.length) editMisses.set(`${c.groupId}:${c.artifactId}`, misses);
      result.edits.push(...connLog);
    }
  }
}

// A failed write after the first one leaves partial state: say how to get out of it.
function stopOnWriteFailure(message) {
  failVerify('write', `${message} Run --phase=rollback to undo the partial write, or re-run --phase=edit.`);
  emit();
  exit(1);
}

if (phase === 'edit') {
  if (dryRun) {
    // Plan only. Fork-mode copies were planned above (neutral dry-run: a blocked plan becomes a warning).
    if (mode === 'direct') result.copies = [];
    emit();
    exit(0);
  }

  if (mode === 'direct') {
    // Snapshot every owner POM pristine BEFORE the first write (create-if-absent).
    for (const i of [...ownerIdx].sort((a, b) => b - a)) {
      if (snapshotPom(chain[i].pomPath, { direct: true })) result.backedUp.push(chain[i].pomPath);
    }
    // Record the post-edit hashes even when an edit throws part-way, so rollback can still
    // tell "the skill's partial write" from "someone else changed the file".
    try {
      applyConnectorEdits((i) => chain[i].pomPath);
    } finally {
      recordEditedHashes([...ownerIdx].map((i) => chain[i].pomPath));
    }
    // Name only the POMs the edit really wrote (an owner that merely declares a dependency
    // whose version a POM above it manages is snapshotted but untouched), and leave the
    // consented higher POMs to their own, stronger warning below.
    const higherAbs = new Set(result.needsHigherEdit.map((n) => path.resolve(projectDir, n.definedInPom)));
    const written = [...new Set(result.edits.filter((e) => e.status === 'ok' && typeof e.file === 'string').map((e) => e.file))]
      .filter((f) => chain.some((a) => a.pomPath === f) && !higherAbs.has(path.resolve(f)));
    if (written.length) {
      result.warnings.push(`Direct mode: the shared parent POM(s) ${written.join(', ')} were edited IN PLACE — other apps that use them through a relative path pick up the new connector versions on their next build.`);
    }
    if (result.needsHigherEdit.length) {
      const higher = [...new Set(result.needsHigherEdit.map((n) => n.definedInPom))];
      result.warnings.push(`Direct mode (consent given): ${higher.join(', ')} sits ABOVE the parent that manages the dependency and was edited IN PLACE — EVERY app that inherits from it picks up the new connector version on its next build.`);
    }
  } else {
    result.originals = recordOriginals();
    if (snapshotPom(childPomPath)) result.backedUp.push(childPomPath);
    const copies = forkPlan.copies;

    // 1. Repoint the app FIRST: any later failure then leaves a state a re-run recognises.
    const log = [];
    const appRepoint = repointParentVersion(childPomPath, copies[0].ownVersion.to, log, { artifactId: copies[0].artifactId });
    const appRel = appRepoint.from === null ? { from: null } : setParentRelativePath(childPomPath, copies[0].destRel, log);
    result.edits.push(...log);
    if (appRepoint.from === null || appRel.from === null) {
      stopOnWriteFailure(`could not repoint <parent> in ${childPomPath} at ${copies[0].destRel} (see edits[]).`);
    }

    // 2. Copy the originals (regenerating from scratch on a re-run), then edit each copy.
    if (fs.existsSync(forkDir)) fs.rmSync(forkDir, { recursive: true, force: true });
    for (const c of copies) {
      mkdirp(path.dirname(c.dest));
      fs.copyFileSync(c.source, c.dest);
    }
    for (const c of copies) {
      const clog = [];
      removeModules(c.dest, clog);
      const own = c.ownVersion.inherited
        ? insertOwnVersion(c.dest, c.ownVersion.to, clog)
        : bumpOwnVersion(c.dest, c.ownVersion.to, clog).from !== null;
      const pv = c.parentVersion.to !== c.parentVersion.from
        ? repointParentVersion(c.dest, c.parentVersion.to, clog, {}).from !== null
        : true;
      const pr = c.parentRelativePath === null || setParentRelativePath(c.dest, c.parentRelativePath, clog).from !== null;
      result.edits.push(...clog);
      if (!own || !pv || !pr) stopOnWriteFailure(`could not finish editing the copy ${c.dest} (see edits[]).`);
    }

    // 3. Apply the connector edits to the copies, deepest-first.
    applyConnectorEdits((i) => copies[i].dest);
  }
}

// ---- verify ---------------------------------------------------------------
// Re-read the whole chain fresh from disk (edits are written) and confirm every
// bumped connector version now resolves to its target from the app's point of view.
// This is the "did the write actually take" gate, and it proves the app resolves the
// NEW versions through the <parent> links, exactly as the Step 16/17 build will.
{
  if (phase === 'verify') {
    if (mode === 'fork') {
      const edited = readJsonOrNull(editResultFile);
      if (!edited || edited.mode !== 'fork' || !edited.copies?.length || !edited.originals?.length) {
        failVerify('edit-result', `${editResultFile} is missing or is not a fork-mode edit result — run --phase=edit --mode=fork (Step 14) before --phase=verify.`);
      } else {
        verifyFork(edited.copies, edited.originals);
      }
    } else {
      verifyDirect();
    }
  } else if (mode === 'fork') {
    verifyFork(result.copies, result.originals);
  }

  for (const c of connectorChecks(phase === 'verify')) {
    result.verify.checks.push(c);
    if (!c.ok) result.verify.ok = false;
  }
}

emit();
exit(result.verify.ok ? 0 : 1);

// Fork mode: the originals are byte-identical to what was recorded at copy time and
// the app's chain resolves THROUGH the copies (in order) and then to the original
// above the topmost copy.
function verifyFork(copies, originals) {
  for (const o of originals) {
    let got = null;
    try { got = sha256(o.pomPath); } catch { /* reported below */ }
    const ok = got === o.sha256;
    const check = { kind: 'original-unchanged', pomPath: o.pomPath, ok };
    if (!ok) check.message = `the original ${o.pomPath} ${got === null ? 'is no longer readable' : 'was modified'} — fork mode must never write a shared ancestor.`;
    result.verify.checks.push(check);
    if (!ok) result.verify.ok = false;
  }
  const live = walkChain(readPomProject(childPomPath), childPomPath);
  const want = copies.map((c) => c.dest);
  const above = copies.length ? copies[copies.length - 1].aboveOriginal : null;
  if (above) want.push(above);
  const got = live.slice(0, want.length).map((a) => a.pomPath);
  const ok = want.length === got.length && want.every((p, i) => p === got[i]);
  const check = { kind: 'fork-chain', expected: want, got, ok };
  if (!ok) check.message = `the app's parent chain does not resolve through the copies: expected ${want.join(' -> ')}, got ${got.join(' -> ') || '(no local parent)'}.`;
  result.verify.checks.push(check);
  if (!ok) result.verify.ok = false;
  if (copies.length) {
    const gotVer = textOf(child(child(readPomProject(childPomPath), 'parent'), 'version'));
    const vok = gotVer === copies[0].ownVersion.to;
    const vcheck = { kind: 'parent-link', expected: copies[0].ownVersion.to, got: gotVer, ok: vok };
    if (!vok) vcheck.message = `${childPomPath} <parent><version> is ${gotVer || '(missing)'}, expected the fork copy ${copies[0].ownVersion.to}.`;
    result.verify.checks.push(vcheck);
    if (!vok) result.verify.ok = false;
  }
}

// Direct mode: no ancestor's own <version> moved (checked against the edit-time
// snapshot — the old version-bump fork no longer exists).
function verifyDirect() {
  for (const i of [...ownerIdx].sort((a, b) => a - b)) {
    const pomPath = chain[i].pomPath;
    const backup = backupFileFor(pomPath);
    if (!isFile(backup)) {
      failVerify('ancestor-version-unchanged', `no snapshot of ${pomPath} in ${path.relative(projectDir, backupDir)}/ — the edit phase has not been applied (run --phase=edit --mode=direct).`, { pomPath });
      continue;
    }
    const was = textOf(child(projectOf(parseXml(fs.readFileSync(backup, 'utf8'))), 'version'));
    const now = textOf(child(chain[i].project, 'version'));
    const ok = was === now;
    const check = { kind: 'ancestor-version-unchanged', pomPath, expected: was, got: now, ok };
    if (!ok) check.message = `${pomPath} own <version> changed from ${was || '(inherited)'} to ${now || '(inherited)'} — direct mode edits connector versions only.`;
    result.verify.checks.push(check);
    if (!ok) result.verify.ok = false;
  }
}

// Is this connector's version owned by an ANCESTOR (so this script, not Step 14's
// child writers, is responsible for it)? Step-5 provenance says so for any non-child
// owner and for a child-declared dep whose version an ancestor manages
// (versionManagedIn). The remaining case — provenance "child" with no
// versionManagedIn — is normally child-owned and left to the child writers; the
// exception is a dep the child declares VERSION-LESS that an ancestor in this run's
// own scan declares: its version is ancestor-managed even though the read side could
// not name where (e.g. a ${property} it failed to resolve). Treating that as child-
// owned is how an edit that changed nothing used to be reported as success.
function isAncestorOwned(c) {
  if (c.resolvedFrom !== 'child' || c.versionManagedIn) return true;
  return !c.rawVersion && ownedGa.has(`${c.groupId}:${c.artifactId}`);
}

// Re-read the chain fresh from disk and check that every ancestor-owned connector we
// have a target for resolves to it from the app's perspective. Returns checks[]; a
// failing check carries a `message`. `editHint` adds the run-the-edit-phase remedy.
function connectorChecks(editHint = false) {
  const freshChild = readPomProject(childPomPath);
  const checks = [];
  for (const c of connectors) {
    const target = targetByNick.get(c.nick);
    if (!target) continue;
    // Only verify connectors that were ancestor-owned (child-owned are Step 14's).
    if (!isAncestorOwned(c)) continue;

    const resolved = resolveConnectorFromChain(freshChild, childPomPath, c.groupId, c.artifactId);
    const ok = resolved === target;
    const check = { kind: 'connector', nick: c.nick, expected: target, got: resolved, ok };
    if (!ok) {
      const misses = editMisses.get(`${c.groupId}:${c.artifactId}`);
      check.message =
        `connector ${c.nick} (${c.groupId}:${c.artifactId}): expected ${target} but the child resolves ` +
        `${resolved || 'no version'}` +
        (misses ? ` — the edit found nothing to change (${misses.join('; ')}); its version is probably owned by a POM this script does not edit (e.g. a \${property} the app itself overrides)` : '') +
        (editHint ? ' — the edit phase has not been applied: run --phase=edit (and a green build) before --phase=verify' : '') +
        '.';
    }
    checks.push(check);
  }
  return checks;
}

// Resolve a connector's effective version from the app's perspective exactly as the
// read side (extract_connectors.mjs) does: walk the local chain's <dependencies>
// nearest-first (child wins), resolving ${...} against the merged chain props; if it
// is version-less everywhere, fall back to the managed-version walk over
// <dependencyManagement>. Returns the resolved version or null.
function resolveConnectorFromChain(freshChild, freshChildPath, groupId, artifactId) {
  const live = walkChain(freshChild, freshChildPath);
  // Merge the whole local chain's <properties> (nearest wins) for ${...} resolution.
  const merged = {};
  for (let i = live.length - 1; i >= 0; i--) Object.assign(merged, extractProperties(live[i].project));
  Object.assign(merged, extractProperties(freshChild));
  // nearest-first: child, then each ancestor
  for (const { project } of [{ project: freshChild }, ...live]) {
    const deps = child(project, 'dependencies');
    if (!deps) continue;
    for (const dep of children(deps, 'dependency')) {
      if (textOf(child(dep, 'groupId')) !== groupId) continue;
      if (textOf(child(dep, 'artifactId')) !== artifactId) continue;
      const raw = textOf(child(dep, 'version'));
      if (!raw) break; // version-less here → try managed below (nearest wins is done)
      return resolveValue(raw, merged);
    }
  }
  const managed = findManagedVersion(freshChild, freshChildPath, groupId, artifactId, extractProperties(freshChild));
  return managed ? managed.version : null;
}
