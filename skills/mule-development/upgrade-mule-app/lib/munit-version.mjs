// munit-version.mjs — where does the app declare MUnit, and which version?
//
// Step 3c's baseline build runs on the app's CURRENT versions, but a Maven 3.9.x
// (the required line) cannot run MUnit 2.x: `munit-maven-plugin:2.x:test` dies with
// `NullPointerException: modelCacheFactory cannot be null` (its embedded Aether
// service was built against Maven 3.8). MUnit 3.x runs. So Step 3c swaps the MUnit
// version for the baseline build only (reverted after), which needs to know:
//   - the app's current MUnit version and major (munit-maven-plugin first), and
//   - every site that declares an MUnit version — literal vs `${property}`, and in
//     which pom of the local ancestor chain — and which of them is EFFECTIVE (the one
//     Maven actually uses for that artifact), so the swap can tell whether it can be
//     done from the CHILD pom alone (`scripts/set_munit_version.mjs`).
// Shared by `scripts/detect_current_munit_version.mjs` (reports it),
// `scripts/set_munit_version.mjs` and `scripts/apply_runtime_bump.mjs` (both through
// `lib/munit-swap.mjs`, which needs the ancestor-declared property names).
// Read-only: never mutates a pom.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
// Deliberate lib -> scripts import: reuses the Steps 1-6 POM reader (ancestor walk) rather than duplicating it.
import {
  parseXml,
  projectOf,
  child,
  children,
  textOf,
  extractProperties,
  resolveValue,
  findParentPomPath,
  readPomProject,
  PROP_REF,
} from '../scripts/_pom_utils.mjs';

export const MUNIT_PLUGIN_GROUP = 'com.mulesoft.munit.tools'; // munit-maven-plugin
export const MUNIT_DEP_GROUP = 'com.mulesoft.munit';          // munit-runner / munit-tools
const MUNIT_PLUGIN_ARTIFACT = 'munit-maven-plugin';
const MUNIT_DEP_ARTIFACTS = ['munit-runner', 'munit-tools'];

// Lowest MUnit major whose maven plugin runs on the required Maven 3.9.x line. MUnit 2.x
// (2.3.9 and 2.3.18, the last 2.x, verified) crashes there with
// `NullPointerException: modelCacheFactory cannot be null`; 3.0.0 and 3.x run. MUnit 3.x
// supports Mule >= 4.3, which Step 2a already gates. Fixed compatibility boundary, NOT a
// target version (the latest 3.x+ is resolved live in Step 3c).
export const MUNIT_MIN_MAJOR_FOR_MAVEN_39 = 3;

/** Numeric major of a version string ("2.3.9" -> 2). null if unparsable. */
export function majorOf(v) {
  const m = String(v ?? '').match(/^(\d+)/);
  return m ? Number(m[1]) : null;
}

// Collect every MUnit <version> site in ONE project: the munit-maven-plugin in
// build/plugins and build/pluginManagement/plugins, and the munit-runner / munit-tools
// dependencies in dependencies and dependencyManagement. `managed` marks the
// pluginManagement / dependencyManagement sites (see `markEffective`). A block with no
// <version> is not a site (its version is managed at another site, which is reported
// itself) but is recorded in `versionless`, so a plugin whose version is managed
// somewhere we cannot read (a remote parent or BOM) is still known to be present.
function sitesIn(project) {
  const sites = [];
  const versionless = [];
  const record = (artifactId, kind, section, managed, block) => {
    const raw = textOf(child(block, 'version'));
    if (raw) sites.push({ artifactId, kind, section, managed, raw });
    else versionless.push({ artifactId, kind, section });
  };
  const build = child(project, 'build');
  const pluginSections = [
    ['build/plugins', false, child(build, 'plugins')],
    ['build/pluginManagement', true, child(child(build, 'pluginManagement'), 'plugins')],
  ];
  for (const [section, managed, plugins] of pluginSections) {
    for (const p of children(plugins, 'plugin')) {
      if (textOf(child(p, 'artifactId')) !== MUNIT_PLUGIN_ARTIFACT) continue;
      const gid = textOf(child(p, 'groupId'));
      if (gid && gid !== MUNIT_PLUGIN_GROUP) continue;
      record(MUNIT_PLUGIN_ARTIFACT, 'plugin', section, managed, p);
    }
  }
  const depSections = [
    ['dependencies', false, child(project, 'dependencies')],
    ['dependencyManagement', true, child(child(project, 'dependencyManagement'), 'dependencies')],
  ];
  for (const [section, managed, deps] of depSections) {
    for (const d of children(deps, 'dependency')) {
      const artifactId = textOf(child(d, 'artifactId'));
      if (!MUNIT_DEP_ARTIFACTS.includes(artifactId)) continue;
      const gid = textOf(child(d, 'groupId'));
      if (gid && gid !== MUNIT_DEP_GROUP) continue;
      record(artifactId, 'dependency', section, managed, d);
    }
  }
  return { sites, versionless };
}

