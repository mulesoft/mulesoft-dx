#!/usr/bin/env node
//
// Copyright (c) 2026, Salesforce, Inc.
// All rights reserved.
// For full license text, see the LICENSE.txt file
//
// Part of switch-classic-mule-to-versionless skill.
// What it does, in order:
//   1. Reads the project's pom.xml (and its local parent chain) and collects every
//      Mule-plugin dependency (<classifier>mule-plugin</classifier>, non-test scope).
//      These are the app's candidate connectors. Versions are resolved through
//      ${properties} and parent <dependencyManagement>, local files only.
//   2. CLASSIFIES each candidate by its OWN artifact <packaging>, read from the
//      dependency's .pom in the local Maven repo (~/.m2, or $MAVEN_LOCAL_REPO). This is
//      the authoritative test, because a Mule application/domain published to Exchange is
//      consumed with the same <classifier>mule-plugin</classifier> as a real connector:
//        - mule-extension            -> a connector.
//        - mule-application/-domain  -> a Mule app/domain packaged as a plugin (consumed
//                                       via <import>/<flow-ref>); NOT a connector, so it is
//                                       left in place and never written to the manifest.
//        - pom not resolvable locally -> packaging unknown; FALL BACK to the XML "used in
//                                       code" heuristic (its namespace prefix appears in
//                                       src/main/mule). Used -> connector; otherwise left in
//                                       place, not manifested, and reported for manual review.
//      A connector is written to the manifest only when it is ALSO used in the app's Mule
//      code (namespace prefix found in src/main/mule). A confirmed connector that is NOT
//      referenced is dropped from the manifest; a child-pom one is additionally commented
//      out. The XML prefix is used only to decide usage — it is NOT the value written to the
//      manifest (that is the Maven artifactId; see step 3).
//      Runtime-provided modules listed in runtime-provided.json (APIkit, validation, json-logger, ...)
//      are a special case: their child-pom dependency IS commented out, but they are
//      NOT written to the manifest — the versionless runtime supplies them itself.
//   3. MERGES the surviving connectors into project-manifest.json next to pom.xml
//      (creating it if absent), each as { groupId: org.mule.versionless.connectors,
//      artifactId: <the pom dependency's Maven artifactId> }: existing connector
//      artifactIds are retained, new ones are appended. A same-named file that is not a
//      valid manifest is never clobbered.
//   4. Comments out each newly-migrated connector <dependency> block in the CHILD
//      pom.xml (parent POMs are never edited). Idempotent: the parser strips
//      comments, so already-migrated deps are invisible on re-run.
//
// By DEFAULT the switch edits the source tree IN PLACE: the pom.xml is rewritten and
// project-manifest.json is written next to it. Pass --stage to switch NON-DESTRUCTIVELY
// instead: the source tree is only READ, and the edited pom.xml + project-manifest.json
// are written into a STAGED COPY of the project at <projectDir>/target/versionless-staging/
// — recreated fresh from source on every run, so staging is deterministic and idempotent,
// and the source pom.xml / project-manifest.json are left untouched.
//
// Usage:
//   node switch_to_versionless.mjs [projectDir] [--stage] [--dry-run]
//   The script ALWAYS runs the sibling validate-versionless-switch gate first and refuses to switch
//   (exit 3 blocked, exit 1 gate could not run) — there is NO override; the switch is never performed
//   without the validator running first. Needs JDK 17+ and the validator jar (public Nexus). The
//   validator jar itself writes its own JSON report (validate.sh's default path,
//   target/<projectDir>-versionless-validation-report.json); this script never rewrites it. It
//   writes its OWN switch report, target/<projectDir>-versionless-switch-report.json (not for --dry-run),
//   which references the validation report and carries only a short `validation` section.
//   Default projectDir = cwd. Without --stage the switch writes into the source tree;
//   with --stage it writes into target/versionless-staging/ and leaves source untouched.
//   --dry-run prints the plan and the manifest it WOULD write, but touches nothing on disk.
//
// Output: a JSON result printed on stdout and saved as the switch report (see above). Keys: result,
// generatedAt, mode, projectDir, outputDir, validation {summary, status, verdict, blockerCount, validatedAt,
// validatorReport}, manifest {connectors, added}, switchReport (switched runs only); and, only when present or
// non-empty: manifestExclusion, runtimeProvidedSource, skipped, needsReview, xmlPrefixes (with
// needsReview.unusedConnectors), pomChanges, warnings, manifestPreview (--dry-run). Connectors, components, flags and findings stay in the validator's own
// report, at `validation.validatorReport`.
// Manifest connectors are written as { "groupId": "org.mule.versionless.connectors",
// "artifactId": "<maven-artifactId>" } — the artifactId is the connector's Maven
// artifactId from the pom dependency (e.g. "mule-http-connector"), the same coordinate
// commented out of the pom.
//
// Exit code: 0 on success (including "nothing to migrate"), 1 only on a hard error
// (no pom.xml, unrecognized existing manifest, manifest/pom write failure).

// Node 18+ is the supported runtime; older versions may work but are untested, so warn rather than fail.
if (Number(process.versions.node.split(".")[0]) < 18) {
  process.stderr.write(`WARNING: Node ${process.versions.node} is older than the supported Node 18+; results are not guaranteed.\n`);
}

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, rmSync, cpSync, mkdirSync } from "node:fs";
import { dirname, resolve, join, basename, sep } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  child,
  children,
  textOf,
  extractProperties,
  resolveValue,
  findParentPomPath,
  findManagedVersion,
  readPomProject,
} from "./_pom_utils.mjs";

const MULE_PLUGIN_CLASSIFIER = "mule-plugin";

// The <classifier> identifies which Maven artifact to pull, but it does NOT discriminate a
// connector from a non-connector: a Mule application or domain published to Exchange is
// consumed with <classifier>mule-plugin</classifier>, exactly like a real connector. The
// authoritative discriminator is the dependency's OWN <packaging> (see classifyDependency):
// mule-extension = connector; mule-application/mule-domain = not. This set is only a
// belt-and-braces guard in commentOutDeps(): a <dependency> block that itself carries a
// mule-domain classifier is never commented out, even if its GA coincides with a migrated
// connector's.
const MULE_DOMAIN_CLASSIFIER = "mule-domain";
const NON_CONNECTOR_CLASSIFIERS = new Set([
  MULE_DOMAIN_CLASSIFIER,
]);

// The dependency's OWN artifact <packaging>, read from its .pom in the local Maven repo,
// is the authoritative connector discriminator (classifyDependency). A real connector is
// built as mule-extension; a Mule application / domain published as a plugin keeps its
// mule-application / mule-domain packaging.
const CONNECTOR_PACKAGING = "mule-extension";

const MANIFEST_FILE_NAME = "project-manifest.json";
const MANIFEST_VERSION = "1.0.0";

