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
// dependencies in dependencies and dependencyManagement — at the project level and in
// every <profile> (real apps declare the plugin in deployment profiles such as
// `DeploymentToExchange`). `managed` marks the pluginManagement / dependencyManagement
// sites (see `markEffective`); `profile` is the profile id (null at the project level).
// A block with no <version> is not a
// site (its version is managed at another site, which is reported itself) but is
// recorded in `versionless`, so a plugin whose version is managed somewhere we cannot
// read (a remote parent or BOM) is still known to be present.
// A profile's <id>, or `#<n>` (its 1-based position) when it has none, so two
// id-less profiles stay distinguishable in `sites[].section`.
function profileId(prof, i) {
  return textOf(child(prof, 'id')) || `#${i + 1}`;
}

function sitesIn(project) {
  const sites = [];
  const versionless = [];
  const scopes = [{ node: project, prefix: '', profile: null }];
  children(child(project, 'profiles'), 'profile').forEach((prof, i) => {
    const id = profileId(prof, i);
    scopes.push({ node: prof, prefix: `profiles/${id}/`, profile: id });
  });
  for (const { node, prefix, profile } of scopes) {
    const record = (artifactId, kind, section, managed, block) => {
      const raw = textOf(child(block, 'version'));
      if (raw) sites.push({ artifactId, kind, section: prefix + section, managed, raw, profile });
      else versionless.push({ artifactId, kind, section: prefix + section });
    };
    const build = child(node, 'build');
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
      ['dependencies', false, child(node, 'dependencies')],
      ['dependencyManagement', true, child(child(node, 'dependencyManagement'), 'dependencies')],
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
//
// Profile sites: whether a profile is active (activeByDefault, a -P flag, a property or
// JDK trigger, ...) cannot be told from the poms. Maven injects a pom's ACTIVE profiles
// into that pom's own model before the child inherits from it, so a profile site ranks
// like a project-level site of the same pom, except that it overrides that pom's
// project-level site of the same tier. The always-present (non-profile) sites pick the
// winner as above (it runs whenever no profile overrides it); a profile site is
// possibly effective unless an always-present site strictly outranks it: one of the
// other tier (a plugin/dependency version beats a managed one), or the same tier in a
// NEARER pom. So a child's own version shadows a parent profile's, and a profile
// pluginManagement version is shadowed by any plugin version. A profile site can only
// be shadowed by an always-present site — another profile's may be inactive.
function outranks(a, b) {
  if (a.managed !== b.managed) return !a.managed;
  return a.index < b.index;
}

function markEffective(candidates) {
  const byArtifact = new Map();
  for (const c of candidates) {
    if (!byArtifact.has(c.artifactId)) byArtifact.set(c.artifactId, []);
    byArtifact.get(c.artifactId).push(c);
  }
  for (const group of byArtifact.values()) {
    const always = group.filter((c) => c.profile === null);
    const winner = always.find((c) => !c.managed) || always[0] || null;
    for (const c of group) {
      if (c.profile === null) {
        c.effective = c === winner;
        c.shadowedBy = c.effective ? null : winner.pom;
      } else {
        const by = always.find((a) => outranks(a, c));
        c.effective = !by;
        c.shadowedBy = by ? by.pom : null;
      }
    }
  }
}

// Every value `${name}` can take when Maven builds the app. Properties are merged
// per pom (active profiles over that pom's <properties>) and then inherited, nearer
// pom winning, and are interpolated against the APP's effective model wherever the
// reference sits. So, nearest pom first: each profile value in a pom is possible
// (that profile may be active), and the first pom that declares it at the top level
// ends the walk — its value applies when none of those profiles is active, and every
// pom beyond it is overridden. `owner` is that top-level declaring pom (null when the
// property is declared at no top level locally, e.g. only in profiles or a remote
// parent).
function propertyValues(chain, name) {
  const values = [];
  for (const { project, path } of chain) {
    children(child(project, 'profiles'), 'profile').forEach((prof, i) => {
      const props = extractProperties(prof);
      if (name in props) values.push({ pom: path, profile: profileId(prof, i), raw: props[name] });
    });
    const top = extractProperties(project);
    if (name in top) {
      values.push({ pom: path, profile: null, raw: top[name] });
      return { owner: path, values };
    }
  }
  return { owner: null, values };
}

// Of several possible versions, the one with the lowest major (unparsable / null last):
// a 2.x that any active profile may select is what crashes the build.
function lowestMajor(versions) {
  const known = versions.filter(Boolean);
  if (known.length === 0) return null;
  return known.reduce((a, b) => ((majorOf(b) ?? Infinity) < (majorOf(a) ?? Infinity) ? b : a));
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
 *   (the others carry `shadowedBy`), plus each `<profile>` site (`profile` is its id)
 *   that nothing always-present outranks, since whether a profile is active cannot be
 *   told from the poms. A `${property}` site lists in `propertyProfiles` the profiles
 *   whose value it may take. `munitVersion` / `munitMajor` come from the effective sites
 *   (the lowest major when they disagree). `munitPresent` is true when MUnit is declared
 *   at all — also when its version is managed somewhere unreadable (a remote parent), in
 *   which case `munitVersion` is null.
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
      profile: c.profile,
      pom: c.pom,
      definedIn: definedInLabel(c.index),
      versionExpr: c.raw,
      versionKind: 'literal',
      property: null,
      propertyPom: null,
      propertyProfiles: [],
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
      const { owner, values } = propertyValues(chain, ref[1]);
      site.propertyPom = owner;
      site.propertyProfiles = values.filter((v) => v.profile !== null).map(({ pom, profile }) => ({ pom, profile }));
      site.version = lowestMajor(values.map((v) => resolveValue(v.raw, mergedProps)));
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
        site.reason = `literal <version> in the shared ${definedInLabel(c.index)} pom ${c.pom}${c.profile ? ` (profile ${c.profile})` : ''}; the skill never edits a shared ancestor`;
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
  // decide what runs); the plugin first, else a dependency. Several effective plugin
  // sites (the project level plus profiles) may disagree: the lowest major is reported,
  // because a 2.x in any profile that is active crashes the build.
  const effective = result.sites.filter((s) => s.effective);
  const withVersion = effective.filter((s) => s.version);
  const pool = withVersion.some((s) => s.kind === 'plugin') ? withVersion.filter((s) => s.kind === 'plugin') : withVersion;
  const lowest = (a, b) => ((majorOf(b.version) ?? Infinity) < (majorOf(a.version) ?? Infinity) ? b : a);
  const current = pool.length > 0 ? pool.reduce(lowest) : undefined;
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
 * because the effective site's `${property}` is not declared in its top-level
 * `<properties>` — it lives in an ancestor, a remote parent, or only in profiles (which
 * apply only while active; the swap rewrites the child's own declarations, top level
 * and profiles, itself — `lib/munit-swap.mjs`). Declaring it in the child makes the child's value win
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