// Which declaration does Maven use for each artifact? (Verified against
// `mvn help:effective-pom` on parent/child pairs.) A version on the plugin / dependency
// itself (build/plugins, dependencies) beats one in pluginManagement / dependencyManagement
// — across the WHOLE chain, so an inherited parent build/plugins version beats the child's
// own pluginManagement; within a tier the nearest pom (the chain is nearest-first) wins.
// Every other site is shadowed: it does not decide the version that runs, so it neither
// needs swapping nor blocks a swap. `candidates` are in chain order, nearest first.
function markEffective(candidates) {
  const byArtifact = new Map();
  for (const c of candidates) {
    if (!byArtifact.has(c.artifactId)) byArtifact.set(c.artifactId, []);
    byArtifact.get(c.artifactId).push(c);
  }
  for (const group of byArtifact.values()) {
    const winner = group.find((c) => !c.managed) || group[0];
    for (const c of group) {
      c.effective = c === winner;
      c.shadowedBy = c.effective ? null : winner.pom;
    }
  }
}

function definedInLabel(index) {
  return index === 0 ? 'child' : index === 1 ? 'parent' : 'ancestor';
}

/**
 * Read the app's MUnit declarations (child pom, then the local parent chain).
 *
 * @param {string} projectDir App root.
 * @returns {{
 *   chain: string[], munitVersion: string|null, munitMajor: number|null,
 *   munitDefinedIn: string|null, munitPresent: boolean, needsMunitBump: boolean,
 *   swappable: boolean, sites: Array<object>, errors: string[], warnings: string[],
 *   notes: string[]
 * }}
 *   `sites[]` lists every declaration; `effective` marks the one Maven uses per artifact
 *   (the others carry `shadowedBy`). `munitVersion` / `munitMajor` come from the effective
 *   sites. `munitPresent` is true when MUnit is declared at all — also when its version is
 *   managed somewhere unreadable (a remote parent), in which case `munitVersion` is null.
 *   `swappable` is true when every EFFECTIVE site can be switched to another version by
 *   editing the CHILD pom alone: a literal in the child, or a whole-string `${property}`
 *   (declared in the child, or in an ancestor — the swap then declares an overriding
 *   property in the child; Maven's nearest-wins makes it effective without touching the
 *   shared ancestor). An effective literal in an ancestor pom, or a composite `${a}.${b}`
 *   expression, is not swappable. A shadowed ancestor literal does not matter.
 */