// Every manifest connector is written as { groupId, artifactId }. The artifactId is the
// connector's Maven artifactId taken verbatim from its pom dependency (e.g.
// "mule-http-connector") — the same coordinate that gets commented out of the pom. The
// groupId is always this fixed value — the versionless runtime resolves connectors under it.
const MANIFEST_CONNECTOR_GROUP_ID = "org.mule.versionless.connectors";

// With --stage, the switch is NON-DESTRUCTIVE: rather than editing the source tree it
// stages a full copy of the project under <projectDir>/target/<STAGING_SUBDIR>/ and writes
// the versionless pom + manifest THERE. The in-tree location (inside target/, which has an
// ancestor pom) keeps project-manifest.json discoverable so the staged jar is deployable
// from its own tree. Running the switch against a dir that already IS the staging dir
// operates in place (no re-nesting). Without --stage, the source tree is edited directly.
const STAGING_SUBDIR = "versionless-staging";

// A versionless app is not just a manifest: the pom must declare the versionless
// packaging AND a mule-maven-plugin version that understands it. The classic
// `mule-application` packaging plus a pre-versionless plugin (e.g. 4.10.0) fails the
// build with "Unknown packaging: mule-application-versionless", so the switch flips
// both here. Bump VERSIONLESS_PLUGIN_VERSION when versionless ships in a newer plugin.
const CLASSIC_PACKAGING = "mule-application";
const VERSIONLESS_PACKAGING = "mule-application-versionless";
const VERSIONLESS_PLUGIN_VERSION = "4.11.0-SNAPSHOT";

// XML namespaces that are the Mule runtime / tooling core, NOT connectors. Their
// prefixes must never be treated as a migratable connector.
const CORE_NAMESPACES = new Set([
  "core", "doc", "ee", "spring", "tls", "api-gateway", "domain",
  "mule", "munit", "munit-tools", "test", "batch", "scripting",
  "secure-properties", "configuration-properties", "java",
]);

// artifactId nickname -> real XML prefix, for the connectors whose namespace prefix
// does not match the nickname derived from the artifactId. Extend as needed; the XML
// cross-check below catches most cases even when a connector is not listed here.
const NAME_ALIASES = {
  objectstore: "os",
};

// Runtime-provided modules (APIkit, validation, json-logger, ...): mule-plugin dependencies that
// must be COMMENTED OUT of the child pom like a migrated connector, but must NOT be written into
// project-manifest.json — the versionless runtime supplies them itself, so recording them as
// manifest connectors would make the runtime try to resolve a connector that isn't one.
//
// The list is data, not code: runtime-provided.json, which the validator jar embeds and
// validate.sh extracts to <cache>/mule-versionless/capabilities/runtime/runtime-provided.json
// (the gate runs first, so the file is current). Each module may carry groupId + artifactId; a
// module without a groupId matches any group. VERSIONLESS_RUNTIME_PROVIDED overrides the path.
// If the file cannot be read, the built-in fallback below is used and a warning is added. It mirrors
// runtime-provided.json from validator 0.1.1 (modules with an artifactId; groupId null = any group).
const FALLBACK_RUNTIME_PROVIDED = [
  { groupId: "org.mule.modules", artifactId: "mule-apikit-module" },
  { groupId: "com.mulesoft.modules", artifactId: "mule-secure-configuration-property-module" },
  { groupId: "org.mule.modules", artifactId: "mule-validation-module" },
  { groupId: "org.mule.consulting", artifactId: "mule4-cps-connector" },
  { groupId: null, artifactId: "json-logger" },
  { groupId: null, artifactId: "message-logger-connector" },
  { groupId: "org.mule.consulting.logging", artifactId: "minimal-logging" },
];

// runtime-provided.json lists core namespaces (mule, ee, tls) by name only, with no Maven
// coordinate, yet some classic apps still declare the artifact behind one: `ee` (DataWeave
// <ee:transform>) as org.mule.modules:mule-ee-core. Left in the pom, that EE-only dependency
// breaks the versionless build (it resolves only from credentialed EE repositories), so map
// those names to their coordinates. Always applied, whichever list is in use.
const CORE_RUNTIME_PROVIDED = [
  { groupId: "org.mule.modules", artifactId: "mule-ee-core" },  // runtime-provided module "ee"
];

function runtimeProvidedPath() {
  if (process.env.VERSIONLESS_RUNTIME_PROVIDED) return process.env.VERSIONLESS_RUNTIME_PROVIDED;
  const cacheRoot = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheRoot, "mule-versionless", "capabilities", "runtime", "runtime-provided.json");
}

// Returns { modules: [{groupId?, artifactId}], source, warning? }. Only modules with an artifactId can
// be matched to a pom dependency; CORE_RUNTIME_PROVIDED is always appended (see above).
function loadRuntimeProvided() {
  const path = runtimeProvidedPath();
  try {
    const json = JSON.parse(readFileSync(path, "utf8"));
    const modules = (json.modules || []).filter((m) => m && m.artifactId)
      .map((m) => ({ groupId: m.groupId || null, artifactId: m.artifactId }));
    if (modules.length === 0) throw new Error("no modules with an artifactId");
    return { modules: [...modules, ...CORE_RUNTIME_PROVIDED], source: path };
  } catch (e) {
    return {
      modules: [...FALLBACK_RUNTIME_PROVIDED, ...CORE_RUNTIME_PROVIDED], source: "built-in fallback",
      warning: `could not read runtime-provided modules from ${path} (${e.message}); using the built-in list (as of validator 0.1.1). Run the validate skill to refresh the file; a module the runtime added since then would be written to the manifest.`,
    };
  }
}

function log(msg) { process.stdout.write(msg + "\n"); }

// Read just the verdict and blocker count from the validator jar's own JSON. The findings are NOT
// copied: they stay in the jar's report, whose path is returned as `validatorReport`.
function summarizeValidation(raw, status, validatorReport) {
  const findings = Array.isArray(raw?.findings) ? raw.findings : [];
  return {
    status,                                   // passed | blocked | failed | already-versionless
    verdict: raw?.verdicts?.strict ?? null,   // SWITCHABLE | NOT_SWITCHABLE (strict profile)
    blockerCount: raw ? (raw.blockerCount ?? findings.filter((f) => f.severity === "BLOCK").length) : null,  // null: no report to count from
    validatedAt: raw?.startedAt ?? null,      // the validator run's own timestamp
    validatorReport: raw ? validatorReport : null,
  };
}

// One-line human summary of the validation gate for the switch report's `validation` section.
function validationSummary(v) {
  switch (v.status) {
    case "passed": return `Validation passed: ${v.blockerCount ?? 0} blocker(s), app is switchable.`;
    case "already-versionless": return "Validation skipped: the pom is already versionless.";
    case "blocked": return v.blockerCount == null
      ? "Validation blocked (no validator report, blocker count unknown); nothing was switched."
      : `Validation blocked: ${v.blockerCount} blocker(s); nothing was switched.`;
    default: return "Validation could not run; nothing was switched.";
  }
}

