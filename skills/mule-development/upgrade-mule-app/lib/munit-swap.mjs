// munit-swap.mjs — switch the app's MUnit version, child pom only.
//
// One writer for both callers that change the MUnit version of the app:
//   - `scripts/set_munit_version.mjs`   Step 3c, the throwaway baseline swap (to MUnit 3.x), and
//   - `scripts/apply_runtime_bump.mjs`  Step 14, the real bump to the latest MUnit.
// A parent pom may own the MUnit version through a `${property}` it declares (or a remote
// parent does). Writing it there would change every app sharing that parent, so the property
// is declared in the app pom instead — Maven's nearest definition wins — and both callers
// must do that, or a baseline that passes on the override is followed by a real upgrade
// that quietly leaves the parent's old MUnit in effect.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { editMunitVersion, insertPropertyOverrides, replaceElement } from './pom-edit.mjs';
import { collectMunitSites, ancestorMunitProperties } from './munit-version.mjs';

/**
 * Set every MUnit version site of the app to `version`, writing only `<projectDir>/pom.xml`:
 * the literals and properties it declares (`editMunitVersion`), plus an overriding property
 * for each `${property}` that only an ancestor declares. An effective site that cannot be
 * switched from the app pom (a literal in an ancestor pom, a composite expression) is not
 * touched: it is reported as a `warn` entry.
 *
 * @param {string} projectDir App root.
 * @param {string|null} version New MUnit version; null/empty logs a warn and changes nothing.
 * @param {Array<object>} log Mutated with status entries.
 * @param {ReturnType<typeof collectMunitSites>} [found] Result of `collectMunitSites(projectDir)`, if already read.
 * @returns {ReturnType<typeof collectMunitSites>}
 */
export function applyMunitVersion(projectDir, version, log, found = collectMunitSites(projectDir)) {
  const pomPath = join(projectDir, 'pom.xml');
  editMunitVersion(pomPath, version, log);
  if (!version || found.errors.length > 0) return found;
  rewriteChildDeclarations(pomPath, found, version, log);
  const names = ancestorMunitProperties(found);
  if (names.length > 0) insertPropertyOverrides(pomPath, names, version, log);
  for (const s of found.sites.filter((x) => x.effective && !x.swappable)) {
    log.push({ file: s.pom, status: 'warn', reason: `${s.artifactId} not changed: ${s.reason}` });
  }
  return found;
}

// `editMunitVersion` follows only the `${prop}` references in the app pom's own text,
// but Maven interpolates a reference in an ANCESTOR pom against the app's properties
// too: a parent plugin on `${mmp.v}` runs whatever `mmp.v` the app pom declares, at its
// top level or in a profile. So every property an effective site references is
// rewritten wherever the app pom declares it (top level and every profile; replaceElement
// is comment-safe and leaves a value already at `version` alone). A property the app
// pom declares only in a profile, or not at all, also gets a top-level override from
// `ancestorMunitProperties` — the two together cover the profile active and inactive.
function rewriteChildDeclarations(pomPath, found, version, log) {
  const names = [...new Set(found.sites
    .filter((s) => s.effective && s.versionKind === 'property')
    .map((s) => s.property))];
  if (names.length === 0) return;
  let text;
  try {
    text = readFileSync(pomPath, 'utf8');
  } catch {
    return; // editMunitVersion has already logged the missing pom
  }
  const changes = [];
  for (const name of names) {
    const r = replaceElement(text, name, version);
    if (r.changed) {
      text = r.text;
      changes.push(`${name}=${version} (property referenced by an effective MUnit site)`);
    }
  }
  if (changes.length === 0) return;
  writeFileSync(pomPath, text);
  log.push({ file: pomPath, status: 'applied', changes });
}