export function collectMunitSites(projectDir) {
  const result = {
    chain: [],
    munitVersion: null,
    munitMajor: null,
    munitDefinedIn: null,
    munitPresent: false,
    needsMunitBump: false,
    swappable: false,
    sites: [],
    errors: [],
    warnings: [],
    notes: [],
  };

  const childPomPath = join(projectDir, 'pom.xml');
  if (!existsSync(childPomPath)) {
    result.errors.push(`No pom.xml found at ${childPomPath}. Run from the Mule application root.`);
    return result;
  }
  let childProject;
  try {
    childProject = projectOf(parseXml(readFileSync(childPomPath, 'utf8')));
  } catch (e) {
    result.errors.push(`Failed to read ${childPomPath}: ${e.message}`);
    return result;
  }

  // Parent chain (nearest first) and a merged property table (nearer wins) so a
  // ${munit.version} declared on any ancestor resolves.
  const chain = [{ project: childProject, path: childPomPath }];
  const seen = new Set([childPomPath]);
  let cur = childProject;
  let curPath = childPomPath;
  while (true) {
    const nextPath = findParentPomPath(cur, curPath);
    if (!nextPath || seen.has(nextPath)) break;
    seen.add(nextPath);
    let nextProject;
    try {
      nextProject = readPomProject(nextPath);
    } catch (e) {
      result.warnings.push(`Failed to read parent POM ${nextPath}: ${e.message}`);
      break;
    }
    chain.push({ project: nextProject, path: nextPath });
    cur = nextProject;
    curPath = nextPath;
  }
  result.chain = chain.map((c) => c.path);
  const mergedProps = {};
  for (let i = chain.length - 1; i >= 0; i--) Object.assign(mergedProps, extractProperties(chain[i].project));

  // Every site, nearest pom first, then which one is effective per artifact.
  const candidates = [];
  const versionless = [];
  chain.forEach(({ project, path }, index) => {
    const found = sitesIn(project);
    versionless.push(...found.versionless);
    for (const s of found.sites) candidates.push({ ...s, pom: path, index });
  });
  markEffective(candidates);

  for (const c of candidates) {
    const site = {
      artifactId: c.artifactId,
      kind: c.kind,
      section: c.section,
      pom: c.pom,
      definedIn: definedInLabel(c.index),
      versionExpr: c.raw,
      versionKind: 'literal',
      property: null,
      propertyPom: null,
      version: null,
      effective: c.effective,
      shadowedBy: c.shadowedBy,
      swappable: true,
      reason: null,
    };
    const ref = PROP_REF.exec(c.raw);
    if (ref) {
      site.versionKind = 'property';
      site.property = ref[1];
      // Nearest pom in the chain that declares the property.
      const owner = chain.find((p) => ref[1] in extractProperties(p.project));
      site.propertyPom = owner ? owner.path : null;
      site.version = resolveValue(c.raw, mergedProps);
    } else if (c.raw.includes('${')) {
      site.versionKind = 'composite';
      site.version = resolveValue(c.raw, mergedProps);
      if (site.effective) {
        site.swappable = false;
        site.reason = `version "${c.raw}" is a composite property expression; it cannot be switched by overriding one property`;
      }
    } else {
      site.version = c.raw;
      if (site.effective && c.index > 0) {
        site.swappable = false;
        site.reason = `literal <version> in the shared ${definedInLabel(c.index)} pom ${c.pom}; the skill never edits a shared ancestor`;
      }
    }
    result.sites.push(site);
  }

  result.munitPresent = result.sites.length > 0 || versionless.length > 0;
  if (!result.munitPresent) {
    result.notes.push('No MUnit declared in the pom.xml or its local parent chain — nothing to swap for the baseline.');
    return result;
  }

  // The current MUnit: the munit-maven-plugin decides whether the baseline can run on
  // Maven 3.9.x. Only effective sites count (a shadowed ancestor declaration does not
  // decide what runs); the plugin first, else a dependency.
  const effective = result.sites.filter((s) => s.effective);
  const withVersion = effective.filter((s) => s.version);
  const current = withVersion.find((s) => s.kind === 'plugin') || withVersion[0];
  result.swappable = effective.length > 0 && effective.every((s) => s.swappable);

  if (!current) {
    // MUnit is declared but no version resolves from the local poms: the plugin's
    // version is managed by a remote parent / BOM, or a ${prop} is declared in one.
    result.warnings.push(
      'MUnit is declared, but its version cannot be resolved from the local poms ' +
      '(managed by a remote parent or BOM, or a property declared there). Cannot tell whether an MUnit ' +
      "swap is needed for the baseline; the baseline builds as-is, and if it fails with " +
      "'modelCacheFactory cannot be null' in munit-maven-plugin:2.x, MUnit is 2.x (see SKILL.md Step 3c)."
    );
    return result;
  }
  result.munitVersion = current.version;
  result.munitDefinedIn = current.pom;
  result.munitMajor = majorOf(current.version);

  if (result.munitMajor !== null && result.munitMajor < MUNIT_MIN_MAJOR_FOR_MAVEN_39) {
    result.needsMunitBump = true;
    result.notes.push(
      `Current MUnit ${current.version} is on the 2.x line and cannot run on Maven 3.9.x ` +
      `(munit-maven-plugin fails with "NullPointerException: modelCacheFactory cannot be null"). ` +
      `Step 3c runs the baseline tests on the latest MUnit (resolved live from Maven metadata) — ` +
      `for the baseline build only, not persisted.`
    );
    if (!result.swappable) {
      result.notes.push(
        'Not every MUnit version site can be switched from the app pom alone (' +
        effective.filter((s) => !s.swappable).map((s) => s.reason).join('; ') +
        '). Step 3c falls back to a packaging-only baseline (-DskipTests).'
      );
    }
  } else {
    result.notes.push(
      `Current MUnit ${current.version} is 3.x or later — compatible with Maven 3.9.x. ` +
      'Baseline builds as-is; no MUnit swap needed.'
    );
  }
  return result;
}

/**
 * Names of the properties an MUnit version switch must DECLARE in the app (child) pom
 * because the effective site's `${property}` is not declared there — it lives in an
 * ancestor (or a remote parent). Declaring it in the child makes the child's value win
 * (Maven nearest-wins) without writing the shared ancestor.
 *
 * @param {ReturnType<typeof collectMunitSites>} found
 * @returns {string[]}
 */
export function ancestorMunitProperties(found) {
  return [...new Set(found.sites
    .filter((s) => s.effective && s.versionKind === 'property' && s.propertyPom !== found.chain[0])
    .map((s) => s.property))];
}