// Print the switch result from the script's internal working state, and (except for --dry-run, which
// touches nothing on disk) save it as <projectDir>/target/<projectDir>-versionless-switch-report.json.
// `result` is the headline outcome:
//   switched | already-versionless | validated (--dry-run: passed, nothing written) | not-switchable | validator-failed | error
function emit(r, result, code) {
  const ids = (list) => list.map((d) => d.artifactId);
  const v = r.validation;
  const out = {
    result,
    generatedAt: new Date().toISOString(),               // when this switch report was produced
    mode: r.dryRun ? "dry-run" : (r.staged ? "staged" : "in-place"),
    projectDir: r.projectDir,                            // the Mule project the switch ran on
    outputDir: r.staged ? r.stagingDir : r.projectDir,   // where pom.xml + project-manifest.json are written
  };
  if (v) {
    // Short gate summary only; connectors, components, flags and findings stay in the validator's own report.
    out.validation = { summary: validationSummary(v), status: v.status, verdict: v.verdict, blockerCount: v.blockerCount, validatedAt: v.validatedAt, validatorReport: v.validatorReport };
  }
  out.manifest = { connectors: ids(r.connectors), added: r.newlyAdded.map((d) => d.version ? `${d.artifactId}@${d.version}` : d.artifactId) };  // version is not kept in the manifest, so record it here
  // Only sections with something in them are printed, so an empty list never has to be explained.
  if (r.manifestExclusion.length) out.manifestExclusion = ids(r.manifestExclusion);  // runtime-provided: removed from pom, NOT in manifest
  if (r.runtimeProvidedSource) out.runtimeProvidedSource = r.runtimeProvidedSource;  // which runtime-provided.json decided the exclusions
  if (r.skipped.length) out.skipped = r.skipped;                                    // test-scoped mule-plugins (MUnit tooling), left alone
  const review = {};
  if (r.declaredButUnused.length) review.unusedConnectors = ids(r.declaredButUnused);          // real connectors never used in src/main/mule: not manifested
  if (r.appOrDomainDependencies.length) review.appsAndDomains = ids(r.appOrDomainDependencies); // Mule app/domain packaged as a plugin: left in pom
  if (r.unclassified.length) review.unknownPackaging = ids(r.unclassified);                     // pom not in local Maven repo, namespace unused: classify manually
  if (Object.keys(review).length) out.needsReview = review;
  // Needed to reconcile false "unused" drops: compare against the namespaces the app really uses.
  if (review.unusedConnectors && r.xmlPrefixes.length) out.xmlPrefixes = r.xmlPrefixes;
  const pomChanges = [...r.pomEdits.map((e) => `commented out ${e}`), ...r.pomVersionlessChanges];
  if (pomChanges.length) out.pomChanges = pomChanges;
  if (r.warnings.length) out.warnings = r.warnings;
  if (r.manifestPreview) out.manifestPreview = r.manifestPreview;
  if (result === "switched") {
    // Only a switch that actually wrote files leaves a report; error, blocked, failed, dry-run and
    // already-versionless runs write nothing (not even target/ in a folder that is not a project).
    // Under target/ (git-ignored; excluded from the staged copy), next to the validation report.
    const switchReport = join(r.projectDir, "target", `${basename(r.projectDir)}-versionless-switch-report.json`);
    try {
      mkdirSync(dirname(switchReport), { recursive: true });
      out.switchReport = switchReport;
      writeFileSync(switchReport, JSON.stringify(out, null, 2) + "\n", "utf8");
    } catch (e) {
      delete out.switchReport;
      (out.warnings = out.warnings || []).push(`Could not write the switch report: ${e.message}`);
    }
  }
  const text = JSON.stringify(out, null, 2);
  log(text);
  process.exit(code);
}

// Root of the local Maven repository where resolved dependency POMs live. Honors a
// MAVEN_LOCAL_REPO override (used by tests); defaults to the standard ~/.m2/repository.
// A non-default <localRepository> in settings.xml is not parsed — set MAVEN_LOCAL_REPO
// in that case.
function localRepoRoot() {
  return process.env.MAVEN_LOCAL_REPO || join(homedir(), ".m2", "repository");
}

// Read a dependency's OWN <packaging> from its .pom in the local Maven repo. Returns the
// packaging string (defaulting to "jar" when the pom omits it, as Maven does), or null when
// the version is unknown or the pom is absent/unreadable (caller then falls back).
function dependencyPackaging(groupId, artifactId, version) {
  if (!groupId || !artifactId || !version) return null;
  const pomPath = join(localRepoRoot(), ...groupId.split("."), artifactId, version, `${artifactId}-${version}.pom`);
  if (!existsSync(pomPath)) return null;
  try {
    return textOf(child(readPomProject(pomPath), "packaging")) || "jar";
  } catch {
    return null;
  }
}

// Classify a mule-plugin dependency by its OWN artifact packaging (authoritative). Returns
// "connector" (mule-extension), "application" (mule-application), "domain" (mule-domain), or
// "unknown" when the dependency pom is not resolvable locally — the caller then falls back
// to the XML "used in code" heuristic.
function classifyDependency(dep) {
  const pkg = dependencyPackaging(dep.groupId, dep.artifactId, dep.version);
  if (pkg === CONNECTOR_PACKAGING) return "connector";
  if (pkg === CLASSIC_PACKAGING) return "application";   // mule-application
  if (pkg === MULE_DOMAIN_CLASSIFIER) return "domain";   // mule-domain
  return "unknown";
}

// mule-amazon-s3-connector -> s3, mule-http-connector -> http. Strips a leading
// "mule-" and a trailing "-connector"/"-module"/"-extension".
function nickFor(artifactId) {
  let n = String(artifactId || "").trim();
  n = n.replace(/^mule-/, "").replace(/-(connector|module|extension)$/i, "");
  return n || String(artifactId || "").trim();
}

// Collect every <dependency> under a project's <dependencies> that carries the
// mule-plugin classifier, with its version resolved against mergedProps.
function collectPluginDeps(project, mergedProps, resolvedFrom) {
  const out = [];
  const deps = child(project, "dependencies");
  if (!deps) return out;
  for (const dep of children(deps, "dependency")) {
    // RIGID RULE: ONLY mule-plugin dependencies are connectors. Everything else — notably
    // mule-application and mule-domain dependencies — is skipped here, so it is never a
    // migration candidate and never reaches project-manifest.json.
    if (textOf(child(dep, "classifier")) !== MULE_PLUGIN_CLASSIFIER) continue;
    const groupId = textOf(child(dep, "groupId"));
    const artifactId = textOf(child(dep, "artifactId"));
    const rawVersion = textOf(child(dep, "version"));
    const scope = textOf(child(dep, "scope")) || "compile";
    const resolved = rawVersion ? resolveValue(rawVersion, mergedProps) : null;
    out.push({
      groupId, artifactId,
      version: resolved || null,
      versionResolved: !!resolved,
      rawVersion: rawVersion || null,
      scope, resolvedFrom,
    });
  }
  return out;
}

// Recursively list *.xml files under a directory (returns [] if it doesn't exist).
function listXmlFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) out.push(...listXmlFiles(p));
    else if (entry.toLowerCase().endsWith(".xml")) out.push(p);
  }
  return out;
}

// Collect the set of Mule schema namespace prefixes actually declared across the
// app's Mule XML under src/main/mule (xmlns:<prefix>="http://www.mulesoft.org/schema/mule/<ns>"),
// minus the known core namespaces. These are the authoritative connector names, and
// the "used in code" set that gates what may be migrated. Only src/main/mule is
// scanned — that is where Mule 4 flows and global configs live; confirming a
// connector from anywhere else could wrongly comment its dependency out of the pom.
function collectXmlPrefixes(projectDir) {
  const prefixes = new Set();
  const files = listXmlFiles(join(projectDir, "src", "main", "mule"));
  const re = /xmlns:([\w.-]+)\s*=\s*"https?:\/\/www\.mulesoft\.org\/schema\/mule\/([\w./-]+?)"/g;
  for (const f of files) {
    let text;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    let m;
    while ((m = re.exec(text)) !== null) {
      const prefix = m[1];
      if (!CORE_NAMESPACES.has(prefix)) prefixes.add(prefix);
    }
  }
  return prefixes;
}

// Derive the versionless connector name and whether the XML confirmed it.
function deriveName(artifactId, xmlPrefixes) {
  const nick = nickFor(artifactId);
  const aliased = NAME_ALIASES[nick] || nick;
  if (xmlPrefixes.has(aliased)) return { name: aliased, nameConfirmed: true };
  if (aliased !== nick && xmlPrefixes.has(nick)) return { name: nick, nameConfirmed: true };
  // Not directly present. Try a unique fuzzy match on a "-"-separated boundary only,
  // so one side is the other plus a hyphenated suffix (e.g. artifact "salesforce-composite"
  // vs prefix "salesforce"). A plain substring test is NOT used: it would bind unrelated
  // names like nick "db" to prefix "mongodb".
  const boundaryMatch = (p) =>
    p === nick || nick.startsWith(p + "-") || p.startsWith(nick + "-");
  const fuzzy = [...xmlPrefixes].filter(boundaryMatch);
  if (fuzzy.length === 1) return { name: fuzzy[0], nameConfirmed: true };
  return { name: aliased, nameConfirmed: false };
}

// Comment out the migrated connector <dependency> blocks in the child pom's raw
// text. Only blocks whose groupId:artifactId is in `migratedKeys` are wrapped.
// The note recorded in the wrapping comment depends on which set the GA is in:
//   - `unusedKeys`:   "declared but unused" (a connector not referenced in code; not in manifest)
//   - `excludedKeys`: "runtime-provided; not in manifest"
//   - otherwise:      "moved to project-manifest.json"
// Idempotent (skips already-commented blocks) and safe (skips blocks containing a
// nested comment, which would break XML). Returns { text, edits[], warnings[] }.
function commentOutDeps(raw, migratedKeys, excludedKeys = new Set(), unusedKeys = new Set()) {
  const edits = [];
  const warnings = [];

  // Spans covered by <dependencyManagement>...</dependencyManagement>. The <dependency>
  // blocks inside only PIN versions (for this or inheriting modules) and must never be
  // commented out — migratedKeys are collected from <dependencies> only, so a GA that
  // also happens to be pinned here would otherwise be silently un-managed.
  const dmRanges = [];
  const dmRe = /<dependencyManagement\b[\s\S]*?<\/dependencyManagement>/g;
  let dm;
  while ((dm = dmRe.exec(raw)) !== null) dmRanges.push([dm.index, dm.index + dm[0].length]);
  const insideDm = (i) => dmRanges.some(([s, e]) => i >= s && i < e);

  const depRe = /<dependency\b[\s\S]*?<\/dependency>/g;
  const eol = raw.includes("\r\n") ? "\r\n" : "\n"; // keep a CRLF pom CRLF (Windows checkouts)
  let result = "";
  let cursor = 0;
  let m;
  while ((m = depRe.exec(raw)) !== null) {
    const block = m[0];
    const start = m.index;
    if (insideDm(start)) continue; // a <dependencyManagement> pin, not a real dependency
    // RIGID RULE: classifier is the sole discriminator. A dependency on a Mule domain
    // (mule-domain) is NOT a connector — never comment it out, regardless of whether its GA
    // happens to be in migratedKeys.
    const blockClassifier = (block.match(/<classifier>\s*([^<]*?)\s*<\/classifier>/) || [])[1] || "";
    if (NON_CONNECTOR_CLASSIFIERS.has(blockClassifier.trim())) continue;
    const ga = `${(block.match(/<groupId>\s*([^<]*?)\s*<\/groupId>/) || [])[1] || ""}:${(block.match(/<artifactId>\s*([^<]*?)\s*<\/artifactId>/) || [])[1] || ""}`;
    if (!migratedKeys.has(ga)) continue;

    // Already inside a comment? (an unclosed <!-- precedes this block)
    const before = raw.slice(0, start);
    if (before.lastIndexOf("<!--") > before.lastIndexOf("-->")) continue;

    // XML comments cannot nest, so an inline <!-- note --> inside the block would break
    // the wrapping comment. Strip such notes first (the dependency coordinates — all that
    // matters for recovery — are preserved). If a literal "--" still remains afterward
    // (e.g. inside a version), we cannot wrap it safely: warn and leave it for manual work.
    const stripped = block.replace(/<!--[\s\S]*?-->/g, "");
    if (stripped.includes("--")) {
      warnings.push(`Skipped commenting ${ga}: block contains "--" (would break XML comment). Comment it out manually.`);
      continue;
    }
    const note = unusedKeys.has(ga)
      ? `[versionless] removed (connector declared but unused in src/main/mule; not in ${MANIFEST_FILE_NAME})`
      : excludedKeys.has(ga)
        ? `[versionless] removed (runtime-provided; not in ${MANIFEST_FILE_NAME})`
        : `[versionless] moved to ${MANIFEST_FILE_NAME}`;
    result += raw.slice(cursor, start);
    result += `<!-- ${note}${eol}${stripped}${eol}-->`;
    cursor = start + block.length;
    edits.push(ga);
  }
  result += raw.slice(cursor);
  return { text: result, edits, warnings };
}

// Escape a string for safe use as a literal inside a RegExp (property names can
// contain "." and other metacharacters).
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Make the child pom's raw text declare a versionless app: flip <packaging> from
// mule-application to mule-application-versionless, and raise the mule-maven-plugin
// version to one that understands the versionless build path. Both are required — the
// packaging is meaningless to a pre-versionless plugin. Returns { text, changes[],
// warnings[] }. Idempotent: an already-versionless pom yields no changes. Only the
// mule-maven-plugin coordinate is touched; other plugins/properties are left alone.
function applyVersionlessPomChanges(raw) {
  const changes = [];
  const warnings = [];
  let text = raw;

  // 1) Packaging. Match the project-level <packaging> (there is only one per pom).
  const pkgRe = /(<packaging>\s*)([^<]*?)(\s*<\/packaging>)/;
  const pkgMatch = text.match(pkgRe);
  if (!pkgMatch) {
    warnings.push(`No <packaging> element found in pom.xml — add <packaging>${VERSIONLESS_PACKAGING}</packaging> manually.`);
  } else {
    const current = pkgMatch[2].trim();
    if (current === VERSIONLESS_PACKAGING) {
      /* already versionless — no-op */
    } else if (current === CLASSIC_PACKAGING) {
      text = text.replace(pkgRe, `$1${VERSIONLESS_PACKAGING}$3`);
      changes.push(`packaging: ${CLASSIC_PACKAGING} -> ${VERSIONLESS_PACKAGING}`);
    } else {
      warnings.push(`<packaging>${current}</packaging> is not ${CLASSIC_PACKAGING}; left unchanged. If this is a Mule app, set it to ${VERSIONLESS_PACKAGING} manually.`);
    }
  }

  // 2) mule-maven-plugin version. Locate its <plugin> block, then bump the version —
  //    whether it is inlined or carried by a ${property}.
  const pluginRe = /<plugin\b[\s\S]*?<\/plugin>/g;
  let pluginBlock = null;
  let pluginStart = -1;
  let pm;
  while ((pm = pluginRe.exec(text)) !== null) {
    if (/<artifactId>\s*mule-maven-plugin\s*<\/artifactId>/.test(pm[0])) {
      pluginBlock = pm[0]; pluginStart = pm.index; break;
    }
  }
  if (!pluginBlock) {
    warnings.push(`No mule-maven-plugin <plugin> block found — ensure a versionless-capable mule-maven-plugin (>= ${VERSIONLESS_PLUGIN_VERSION}) is configured.`);
    return { text, changes, warnings };
  }
  const verMatch = pluginBlock.match(/<version>\s*([^<]*?)\s*<\/version>/);
  if (!verMatch) {
    warnings.push(`mule-maven-plugin has no <version>; set it to ${VERSIONLESS_PLUGIN_VERSION}.`);
    return { text, changes, warnings };
  }
  const verVal = verMatch[1].trim();
  const propRef = verVal.match(/^\$\{([\w.-]+)\}$/);
  if (propRef) {
    // Version comes from a property — update the property definition, not the plugin block.
    const propName = propRef[1];
    const propRe = new RegExp(`(<${escapeRe(propName)}>\\s*)([^<]*?)(\\s*</${escapeRe(propName)}>)`);
    const propMatch = text.match(propRe);
    if (!propMatch) {
      warnings.push(`mule-maven-plugin version is \${${propName}} but that property is not defined in this pom (likely inherited from a parent). Set ${propName} to ${VERSIONLESS_PLUGIN_VERSION} where it is defined.`);
    } else if (propMatch[2].trim() === VERSIONLESS_PLUGIN_VERSION) {
      /* already correct — no-op */
    } else {
      text = text.replace(propRe, `$1${VERSIONLESS_PLUGIN_VERSION}$3`);
      changes.push(`${propName}: ${propMatch[2].trim()} -> ${VERSIONLESS_PLUGIN_VERSION}`);
    }
  } else if (verVal === VERSIONLESS_PLUGIN_VERSION) {
    /* already correct — no-op */
  } else {
    // Inline version — replace it only within the plugin block.
    const newBlock = pluginBlock.replace(/(<version>\s*)([^<]*?)(\s*<\/version>)/, `$1${VERSIONLESS_PLUGIN_VERSION}$3`);
    text = text.slice(0, pluginStart) + newBlock + text.slice(pluginStart + pluginBlock.length);
    changes.push(`mule-maven-plugin version: ${verVal} -> ${VERSIONLESS_PLUGIN_VERSION}`);
  }
  return { text, changes, warnings };
}

// Read the connector artifactIds already declared in an existing project-manifest.json,
// in order (each connector's identity is its Maven `artifactId`, or a legacy `name`).
// Returns { names: string[], parseError: string|null }. A missing file is
// { names: [] , parseError: null }. A malformed/unexpected file returns an empty
// list WITH a parseError set, so the caller can refuse to overwrite rather than
// silently wiping a hand-edited manifest.
function readExistingManifest(manifestPath) {
  if (!existsSync(manifestPath)) return { names: [], parseError: null };
  let raw;
  try { raw = readFileSync(manifestPath, "utf8"); }
  catch (e) { return { names: [], parseError: `could not read: ${e.message}` }; }
  let doc;
  try { doc = JSON.parse(raw); }
  catch (e) { return { names: [], parseError: `invalid JSON: ${e.message}` }; }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.connectors)) {
    return { names: [], parseError: "not a project-manifest.json (missing connectors array)" };
  }
  const names = [];
  for (const entry of doc.connectors) {
    if (!entry || typeof entry !== "object") continue;
    // Current format stores the connector's Maven artifactId in `artifactId`; accept the
    // legacy name-only format (`name`) too so older manifests still merge cleanly.
    const raw = typeof entry.artifactId === "string" && entry.artifactId.trim()
      ? entry.artifactId
      : (typeof entry.name === "string" ? entry.name : "");
    if (raw.trim()) names.push(raw.trim());
  }
  return { names, parseError: null };
}

function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const stage = argv.includes("--stage");
  let projectDir = process.cwd();
  for (const a of argv) if (!a.startsWith("--")) projectDir = resolve(a);
  projectDir = resolve(projectDir);

  // Default: write into the source tree in place (stagingDir === projectDir). With --stage,
  // write into a staged copy under target/versionless-staging/ instead. If the caller
  // already pointed us AT a staging dir, operate in place there (no re-nesting), regardless
  // of the flag.
  const stagingDir = (stage && basename(projectDir) !== STAGING_SUBDIR)
    ? join(projectDir, "target", STAGING_SUBDIR)
    : projectDir;
  const staged = stagingDir !== projectDir;

  const report = {
    projectDir,
    staged,                // true when --stage wrote into a staged copy, false when source was edited in place
    stagingDir: staged ? stagingDir : null,  // the staged copy the versionless pom + manifest are written into (null when editing source in place)
    pomPath: null,
    manifestPath: null,
    connectors: [],        // final, merged manifest connectors ({ groupId, artifactId }): existing + newly added
    existingRetained: [],  // connector names carried over from a pre-existing manifest
    newlyAdded: [],         // connectors migrated on THIS run (detailed), from uncommented pom deps
    declaredButUnused: [],  // CONFIRMED connectors (packaging mule-extension) whose namespace is NOT used in src/main/mule — dropped from the manifest; child-pom ones commented out of the pom, parent-pom ones left in place
    appOrDomainDependencies: [], // deps that are a Mule application/domain packaged as a mule-plugin (packaging mule-application/mule-domain) — NOT connectors: left in place and never written to the manifest
    unclassified: [],       // mule-plugin deps whose packaging could not be read (pom not in local repo) AND whose namespace is not used — left in place, not manifested, reported for manual classification
    manifestExclusion: [],   // runtime-provided modules (e.g. APIkit) commented out of the child pom but intentionally NOT written to the manifest
    skipped: [],
    xmlPrefixes: [],
    pomEdits: [],
    pomVersionlessChanges: [],  // packaging + mule-maven-plugin version edits applied to the child pom
    warnings: [],
    dryRun,
    wrote: false,
    validation: null,      // the validator's verdict and blocker count (summarizeValidation)
    manifestPreview: null, // --dry-run only: the manifest that WOULD be written
  };

  const childPomPath = join(projectDir, "pom.xml");
  if (!existsSync(childPomPath)) {
    report.warnings.push(`No pom.xml found at ${childPomPath} — not a Mule project root.`);
    emit(report, "error", 1);
  }
  report.pomPath = childPomPath;

  // Switchability gate: ALWAYS run the sibling validator first and refuse to switch while it
  // reports blockers (or cannot run). There is NO override — the switch is never performed
  // without the validator running first.
  {
    const validateSh = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "validate-versionless-switch", "scripts", "validate.sh");
    // The validator jar writes its own report at validate.sh's default path (under target/, which is
    // git-ignored and excluded from the staged copy). This script only reads it; it never rewrites or deletes it.
    const rawPath = join(projectDir, "target", `${basename(projectDir)}-versionless-validation-report.json`);
    if (!existsSync(validateSh)) {
      report.validation = summarizeValidation(null, "failed", null);
      report.warnings.push(`Switchability gate cannot run: ${validateSh} not found. Install the full mule-development plugin, then re-run.`);
      emit(report, "validator-failed", 1);
    }
    try { rmSync(rawPath, { force: true }); } catch { /* best effort: avoids reading a stale report from an earlier run */ }
    const r = spawnSync("bash", [validateSh, projectDir], { encoding: "utf8" });
    const code = r.status;
    let raw = null;
    try { raw = JSON.parse(readFileSync(rawPath, "utf8")); } catch { /* no report: validator failed, or the pom is already versionless */ }
    if (code === 0) {
      // An already-versionless pom: the validator prints ALREADY VERSIONLESS and writes no report.
      // The switch below is then a no-op re-run.
      const already = /ALREADY VERSIONLESS/.test(String(r.stdout || ""));
      report.validation = summarizeValidation(raw, already ? "already-versionless" : "passed", rawPath);
      report.alreadyVersionless = already;
    } else {
      const blocked = code === 3;
      report.validation = summarizeValidation(raw, blocked ? "blocked" : "failed", rawPath);
      report.warnings.push(blocked
        ? (raw
          ? `NOT SWITCHABLE: the validator reports ${report.validation.blockerCount} blocker(s) (findings are in the validator report at validation.validatorReport). Nothing was written. Fix the app, then re-run.`
          : `NOT SWITCHABLE: the validator exited 3 (blockers) but wrote no report at ${rawPath}, so the blocker count is unknown. Nothing was written. Run the validate skill to see the findings, fix the app, then re-run.`)
        : `Switchability could not be verified (validator exit ${code}). Nothing was written. ${String(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")} Fix the environment (e.g. install JDK 17+ or restore network access to the public Nexus), then re-run.`);
      emit(report, blocked ? "not-switchable" : "validator-failed", blocked ? 3 : 1);
    }
  }

  const childProject = readPomProject(childPomPath);
  const childProps = extractProperties(childProject);

  if (report.alreadyVersionless) {
    // The validator gate does not run on a versionless pom, so planning or editing here would change
    // files with no gate. Stop: this run writes nothing. A connector added since the switch would
    // otherwise be manifested and commented out of the pom unvalidated.
    // A Mule app/domain packaged as a mule-plugin is left in the pom by design, so it is not "added".
    // A dep whose packaging cannot be read may also be one the switch left in place (unknownPackaging).
    const candidates = collectPluginDeps(childProject, childProps, "child")
      .filter((d) => d.scope !== "test")
      .map((d) => ({ d, kind: classifyDependency(d) }))
      .filter(({ kind }) => kind !== "application" && kind !== "domain");
    if (candidates.length) {
      const list = candidates.map(({ d, kind }) => `${d.groupId}:${d.artifactId}${kind === "unknown" ? " (packaging unknown: may be one the switch left in place)" : ""}`);
      report.warnings.push(`The pom is already versionless but declares ${list.length} uncommented mule-plugin dependenc${list.length === 1 ? "y" : "ies"} that may be new connectors (${list.join(", ")}). Nothing was written: the switch does not re-gate a versionless pom. For a new connector, add it to project-manifest.json by hand and remove it from the pom, or restore the classic pom and re-run the switch.`);
    }
    emit(report, "already-versionless", 0);
  }

  // Walk the local parent chain for inherited deps / properties.
  const ancestors = [];
  let curProject = childProject;
  let curPath = childPomPath;
  const seen = new Set([childPomPath]);
  while (true) {
    const nextPath = findParentPomPath(curProject, curPath);
    if (!nextPath || seen.has(nextPath)) break;
    seen.add(nextPath);
    let nextProject;
    try { nextProject = readPomProject(nextPath); }
    catch (e) { report.warnings.push(`Failed to read parent POM ${nextPath}: ${e.message}`); break; }
    ancestors.push({ project: nextProject, props: extractProperties(nextProject), path: nextPath });
    curProject = nextProject;
    curPath = nextPath;
  }

  // A parent pom that lives OUTSIDE the project root is not copied into the staged tree
  // (we only stage projectDir), so a staged build may fail to resolve it. Warn — the
  // source build is unaffected since we never touch the source tree.
  if (stagingDir !== projectDir) {
    for (const a of ancestors) {
      if (!a.path.startsWith(projectDir + sep)) {
        report.warnings.push(`Parent POM ${a.path} is outside the project root; the staged copy under target/${STAGING_SUBDIR} will not include it and a staged build may fail to resolve it. Make the parent reachable under the project root if you intend to build the staged app.`);
      }
    }
  }

  const mergedProps = {};
  for (let i = ancestors.length - 1; i >= 0; i--) Object.assign(mergedProps, ancestors[i].props);
  Object.assign(mergedProps, childProps);

  // Collect plugin deps: child first, then ancestors (nearest wins on dedupe).
  const raw = [
    ...collectPluginDeps(childProject, mergedProps, "child"),
    ...ancestors.map((a, i) => collectPluginDeps(a.project, mergedProps, i === 0 ? "parent" : "ancestor")).flat(),
  ];
  const byGa = new Map();
  for (const d of raw) {
    const key = `${d.groupId}:${d.artifactId}`;
    if (!byGa.has(key)) byGa.set(key, d);
  }
  // Resolve any still-unresolved versions from local dependencyManagement.
  for (const d of byGa.values()) {
    if (d.versionResolved) continue;
    const managed = findManagedVersion(childProject, childPomPath, d.groupId, d.artifactId, childProps);
    if (managed) { d.version = managed.version; d.versionResolved = true; }
  }

  const xmlPrefixes = collectXmlPrefixes(projectDir);
  report.xmlPrefixes = [...xmlPrefixes].sort();

  // Derive this run's connectors from the pom deps the parser could see (child pom +
  // local parent chain). NOTE: the XML parser strips comments, so connectors already
  // commented out by a previous run are invisible here — that is exactly what makes the
  // switch idempotent. Only the NEW (still-uncommented) connectors surface.
  //
  // CLASSIFY each mule-plugin candidate by its OWN artifact packaging, read from the
  // dependency's .pom in the local Maven repo (authoritative). The consuming pom always
  // declares <classifier>mule-plugin</classifier> for BOTH real connectors and Mule
  // applications/domains published as plugins, so the classifier alone cannot tell them
  // apart. The dependency's own <packaging> can:
  //   - mule-extension          -> a connector
  //   - mule-application/-domain -> a Mule app/domain packaged as a plugin (NOT a connector;
  //                                 consumed via <import>/<flow-ref>, contributes no namespace)
  // When the dependency pom is not resolvable locally the packaging is unknown and we FALL
  // BACK to the XML "used in code" heuristic (its namespace prefix appears in src/main/mule).
  //
  // A connector is migrated to the manifest ONLY when it is also actually used in the app's
  // Mule code (its namespace prefix appears in src/main/mule). A connector that is declared
  // but never referenced is dropped from the manifest; a child-pom one is additionally
  // commented out (it serves no purpose on the versionless runtime). Test-scoped mule-plugins
  // (MUnit tooling) are not application connectors and are skipped, mirroring the plugin.
  const migratedKeys = new Set();  // child-pom GAs to comment out (migrated connectors, unused connectors, excluded modules)
  const unusedKeys = new Set();    // child-pom connector GAs commented out as declared-but-unused (subset of migratedKeys)

  // Migrate a confirmed/assumed connector: record it for the manifest, and (child pom only)
  // mark its dependency to be commented out. Parent-pom deps are left in place (never edited).
  const migrateConnector = (d, name) => {
    report.newlyAdded.push({
      name, groupId: d.groupId, artifactId: d.artifactId, version: d.version || null, resolvedFrom: d.resolvedFrom,
    });
    if (d.resolvedFrom === "child") migratedKeys.add(`${d.groupId}:${d.artifactId}`);
    else report.warnings.push(`${d.groupId}:${d.artifactId} is a connector used in code but declared in a parent POM (${d.resolvedFrom}); added to the manifest, but the dependency is left in place — comment it out in the parent manually if desired.`);
  };

  const runtimeProvided = loadRuntimeProvided();
  if (runtimeProvided.warning) report.warnings.push(runtimeProvided.warning);
  report.runtimeProvidedSource = runtimeProvided.source;
  for (const d of byGa.values()) {
    if (d.scope === "test") {
      report.skipped.push({ groupId: d.groupId, artifactId: d.artifactId, reason: "test-scoped mule-plugin (e.g. MUnit tooling)" });
      continue;
    }
    const ga = `${d.groupId}:${d.artifactId}`;
    if (runtimeProvided.modules.some((m) => m.artifactId === d.artifactId && (!m.groupId || m.groupId === d.groupId))) {
      // Runtime-provided module (e.g. APIkit): comment its dependency out of the child
      // pom like a migrated connector, but keep it OUT of the manifest — the versionless
      // runtime provides it, so recording it as a manifest connector would be wrong.
      report.manifestExclusion.push({ groupId: d.groupId, artifactId: d.artifactId, resolvedFrom: d.resolvedFrom });
      if (d.resolvedFrom === "child") migratedKeys.add(ga);
      else report.warnings.push(`${ga} is excluded from the manifest (runtime-provided) but declared in a parent POM (${d.resolvedFrom}); the dependency is left in place — comment it out in the parent manually if desired.`);
      continue;
    }

    const kind = classifyDependency(d);
    const { name, nameConfirmed } = deriveName(d.artifactId, xmlPrefixes);

    if (kind === "application" || kind === "domain") {
      // Authoritatively NOT a connector: a Mule app/domain packaged as a mule-plugin and
      // consumed via <import>/<flow-ref>. Leave the dependency in place (never comment it
      // out) and keep it out of the manifest.
      report.appOrDomainDependencies.push({ groupId: d.groupId, artifactId: d.artifactId, packaging: `mule-${kind}`, resolvedFrom: d.resolvedFrom });
      report.warnings.push(`${ga} is a Mule ${kind} packaged as a mule-plugin (<packaging>mule-${kind}</packaging>), not a connector; left in place and not written to the manifest.`);
      continue;
    }

    if (kind === "connector") {
      // Authoritatively a connector. Migrate it if used in code; otherwise drop it from the
      // manifest and (child pom only) comment it out as declared-but-unused.
      if (nameConfirmed) {
        migrateConnector(d, name);
      } else {
        report.declaredButUnused.push({ groupId: d.groupId, artifactId: d.artifactId, derivedName: name, resolvedFrom: d.resolvedFrom });
        if (d.resolvedFrom === "child") {
          migratedKeys.add(ga);
          unusedKeys.add(ga);
          report.warnings.push(`${ga} is a connector (<packaging>mule-extension</packaging>) but its namespace is not used in src/main/mule — dropped from the manifest and commented out of the pom. If it IS used, its XML prefix differs from the artifactId; add it to the manifest manually and restore the dependency.`);
        } else {
          report.warnings.push(`${ga} is a connector (<packaging>mule-extension</packaging>) but its namespace is not used in src/main/mule — dropped from the manifest and left in place (parent POMs are not edited).`);
        }
      }
      continue;
    }

    // kind === "unknown": the dependency pom is not in the local Maven repo, so packaging
    // could not be read. Fall back to the XML heuristic.
    if (nameConfirmed) {
      // Its namespace is used in code — treat it as a connector and migrate it.
      migrateConnector(d, name);
    } else {
      // Cannot classify: no local pom AND namespace not used. It may be an unused connector
      // OR a Mule app/domain-as-plugin. Leave it in place (do NOT comment it out) and warn.
      report.unclassified.push({ groupId: d.groupId, artifactId: d.artifactId, derivedName: name, resolvedFrom: d.resolvedFrom });
      report.warnings.push(`${ga} could not be classified: its POM is not in the local Maven repo (${localRepoRoot()}) and its namespace is not used in src/main/mule. Left in place and not manifested. Resolve the project's dependencies (e.g. 'mvn dependency:resolve') and re-run for authoritative classification, or classify it manually.`);
    }
  }

  // MERGE, never overwrite: read the existing manifest and keep its connectors, then
  // append this run's new ones (deduped by name). This preserves connectors that were
  // migrated on earlier runs (whose pom deps are now commented out and thus invisible)
  // and makes re-running a no-op once everything is migrated.
  // Read any existing manifest from the SOURCE tree (so a hand-authored one is retained),
  // but write the merged result into the STAGED tree.
  const sourceManifestPath = join(projectDir, MANIFEST_FILE_NAME);
  const stagedManifestPath = (stagingDir === projectDir)
    ? sourceManifestPath
    : join(stagingDir, MANIFEST_FILE_NAME);
  const stagedPomPath = (stagingDir === projectDir) ? childPomPath : join(stagingDir, "pom.xml");
  report.manifestPath = stagedManifestPath;
  report.pomPath = stagedPomPath;   // the versionless pom deliverable (in the staged tree)
  const existing = readExistingManifest(sourceManifestPath);
  if (existing.parseError) {
    // A same-named file we don't recognise as our manifest — refuse to clobber it.
    report.warnings.push(`Existing ${MANIFEST_FILE_NAME} ${existing.parseError} — refusing to overwrite. Remove or fix it, then re-run.`);
    emit(report, "error", 1);
  }
  report.existingRetained = existing.names;

  // Ordered union, keyed on the Maven artifactId: existing artifactIds first (order
  // preserved), then this run's new ones not already present.
  const seenArtifactIds = new Set(existing.names);
  const mergedArtifactIds = [...existing.names];
  for (const c of report.newlyAdded) {
    if (seenArtifactIds.has(c.artifactId)) continue;
    seenArtifactIds.add(c.artifactId);
    mergedArtifactIds.push(c.artifactId);
  }

  // Connectors are written as { groupId, artifactId }: the artifactId is the connector's
  // Maven artifactId (the same coordinate commented out of the pom), under the fixed
  // versionless connector groupId.
  report.connectors = mergedArtifactIds.map((artifactId) => ({
    groupId: MANIFEST_CONNECTOR_GROUP_ID,
    artifactId,
  }));
  const manifestDoc = {
    version: MANIFEST_VERSION,
    connectors: report.connectors,
  };

  // Comment out the child-pom connector deps, then make the pom itself versionless
  // (packaging + mule-maven-plugin version). Both passes operate on the raw pom text.
  const rawPom = readFileSync(childPomPath, "utf8");
  const excludedChildKeys = new Set(
    report.manifestExclusion.filter((e) => e.resolvedFrom === "child").map((e) => `${e.groupId}:${e.artifactId}`)
  );
  const { text: commentedPom, edits, warnings: pomWarnings } = commentOutDeps(rawPom, migratedKeys, excludedChildKeys, unusedKeys);
  report.pomEdits = edits;
  report.warnings.push(...pomWarnings);
  const { text: newPom, changes: versionlessChanges, warnings: versionlessWarnings } = applyVersionlessPomChanges(commentedPom);
  report.pomVersionlessChanges = versionlessChanges;
  report.warnings.push(...versionlessWarnings);
  const pomChanged = newPom !== rawPom;

  if (dryRun) {
    report.manifestPreview = manifestDoc;
    emit(report, "validated", 0);
  }

  // Materialize a pristine copy of the project into the staging dir (fresh each run, so
  // the staged result is deterministic regardless of a previous run). Exclude target/
  // (build output — and, critically, the staging dir itself, which lives under target/)
  // and .git/. The source tree is never modified.
  if (stagingDir !== projectDir) {
    try {
      // Copy the project tree into the staging dir, EXCLUDING target/ and .git/. We copy
      // each top-level entry individually rather than the whole root: cpSync refuses to
      // copy a directory into a subdirectory of itself (the staging dir lives under
      // target/), and skipping target/ here sidesteps that and avoids recursing into the
      // staging dir itself.
      rmSync(stagingDir, { recursive: true, force: true });
      mkdirSync(stagingDir, { recursive: true });
      const EXCLUDE_TOP = new Set(["target", ".git", "node_modules"]);
      for (const entry of readdirSync(projectDir)) {
        if (EXCLUDE_TOP.has(entry)) continue;
        cpSync(join(projectDir, entry), join(stagingDir, entry), { recursive: true });
      }
    } catch (e) {
      report.warnings.push(`Failed to stage project copy at ${stagingDir}: ${e.message}`);
      emit(report, "error", 1);
    }
  }

  const manifestText = JSON.stringify(manifestDoc, null, 2) + "\n";
  let currentManifestText = null;
  if (existsSync(stagedManifestPath)) {
    try { currentManifestText = readFileSync(stagedManifestPath, "utf8"); } catch { /* rewrite below */ }
  }
  try {
    // Only touch the file when the content actually changes, so a no-op re-run of a
    // fully-migrated project leaves it byte-for-byte untouched.
    if (manifestText !== currentManifestText) writeFileSync(stagedManifestPath, manifestText, "utf8");
  } catch (e) {
    report.warnings.push(`Failed to write ${stagedManifestPath}: ${e.message}`);
    emit(report, "error", 1);
  }
  try {
    // Write the pom when anything changed: connector deps commented out AND/OR the
    // versionless packaging / plugin-version edits. A core-only app has no dep edits
    // but still needs the packaging flip, so this must not gate on edits.length alone.
    // The staged pom starts as a byte-copy of the source pom, so writing only when
    // pomChanged keeps a no-op run's staged pom identical to source.
    if (pomChanged) writeFileSync(stagedPomPath, newPom, "utf8");
  } catch (e) {
    report.warnings.push(`Manifest written, but failed to update ${stagedPomPath}: ${e.message}`);
    emit(report, "error", 1);
  }
  report.wrote = true;
  emit(report, "switched", 0);
}

main();
