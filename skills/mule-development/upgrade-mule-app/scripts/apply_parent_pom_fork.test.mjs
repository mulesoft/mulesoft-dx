// Run: node --test skills/mule-development/upgrade-mule-app/scripts/apply_parent_pom_fork.test.mjs
//
// End-to-end coverage for the shared-parent upgrade path (SKILL.md Step 12 mode
// question, Step 14 edit phase, Step 18 verify phase, rollback), W-24731676. Fork
// mode copies the ancestors into <app>/parent-fork/ and never writes the shared
// originals; direct mode edits them in place. Every test builds a throwaway POM tree
// in a temp dir, produces tmp/connectors.json with the REAL extract_connectors.mjs
// (so the provenance shape is not hand-faked), writes tmp/target-connectors.json by
// hand (the Exchange lookup is the only part that needs the network), then runs the
// real apply_parent_pom_fork.mjs via spawnSync. Offline: no Maven, CLI, or network.
//
// Assertions state the behavior the skill's own docs promise (SKILL.md Steps 12/14/18
// and the script header), not whatever the script happens to do today.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const FORK = join(SCRIPTS, 'apply_parent_pom_fork.mjs');
const EXTRACT = join(SCRIPTS, 'extract_connectors.mjs');

// ---- fixture builders --------------------------------------------------------

const MULE_GROUP = 'org.mule.connectors';

/** A mule-plugin <dependency>. version omitted => version-less (managed elsewhere). */
function dep(artifactId, version) {
  return `    <dependency>
      <groupId>${MULE_GROUP}</groupId>
      <artifactId>${artifactId}</artifactId>${version ? `\n      <version>${version}</version>` : ''}
      <classifier>mule-plugin</classifier>
    </dependency>`;
}

/**
 * Minimal POM. `version: null` omits the project <version> (inherits from parent).
 * `deps` / `managed` are arrays of pre-rendered <dependency> blocks.
 */
function pom({ groupId = 'com.acme', artifactId, version = '1.0.0', packaging, parent, props, deps, managed }) {
  const parentXml = parent
    ? `  <parent>
    <groupId>${parent.groupId ?? 'com.acme'}</groupId>
    <artifactId>${parent.artifactId}</artifactId>
    <version>${parent.version}</version>${parent.relativePath !== undefined ? `\n    <relativePath>${parent.relativePath}</relativePath>` : ''}
  </parent>
`
    : '';
  const propsXml = props
    ? `  <properties>\n${Object.entries(props).map(([k, v]) => `    <${k}>${v}</${k}>`).join('\n')}\n  </properties>\n`
    : '';
  const managedXml = managed ? `  <dependencyManagement>\n    <dependencies>\n${managed.join('\n')}\n    </dependencies>\n  </dependencyManagement>\n` : '';
  const depsXml = deps ? `  <dependencies>\n${deps.join('\n')}\n  </dependencies>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
${parentXml}  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
${version === null ? '' : `  <version>${version}</version>\n`}${packaging ? `  <packaging>${packaging}</packaging>\n` : ''}${propsXml}${managedXml}${depsXml}</project>
`;
}

function withWorkspace(fn) {
  const root = mkdtempSync(join(tmpdir(), 'parent-fork-'));
  const ws = {
    root,
    path: (...p) => join(root, ...p),
    write(rel, content) {
      const full = join(root, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
      return full;
    },
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
  };
  try { return fn(ws); } finally { rmSync(root, { recursive: true, force: true }); }
}

/** Version text of the project-level <version> (first <version> after </parent>/modelVersion). */
function ownVersion(xml) {
  // Only the project-level header: stop before any section that can hold dependency <version>s.
  const header = xml.replace(/<parent>[\s\S]*?<\/parent>/, '').split(/<(?:properties|dependencyManagement|dependencies|build|profiles)>/)[0];
  return (header.match(/<version>([^<]*)<\/version>/) || [])[1] ?? null;
}
function parentVersion(xml) {
  return (xml.match(/<parent>[\s\S]*?<version>([^<]*)<\/version>[\s\S]*?<\/parent>/) || [])[1] ?? null;
}
function depVersion(xml, artifactId) {
  const re = new RegExp(`<artifactId>${artifactId}</artifactId>\\s*<version>([^<]*)</version>`);
  return (xml.match(re) || [])[1] ?? null;
}

/** Run Step 5 (real extract) + hand-written Step 6 targets, e.g. { http: '1.10.0' }. */
function prepare(appDirAbs, targets) {
  const r = spawnSync(process.execPath, [EXTRACT, appDirAbs], { encoding: 'utf8' });
  assert.equal(r.status, 0, `extract_connectors failed: ${r.stderr}`);
  const connectors = JSON.parse(readFileSync(join(appDirAbs, 'tmp', 'connectors.json'), 'utf8')).connectors;
  writeFileSync(
    join(appDirAbs, 'tmp', 'target-connectors.json'),
    JSON.stringify({
      connectors: connectors
        .filter((c) => targets[c.nick])
        .map((c) => ({ nick: c.nick, groupId: c.groupId, artifactId: c.artifactId, currentVersion: c.version, targetVersion: targets[c.nick] })),
    }),
  );
  return connectors;
}

/** Run the real script. Result file name follows the phase / dry-run flags. */
function fork(appDirAbs, ...args) {
  const r = spawnSync(process.execPath, [FORK, appDirAbs, ...args], { encoding: 'utf8' });
  const phase = (args.find((a) => a.startsWith('--phase=')) || '--phase=edit').slice('--phase='.length);
  const resultFile = join(appDirAbs, 'tmp', `parent-pom-${phase}${args.includes('--dry-run') ? '-dryrun' : ''}.json`);
  const json = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : null;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const F = '--mode=fork';
const D = '--mode=direct';

/** <relativePath> text of the <parent> block (null when absent). */
function parentRelPath(xml) {
  return (xml.match(/<parent>[\s\S]*?<relativePath>([^<]*)<\/relativePath>[\s\S]*?<\/parent>/) || [])[1] ?? null;
}
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** { relPath: content } of every file under dir (recursive) — to assert byte-identity / idempotency. */
function treeOf(dir, base = dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, treeOf(full, base));
    else out[relative(base, full)] = readFileSync(full, 'utf8');
  }
  return out;
}

const rel = (p) => p; // readability marker for relativePath literals

// Direct-mode snapshots: tmp/pom-backups/<sha256(absolute POM path)>.pom + manifest.json
// ({ <snapshot name>: { pomPath, editedSha256 } }).
const snapName = (pomPath) => `${sha(pomPath)}.pom`;
const backupsDir = (app) => join(app, 'tmp', 'pom-backups');
const manifestOf = (app) => JSON.parse(readFileSync(join(backupsDir(app), 'manifest.json'), 'utf8'));
/** Plant a snapshot of `target` (any path) the way the edit phase would, optionally with a manifest entry. */
function plantSnapshot(app, target, { entry = true, name = snapName(target) } = {}) {
  mkdirSync(backupsDir(app), { recursive: true });
  writeFileSync(join(backupsDir(app), name), 'PLANTED');
  if (entry) {
    const file = join(backupsDir(app), 'manifest.json');
    const m = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    // editedSha256 = the target's live hash, so the hash guard would let the restore through: only the chain/.xml guard can stop it.
    m[name] = { pomPath: target, editedSha256: existsSync(target) ? sha(readFileSync(target, 'utf8')) : sha('PLANTED') };
    writeFileSync(file, JSON.stringify(m));
  }
  return name;
}

/** Standard single-parent layout: ws/common-parent + ws/apps/<name>. */
function singleParent(ws, { parentVersion: pv = '1.0.0', managed = [dep('mule-http-connector', '1.9.0')], props, parentExtra } = {}) {
  ws.write('common-parent/pom.xml', pom({ artifactId: 'common-parent', version: pv, packaging: 'pom', props, managed, ...parentExtra }));
  const addApp = (name, deps = [dep('mule-http-connector')]) => {
    ws.write(`apps/${name}/pom.xml`, pom({
      artifactId: name, packaging: 'mule-application',
      parent: { artifactId: 'common-parent', version: pv, relativePath: rel('../../common-parent/pom.xml') },
      deps,
    }));
    return ws.path('apps', name);
  };
  return { addApp };
}


// ---- layouts -----------------------------------------------------------------

/** app -> mid-parent(2.0.0) -> root-parent(1.0.0). `owners` picks which POMs manage the connector. */
function threeLevel(ws, { owners = ['mid'], midVersion = '2.0.0' } = {}) {
  ws.write('root-parent/pom.xml', pom({
    artifactId: 'root-parent', version: '1.0.0', packaging: 'pom',
    managed: owners.includes('root') ? [dep('mule-http-connector', '1.9.0')] : undefined,
  }));
  ws.write('mid-parent/pom.xml', pom({
    artifactId: 'mid-parent', version: midVersion, packaging: 'pom',
    parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: '../root-parent/pom.xml' },
    managed: owners.includes('mid') ? [dep('mule-http-connector', '1.9.0')] : undefined,
  }));
  ws.write('apps/appA/pom.xml', pom({
    artifactId: 'appA', packaging: 'mule-application',
    parent: { artifactId: 'mid-parent', version: midVersion ?? '1.0.0', relativePath: '../../mid-parent/pom.xml' },
    deps: [dep('mule-http-connector')],
  }));
  return ws.path('apps/appA');
}

/** app -> c-parent(3.0.0) -> b-parent(2.0.0) -> a-parent(1.0.0); the connector is managed in b-parent. */
function fourLevel(ws) {
  ws.write('a-parent/pom.xml', pom({ artifactId: 'a-parent', version: '1.0.0', packaging: 'pom' }));
  ws.write('deep/b-parent/pom.xml', pom({
    artifactId: 'b-parent', version: '2.0.0', packaging: 'pom',
    parent: { artifactId: 'a-parent', version: '1.0.0', relativePath: '../../a-parent/pom.xml' },
    managed: [dep('mule-http-connector', '1.9.0')],
  }));
  ws.write('c-parent/pom.xml', pom({
    artifactId: 'c-parent', version: '3.0.0', packaging: 'pom',
    parent: { artifactId: 'b-parent', version: '2.0.0', relativePath: '../deep/b-parent/pom.xml' },
  }));
  ws.write('apps/appA/pom.xml', pom({
    artifactId: 'appA', packaging: 'mule-application',
    parent: { artifactId: 'c-parent', version: '3.0.0', relativePath: '../../c-parent/pom.xml' },
    deps: [dep('mule-http-connector')],
  }));
  return ws.path('apps/appA');
}

/** <http.version> is defined in the GRANDPARENT; the dependency is managed in the parent. */
function propertyInGrandparent(ws) {
  ws.write('root-parent/pom.xml', pom({ artifactId: 'root-parent', version: '1.0.0', packaging: 'pom', props: { 'http.version': '1.9.0' } }));
  ws.write('common-parent/pom.xml', pom({
    artifactId: 'common-parent', version: '2.0.0', packaging: 'pom',
    parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: '../root-parent/pom.xml' },
    managed: [dep('mule-http-connector', '${http.version}')],
  }));
  ws.write('apps/appA/pom.xml', pom({
    artifactId: 'appA', packaging: 'mule-application',
    parent: { artifactId: 'common-parent', version: '2.0.0', relativePath: '../../common-parent/pom.xml' },
    deps: [dep('mule-http-connector')],
  }));
  return ws.path('apps/appA');
}

/** common-parent has NO own <version> (inherits root-parent's). */
function parentInheritsVersion(ws) {
  ws.write('root-parent/pom.xml', pom({ artifactId: 'root-parent', version: '1.0.0', packaging: 'pom' }));
  ws.write('common-parent/pom.xml', pom({
    artifactId: 'common-parent', version: null, packaging: 'pom',
    parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: '../root-parent/pom.xml' },
    managed: [dep('mule-http-connector', '1.9.0')],
  }));
  ws.write('apps/appA/pom.xml', pom({
    artifactId: 'appA', packaging: 'mule-application',
    parent: { artifactId: 'common-parent', version: '1.0.0', relativePath: '../../common-parent/pom.xml' },
    deps: [dep('mule-http-connector')],
  }));
  return ws.path('apps/appA');
}

/** The version the app resolves for http, read by re-running the REAL extractor. */
function resolvedHttp(app) {
  const r = spawnSync(process.execPath, [EXTRACT, app], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(readFileSync(join(app, 'tmp', 'connectors.json'), 'utf8')).connectors.find((c) => c.nick === 'http')?.version;
}

// ---- 1. fork mode: one-parent chain -------------------------------------------

test('fork mode: shared parent is byte-identical, copy lives under parent-fork/, app resolves the new connector through it', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore, 'the shared parent must never be written in fork mode');
    const copy = ws.read('apps/appA/parent-fork/common-parent/pom.xml');
    assert.equal(depVersion(copy, 'mule-http-connector'), '1.10.0');
    assert.equal(ownVersion(copy), '1.0.0-fork');
    const appPom = ws.read('apps/appA/pom.xml');
    assert.equal(parentVersion(appPom), '1.0.0-fork');
    assert.equal(parentRelPath(appPom), 'parent-fork/common-parent/pom.xml');
    assert.equal(r.json.verify.ok, true);
    assert.equal(r.json.mode, 'fork');
    assert.equal(r.json.originals.length, 1);
    assert.equal(r.json.originals[0].sha256, sha(parentBefore));
    assert.deepEqual(Object.keys(treeOf(ws.path('apps/appA/parent-fork'))), ['common-parent/pom.xml'], 'only pom.xml is copied');
    assert.ok(r.json.warnings.some((w) => /sibling files/.test(w)), 'sibling-files warning');
    // The app really resolves the new version through the copy.
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('fork mode: ${property}-driven connector version edits the property in the COPY only', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { managed: [dep('mule-http-connector', '${http.version}')], props: { 'http.version': '1.9.0' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.match(ws.read('apps/appA/parent-fork/common-parent/pom.xml'), /<http\.version>1\.10\.0<\/http\.version>/);
  });
});

test('fork mode: connector declared in the parent but unused by the app only warns and is left unchanged in the copy', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { managed: [dep('mule-http-connector', '1.9.0'), dep('mule-db-connector', '1.14.0')] });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(depVersion(ws.read('apps/appA/parent-fork/common-parent/pom.xml'), 'mule-db-connector'), '1.14.0');
    assert.ok(r.json.warnings.some((w) => /mule-db-connector/.test(w)), 'expected an app-unused warning');
  });
});

test('fork mode: parent already at the target connector version -> nothing to do, nothing forked (exit 0)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { managed: [dep('mule-http-connector', '1.10.0')] });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = [ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')];
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')], before);
    assert.equal(existsSync(ws.path('apps/appA/parent-fork')), false);
    assert.deepEqual(r.json.owners, []);
  });
});

test('fork mode: default ../pom.xml parent (no <relativePath>) is detected, copied and the app repointed with an explicit relativePath', () => {
  withWorkspace((ws) => {
    ws.write('pom.xml', pom({ artifactId: 'common-parent', version: '1.0.0', packaging: 'pom', managed: [dep('mule-http-connector', '1.9.0')] }));
    ws.write('appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application',
      parent: { artifactId: 'common-parent', version: '1.0.0' },
      deps: [dep('mule-http-connector')],
    }));
    const app = ws.path('appA');
    prepare(app, { http: '1.10.0' });
    const before = ws.read('pom.xml');
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('pom.xml'), before);
    assert.equal(parentRelPath(ws.read('appA/pom.xml')), 'parent-fork/common-parent/pom.xml');
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('fork mode: aggregator parent with <modules> -> the copy drops <modules>, the original and siblings are untouched', () => {
  withWorkspace((ws) => {
    const aggregator = pom({ artifactId: 'common-parent', version: '1.0.0', packaging: 'pom', managed: [dep('mule-http-connector', '1.9.0')] })
      .replace('</project>', '  <modules>\n    <module>appA</module>\n    <module>appB</module>\n  </modules>\n</project>');
    ws.write('pom.xml', aggregator);
    for (const n of ['appA', 'appB']) {
      ws.write(`${n}/pom.xml`, pom({
        artifactId: n, packaging: 'mule-application',
        parent: { artifactId: 'common-parent', version: '1.0.0' },
        deps: [dep('mule-http-connector')],
      }));
    }
    const app = ws.path('appA');
    prepare(app, { http: '1.10.0' });
    const appB = ws.read('appB/pom.xml');
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('pom.xml'), aggregator);
    assert.equal(ws.read('appB/pom.xml'), appB, 'reactor sibling is not touched (it keeps the shared parent)');
    const copy = ws.read('appA/parent-fork/common-parent/pom.xml');
    assert.doesNotMatch(copy, /<modules>/);
    assert.doesNotMatch(copy, /<module>/);
  });
});

test('fork mode: a basedir reference in a copied POM is named in a warning', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { props: { 'shared.dir': '${project.basedir}/config' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.json.warnings.some((w) => /sibling files/.test(w) && /common-parent/.test(w) && /seen in/.test(w)), r.json.warnings.join('\n'));
  });
});

// ---- 2. version qualifier rules ----------------------------------------------

test('version qualifier: 1.0.0 -> 1.0.0-fork; -SNAPSHOT is kept (1.0.0-SNAPSHOT-fork)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { parentVersion: '1.0.0-SNAPSHOT' });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ownVersion(ws.read('apps/appA/parent-fork/common-parent/pom.xml')), '1.0.0-SNAPSHOT-fork');
    assert.equal(parentVersion(ws.read('apps/appA/pom.xml')), '1.0.0-SNAPSHOT-fork');
  });
});

test('version qualifier: a parent with no own <version> gets an explicit <inherited>-fork; its <parent> stays on the original above', () => {
  withWorkspace((ws) => {
    const app = parentInheritsVersion(ws);
    prepare(app, { http: '1.10.0' });
    const before = { root: ws.read('root-parent/pom.xml'), common: ws.read('common-parent/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('root-parent/pom.xml'), before.root);
    assert.equal(ws.read('common-parent/pom.xml'), before.common);
    const copyPath = ws.path('apps/appA/parent-fork/common-parent/pom.xml');
    const copy = readFileSync(copyPath, 'utf8');
    assert.equal(ownVersion(copy), '1.0.0-fork', 'explicit version declared on the copy');
    assert.equal(parentVersion(copy), '1.0.0', 'topmost copy keeps its original <parent> version');
    assert.equal(parentRelPath(copy), relative(dirname(copyPath), ws.path('root-parent/pom.xml')));
    assert.equal(parentVersion(ws.read('apps/appA/pom.xml')), '1.0.0-fork');
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

// ---- 3. chain shapes ---------------------------------------------------------

test('chain of 2 (app -> mid -> root), owner is MID: only mid is copied, its <parent> keeps pointing at the original root with a recomputed relativePath', () => {
  withWorkspace((ws) => {
    const app = threeLevel(ws, { owners: ['mid'] });
    prepare(app, { http: '1.10.0' });
    const before = { root: ws.read('root-parent/pom.xml'), mid: ws.read('mid-parent/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('root-parent/pom.xml'), ws.read('mid-parent/pom.xml')], [before.root, before.mid]);
    assert.deepEqual(Object.keys(treeOf(ws.path('apps/appA/parent-fork'))), ['mid-parent/pom.xml'], 'root is above the topmost owner: not copied');
    const midCopyPath = ws.path('apps/appA/parent-fork/mid-parent/pom.xml');
    const mid = readFileSync(midCopyPath, 'utf8');
    assert.equal(ownVersion(mid), '2.0.0-fork');
    assert.equal(parentVersion(mid), '1.0.0');
    assert.equal(parentRelPath(mid), relative(dirname(midCopyPath), ws.path('root-parent/pom.xml')));
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('chain of 2, owner is ROOT and mid owns nothing: both are copied, mid copy -> root copy', () => {
  withWorkspace((ws) => {
    const app = threeLevel(ws, { owners: ['root'] });
    prepare(app, { http: '1.10.0' });
    const before = { root: ws.read('root-parent/pom.xml'), mid: ws.read('mid-parent/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('root-parent/pom.xml'), ws.read('mid-parent/pom.xml')], [before.root, before.mid]);
    assert.deepEqual(Object.keys(treeOf(ws.path('apps/appA/parent-fork'))).sort(), ['mid-parent/pom.xml', 'root-parent/pom.xml']);
    const mid = ws.read('apps/appA/parent-fork/mid-parent/pom.xml');
    const root = ws.read('apps/appA/parent-fork/root-parent/pom.xml');
    assert.equal(ownVersion(mid), '2.0.0-fork');
    assert.equal(ownVersion(root), '1.0.0-fork');
    assert.equal(parentVersion(mid), '1.0.0-fork', 'mid copy points at the root copy');
    assert.equal(parentRelPath(mid), '../root-parent/pom.xml');
    assert.equal(depVersion(root, 'mule-http-connector'), '1.10.0');
    assert.equal(parentVersion(ws.read('apps/appA/pom.xml')), '2.0.0-fork');
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('chain of 2, owner at root AND mid (different connectors): both copies carry their own edit', () => {
  withWorkspace((ws) => {
    ws.write('root-parent/pom.xml', pom({ artifactId: 'root-parent', version: '1.0.0', packaging: 'pom', managed: [dep('mule-http-connector', '1.9.0')] }));
    ws.write('mid-parent/pom.xml', pom({
      artifactId: 'mid-parent', version: '2.0.0', packaging: 'pom',
      parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: '../root-parent/pom.xml' },
      managed: [dep('mule-sockets-connector', '1.2.0')],
    }));
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application',
      parent: { artifactId: 'mid-parent', version: '2.0.0', relativePath: '../../mid-parent/pom.xml' },
      deps: [dep('mule-http-connector'), dep('mule-sockets-connector')],
    }));
    const app = ws.path('apps/appA');
    prepare(app, { http: '1.10.0', sockets: '1.3.0' });
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(depVersion(ws.read('apps/appA/parent-fork/root-parent/pom.xml'), 'mule-http-connector'), '1.10.0');
    assert.equal(depVersion(ws.read('apps/appA/parent-fork/mid-parent/pom.xml'), 'mule-sockets-connector'), '1.3.0');
    assert.equal(depVersion(ws.read('root-parent/pom.xml'), 'mule-http-connector'), '1.9.0');
    assert.equal(depVersion(ws.read('mid-parent/pom.xml'), 'mule-sockets-connector'), '1.2.0');
    assert.equal(r.json.owners.length, 2);
  });
});

test('chain of 3 (app -> c -> b -> a), owner is b (the middle of the copied chain): c and b copied, a stays original; relativePaths recomputed at different depths', () => {
  withWorkspace((ws) => {
    const app = fourLevel(ws);
    prepare(app, { http: '1.10.0' });
    const originals = { a: ws.read('a-parent/pom.xml'), b: ws.read('deep/b-parent/pom.xml'), c: ws.read('c-parent/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('a-parent/pom.xml'), ws.read('deep/b-parent/pom.xml'), ws.read('c-parent/pom.xml')], [originals.a, originals.b, originals.c]);
    assert.deepEqual(Object.keys(treeOf(ws.path('apps/appA/parent-fork'))).sort(), ['b-parent/pom.xml', 'c-parent/pom.xml']);
    const cPath = ws.path('apps/appA/parent-fork/c-parent/pom.xml');
    const bPath = ws.path('apps/appA/parent-fork/b-parent/pom.xml');
    const c = readFileSync(cPath, 'utf8');
    const b = readFileSync(bPath, 'utf8');
    assert.equal(parentVersion(c), '2.0.0-fork');
    assert.equal(parentRelPath(c), '../b-parent/pom.xml', 'copy -> copy');
    assert.equal(parentVersion(b), '1.0.0');
    assert.equal(parentRelPath(b), relative(dirname(bPath), ws.path('a-parent/pom.xml')), 'topmost copy -> original at a different depth');
    assert.equal(parentRelPath(ws.read('apps/appA/pom.xml')), 'parent-fork/c-parent/pom.xml');
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('property defined in the GRANDPARENT (above the POM that manages the dependency): the property is edited in the root COPY, originals untouched', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    const before = { root: ws.read('root-parent/pom.xml'), common: ws.read('common-parent/pom.xml') };
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('root-parent/pom.xml'), ws.read('common-parent/pom.xml')], [before.root, before.common]);
    assert.match(ws.read('apps/appA/parent-fork/root-parent/pom.xml'), /<http\.version>1\.10\.0<\/http\.version>/);
    assert.equal(r.json.verify.ok, true);
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('property defined in the GRANDPARENT: the extractor resolves the version and names the managing POM', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    const [c] = prepare(app, { http: '1.10.0' });
    assert.equal(c.version, '1.9.0');
    assert.equal(c.versionResolved, true);
    assert.equal(c.versionManagedIn, ws.path('common-parent/pom.xml'));
  });
});

// ---- 4. two apps sharing a parent (the headline scenario) ---------------------

test('two apps share a parent: upgrading A leaves the shared parent byte-identical and B still resolves the OLD version; B then forks independently', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const a = addApp('appA');
    const b = addApp('appB');
    const parentBefore = ws.read('common-parent/pom.xml');
    const bBefore = ws.read('apps/appB/pom.xml');
    prepare(a, { http: '1.10.0' });
    assert.equal(fork(a, F).status, 0);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.equal(ws.read('apps/appB/pom.xml'), bBefore);
    assert.equal(resolvedHttp(b), '1.9.0', 'the second app must still resolve the original connector');
    assert.equal(resolvedHttp(a), '1.10.0');
    // B upgrades later, to a different target, against the same untouched parent.
    prepare(b, { http: '1.11.0' });
    const rb = fork(b, F);
    assert.equal(rb.status, 0, rb.stdout + rb.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.equal(resolvedHttp(b), '1.11.0');
    assert.equal(resolvedHttp(a), '1.10.0', 'A is unaffected by B');
    assert.equal(rb.json.copies[0].ownVersion.from, '1.0.0', 'B forks from the true original, not from A\'s copy');
  });
});

// ---- 5. ${...} versions: exit 1 before writing anything ----------------------

function assertNothingWritten(ws, app, before, r) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const [p, content] of Object.entries(before)) assert.equal(ws.read(p), content, `${p} must be untouched`);
  assert.equal(existsSync(join(app, 'parent-fork')), false, 'no parent-fork/ may be created');
  assert.equal(existsSync(join(app, 'tmp', 'pom-backups')), false, 'no snapshot may be taken for a failed preflight');
  assert.equal(r.json.preflight.ok, false);
}

test('ancestor own <version> is ${revision}: exit 1 before writing, "manual decision" message', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { parentVersion: '${revision}', props: { revision: '1.0.0' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = { 'common-parent/pom.xml': ws.read('common-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assertNothingWritten(ws, app, before, r);
    assert.match(r.stderr, /property reference \$\{revision\}/);
    assert.match(r.stderr, /manual decision/);
    assert.doesNotMatch(JSON.stringify(r.json), /\$\{revision\}-fork/);
  });
});

test('the APP\'s <parent><version> is a ${...} reference: exit 1 before writing', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { props: { 'parent.ver': '1.0.0' } });
    const app = addApp('appA');
    ws.write('apps/appA/pom.xml', ws.read('apps/appA/pom.xml').replace(/(<parent>[\s\S]*?<version>)1\.0\.0(<\/version>)/, '$1${parent.ver}$2'));
    prepare(app, { http: '1.10.0' });
    const before = { 'common-parent/pom.xml': ws.read('common-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assertNothingWritten(ws, app, before, r);
    assert.match(r.stderr, /<parent><version> as the property reference \$\{parent\.ver\}/);
  });
});

test('an intermediate copied ancestor whose <parent><version> is a ${...} reference: exit 1 before writing', () => {
  withWorkspace((ws) => {
    const app = threeLevel(ws, { owners: ['root'] });
    ws.write('mid-parent/pom.xml', ws.read('mid-parent/pom.xml').replace(/(<parent>[\s\S]*?<version>)1\.0\.0(<\/version>)/, '$1${root.ver}$2'));
    prepare(app, { http: '1.10.0' });
    const before = { 'root-parent/pom.xml': ws.read('root-parent/pom.xml'), 'mid-parent/pom.xml': ws.read('mid-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assertNothingWritten(ws, app, before, r);
    assert.match(r.stderr, /property reference \$\{root\.ver\}/);
  });
});

test('inherited version is a ${...} reference: exit 1 before writing', () => {
  withWorkspace((ws) => {
    const app = parentInheritsVersion(ws);
    ws.write('common-parent/pom.xml', ws.read('common-parent/pom.xml').replace(/(<parent>[\s\S]*?<version>)1\.0\.0(<\/version>)/, '$1${revision}$2'));
    prepare(app, { http: '1.10.0' });
    const before = { 'common-parent/pom.xml': ws.read('common-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assertNothingWritten(ws, app, before, r);
    assert.match(r.stderr, /inherits the version \$\{revision\}/);
  });
});

test('neutral dry-run surfaces a fork blocker as a warning with exit 0 and writes nothing; explicit --mode=fork dry-run exits 1', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { parentVersion: '${revision}', props: { revision: '1.0.0' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = { 'common-parent/pom.xml': ws.read('common-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const n = fork(app, '--dry-run');
    assert.equal(n.status, 0, n.stdout + n.stderr);
    assert.equal('forkBlocked' in n.json, false);
    assert.ok(n.json.warnings.some((m) => /fork mode would stop: .*property reference \$\{revision\}/.test(m)), n.json.warnings.join('\n'));
    assert.equal(n.json.owners.length, 1);
    const f = fork(app, F, '--dry-run');
    assert.equal(f.status, 1);
    for (const [p, c] of Object.entries(before)) assert.equal(ws.read(p), c);
    assert.equal(existsSync(join(app, 'parent-fork')), false);
  });
});

// ---- 6. dry-run --------------------------------------------------------------

test('neutral dry-run (no mode yet) plans the copy chain, changes no POM and writes only the -dryrun result file', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = [ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')];
    const r = fork(app, '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')], before);
    assert.ok(existsSync(join(app, 'tmp', 'parent-pom-edit-dryrun.json')));
    assert.equal(existsSync(join(app, 'tmp', 'parent-pom-edit.json')), false);
    assert.equal(existsSync(join(app, 'tmp', 'pom-backups')), false);
    assert.equal(existsSync(join(app, 'parent-fork')), false);
    assert.equal(r.json.owners.length, 1);
    assert.equal(r.json.owners[0].artifactId, 'common-parent');
    assert.equal(r.json.copies[0].destRel, 'parent-fork/common-parent/pom.xml');
    assert.equal(r.json.copies[0].ownVersion.to, '1.0.0-fork');
  });
});

test('--dry-run with --mode=direct plans no copies', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, D, '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.copies, []);
    assert.equal(r.json.owners.length, 1);
  });
});

// ---- 7. no local parent ------------------------------------------------------

test('no local parent (empty <relativePath/>): exits 0 with a nothing-to-do result, even without a mode', () => {
  withWorkspace((ws) => {
    ws.write('app/pom.xml', pom({
      artifactId: 'app', packaging: 'mule-application',
      parent: { artifactId: 'remote-parent', version: '3.0.0', relativePath: '' },
      deps: [dep('mule-http-connector', '1.9.0')],
    }));
    prepare(ws.path('app'), { http: '1.10.0' });
    const r = fork(ws.path('app'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.owners, []);
  });
});

test('app with no <parent>: exits 0, nothing to do', () => {
  withWorkspace((ws) => {
    ws.write('app/pom.xml', pom({ artifactId: 'app', packaging: 'mule-application', deps: [dep('mule-http-connector', '1.9.0')] }));
    prepare(ws.path('app'), { http: '1.10.0' });
    const r = fork(ws.path('app'));
    assert.equal(r.status, 0);
    assert.deepEqual(r.json.owners, []);
  });
});

// ---- 8. mode selection --------------------------------------------------------

test('mode missing: edit and verify exit 1 with a clear message and nothing written; rollback with nothing to undo is a no-op', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = [ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')];
    for (const phase of ['edit', 'verify']) {
      const r = fork(app, `--phase=${phase}`);
      assert.equal(r.status, 1, `${phase}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /mode/);
    }
    assert.deepEqual([ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')], before);
    assert.equal(existsSync(join(app, 'parent-fork')), false);
  });
});

test('mode missing: rollback WITH something to undo (parent-fork/ or an ancestor snapshot) still exits 1', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    const r = fork(app, '--phase=rollback');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /rollback needs the parent-POM mode/);
    assert.equal(existsSync(join(app, 'parent-fork')), true, 'nothing deleted');
    assert.equal(fork(app, '--phase=rollback', F).status, 0);
    assert.equal(fork(app, D).status, 0);
    const r2 = fork(app, '--phase=rollback');
    assert.equal(r2.status, 1, r2.stdout + r2.stderr);
    assert.match(ws.read('common-parent/pom.xml'), /1\.10\.0/, 'nothing restored');
  });
});

test('mode invalid (--mode=bogus, or .parentPom.mode bogus in upgrade-targets.json): exit 1', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const bad = fork(app, '--mode=bogus');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--mode must be one of fork\|direct/);
    writeFileSync(join(app, 'tmp', 'upgrade-targets.json'), JSON.stringify({ parentPom: { mode: 'bogus' } }));
    const persisted = fork(app);
    assert.equal(persisted.status, 1);
    assert.match(persisted.stderr, /parentPom\.mode must be one of fork\|direct/);
    assert.equal(existsSync(join(app, 'parent-fork')), false);
  });
});

test('mode persisted as .parentPom.mode in tmp/upgrade-targets.json is honoured; --mode overrides it', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    writeFileSync(join(app, 'tmp', 'upgrade-targets.json'), JSON.stringify({ parentPom: { mode: 'direct' } }));
    const parentBefore = ws.read('common-parent/pom.xml');
    // --mode=fork overrides the persisted direct answer
    const f = fork(app, F);
    assert.equal(f.status, 0, f.stdout + f.stderr);
    assert.equal(f.json.mode, 'fork');
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.ok(existsSync(ws.path('apps/appA/parent-fork')));
    // rollback, then the persisted direct mode drives a plain run
    assert.equal(fork(app, '--phase=rollback', F).status, 0);
    const d = fork(app);
    assert.equal(d.status, 0, d.stdout + d.stderr);
    assert.equal(d.json.mode, 'direct');
    assert.equal(depVersion(ws.read('common-parent/pom.xml'), 'mule-http-connector'), '1.10.0');
  });
});

test('bad --phase, --dry-run outside the edit phase, and missing connectors.json all exit 1', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    assert.equal(fork(app, F).status, 1, 'no tmp/connectors.json');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, '--phase=bogus').status, 1);
    assert.equal(fork(app, '--phase=fork', F).status, 1, 'the old bump phase is gone');
    assert.equal(fork(app, '--phase=verify', '--dry-run', F).status, 1);
  });
});

// ---- 9. path-traversal guard ---------------------------------------------------

test('path-traversal guard: an ancestor artifactId that would place the copy outside <app>/parent-fork/ exits 1 and writes nothing', () => {
  withWorkspace((ws) => {
    ws.write('evil/pom.xml', pom({ artifactId: '../evil', version: '1.0.0', packaging: 'pom', managed: [dep('mule-http-connector', '1.9.0')] }));
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application',
      parent: { artifactId: '../evil', version: '1.0.0', relativePath: '../../evil/pom.xml' },
      deps: [dep('mule-http-connector')],
    }));
    const app = ws.path('apps/appA');
    prepare(app, { http: '1.10.0' });
    const before = { 'evil/pom.xml': ws.read('evil/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assertNothingWritten(ws, app, before, r);
    assert.match(r.stderr, /outside/);
    assert.equal(existsSync(ws.path('apps/appA/evil')), false);
    assert.equal(existsSync(ws.path('apps/evil')), false);
  });
});

// ---- 10. re-run idempotency -----------------------------------------------------

test('fork mode re-run: identical result (no -fork-fork, no duplicated edits), originals still untouched', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { managed: [dep('mule-http-connector', '${http.version}')], props: { 'http.version': '1.9.0' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, F).status, 0);
    const snap = { fork: treeOf(ws.path('apps/appA/parent-fork')), app: ws.read('apps/appA/pom.xml') };
    const r2 = fork(app, F);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.deepEqual(treeOf(ws.path('apps/appA/parent-fork')), snap.fork);
    assert.equal(ws.read('apps/appA/pom.xml'), snap.app);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.doesNotMatch(JSON.stringify(treeOf(ws.path('apps/appA'))), /-fork-fork/);
    assert.equal(r2.json.copies[0].ownVersion.from, '1.0.0');
    assert.equal(r2.json.verify.ok, true);
    assert.deepEqual(r2.json.backedUp, [], 'the pristine app-POM snapshot is kept, not re-taken');
  });
});

test('fork mode re-run after tmp/pom-backups was removed: exit 1 (cannot tell what the originals are), nothing changed', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    rmSync(join(app, 'tmp', 'pom-backups'), { recursive: true, force: true });
    const snap = { fork: treeOf(ws.path('apps/appA/parent-fork')), app: ws.read('apps/appA/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /original parent POMs cannot be determined/);
    assert.deepEqual(treeOf(ws.path('apps/appA/parent-fork')), snap.fork);
    assert.equal(ws.read('apps/appA/pom.xml'), snap.app);
  });
});

test('a stray parent-fork/ that the app does not point into: exit 1, nothing deleted', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    ws.write('apps/appA/parent-fork/keepme.txt', 'x');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(ws.read('apps/appA/parent-fork/keepme.txt'), 'x');
    assert.match(r.stderr, /already exists/);
  });
});

// ---- 11. verify phase (Step 18) -------------------------------------------------

test('verify phase (fork): writes nothing, passes when originals are intact and the app chain goes through the copies', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    const snap = { fork: treeOf(ws.path('apps/appA/parent-fork')), app: ws.read('apps/appA/pom.xml'), parent: ws.read('common-parent/pom.xml'), backups: treeOf(join(app, 'tmp', 'pom-backups')) };
    const r = fork(app, '--phase=verify', F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.verify.ok, true);
    assert.ok(r.json.verify.checks.some((c) => c.kind === 'original-unchanged' && c.ok));
    assert.ok(r.json.verify.checks.some((c) => c.kind === 'fork-chain' && c.ok));
    assert.deepEqual(treeOf(ws.path('apps/appA/parent-fork')), snap.fork);
    assert.equal(ws.read('apps/appA/pom.xml'), snap.app);
    assert.equal(ws.read('common-parent/pom.xml'), snap.parent);
    assert.deepEqual(treeOf(join(app, 'tmp', 'pom-backups')), snap.backups);
    assert.deepEqual(r.json.edits, [], 'verify must not record any POM write');
  });
});

test('verify phase (fork): detects a modified original (exit 1, names the POM)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    writeFileSync(ws.path('common-parent/pom.xml'), ws.read('common-parent/pom.xml').replace('1.9.0', '1.9.1'));
    const r = fork(app, '--phase=verify', F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.verify.ok, false);
    assert.match(r.stderr, /common-parent\/pom\.xml was modified/);
  });
});

test('verify phase (fork): detects an app chain that no longer goes through the copies', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    // Point the app back at the shared parent behind the script's back.
    writeFileSync(ws.path('apps/appA/pom.xml'), ws.read('apps/appA/pom.xml')
      .replace('parent-fork/common-parent/pom.xml', '../../common-parent/pom.xml').replace('1.0.0-fork', '1.0.0'));
    const r = fork(app, '--phase=verify', F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /does not resolve through the copies|expected 1\.10\.0/);
  });
});

test('verify phase (fork) without a prior edit phase: exit 1 telling the operator to run the edit phase', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const before = [ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')];
    const r = fork(app, '--phase=verify', F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.deepEqual([ws.read('common-parent/pom.xml'), ws.read('apps/appA/pom.xml')], before);
    assert.match(r.stderr, /run --phase=edit/);
  });
});

// ---- 12. direct mode -------------------------------------------------------------

test('direct mode: connector edited in place, ancestor <version> and the app <parent> unchanged, snapshot written; verify passes', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const appBefore = ws.read('apps/appA/pom.xml');
    const parentBefore = ws.read('common-parent/pom.xml');
    const r = fork(app, D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const parent = ws.read('common-parent/pom.xml');
    assert.equal(depVersion(parent, 'mule-http-connector'), '1.10.0');
    assert.equal(ownVersion(parent), '1.0.0');
    assert.equal(ws.read('apps/appA/pom.xml'), appBefore);
    assert.equal(existsSync(ws.path('apps/appA/parent-fork')), false);
    assert.equal(r.json.backedUp.length, 1);
    const backups = readdirSync(join(app, 'tmp', 'pom-backups')).filter((n) => n.endsWith('.pom'));
    assert.equal(backups.length, 1);
    assert.equal(backups[0], snapName(ws.path('common-parent/pom.xml')), 'snapshot is named by sha256 of the POM path');
    assert.equal(readFileSync(join(app, 'tmp', 'pom-backups', backups[0]), 'utf8'), parentBefore);
    assert.ok(r.json.warnings.some((w) => /IN PLACE/.test(w) && /other apps/.test(w)));
    const v = fork(app, '--phase=verify', D);
    assert.equal(v.status, 0, v.stdout + v.stderr);
    assert.ok(v.json.verify.checks.some((c) => c.kind === 'ancestor-version-unchanged' && c.ok));
  });
});

test('direct mode: a sibling app on the same parent builds but now sees the new connector (documented risk)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const a = addApp('appA');
    const b = addApp('appB');
    prepare(a, { http: '1.10.0' });
    assert.equal(fork(a, D).status, 0);
    assert.equal(resolvedHttp(b), '1.10.0');
  });
});

test('direct mode: a parent that only DECLARES the dependency (grandparent manages the version) is reported as not edited; only the grandparent is', () => {
  withWorkspace((ws) => {
    ws.write('root-parent/pom.xml', pom({
      artifactId: 'root-parent', version: '1.0.0', packaging: 'pom',
      managed: [dep('mule-http-connector', '1.9.0')],
    }));
    ws.write('mid-parent/pom.xml', pom({
      artifactId: 'mid-parent', version: '2.0.0', packaging: 'pom',
      parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: '../root-parent/pom.xml' },
      deps: [dep('mule-http-connector')], // version-less: the version comes from root-parent
    }));
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application',
      parent: { artifactId: 'mid-parent', version: '2.0.0', relativePath: '../../mid-parent/pom.xml' },
    }));
    const app = ws.path('apps/appA');
    prepare(app, { http: '1.10.0' });
    const midBefore = ws.read('mid-parent/pom.xml');
    const rootPath = ws.path('root-parent/pom.xml');
    const midPath = ws.path('mid-parent/pom.xml');

    // Plan (mode-neutral dry-run): both POMs are listed as owners, but only root will be written.
    const dry = fork(app, '--phase=edit', '--dry-run');
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const willEdit = Object.fromEntries(dry.json.owners.map((o) => [o.artifactId, o.willEdit]));
    assert.deepEqual(willEdit, { 'root-parent': true, 'mid-parent': false });

    // Fork copies every owner regardless, so no per-owner willEdit is claimed there.
    const forkDry = fork(app, '--phase=edit', F, '--dry-run');
    assert.ok(forkDry.json.owners.every((o) => !('willEdit' in o)), JSON.stringify(forkDry.json.owners));

    // Real edit: the version lands in root only; the warning names root and not mid.
    const r = fork(app, D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(depVersion(ws.read('root-parent/pom.xml'), 'mule-http-connector'), '1.10.0');
    assert.equal(ws.read('mid-parent/pom.xml'), midBefore);
    const inPlace = r.json.warnings.filter((w) => /IN PLACE/.test(w));
    assert.equal(inPlace.length, 1, r.json.warnings.join('\n'));
    assert.ok(inPlace[0].includes(rootPath), inPlace[0]);
    assert.ok(!inPlace[0].includes(midPath), inPlace[0]);
    const v = fork(app, '--phase=verify', D);
    assert.equal(v.status, 0, v.stdout + v.stderr);
  });
});

// ---- 12b. direct mode: a property defined ABOVE the owning POM needs consent -----

const HIGHER = 'root-parent/pom.xml';
const pomsOf = (ws) => ({ [HIGHER]: ws.read(HIGHER), 'common-parent/pom.xml': ws.read('common-parent/pom.xml'), 'apps/appA/pom.xml': ws.read('apps/appA/pom.xml') });
const EXPECTED_NEEDS = [{ connector: 'http', property: 'http.version', ownerPom: '../../common-parent/pom.xml', definedInPom: '../../root-parent/pom.xml' }];

test('direct mode, no consent: exit 2, needsHigherEdit[] accurate, NOTHING written (no POM, no snapshot)', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const before = pomsOf(ws);
    const r = fork(app, D);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.deepEqual(r.json.needsHigherEdit, EXPECTED_NEEDS);
    assert.equal(r.json.allowHigherEdit, false);
    assert.equal(r.json.preflight.ok, false);
    assert.equal(r.json.preflight.checks[0].kind, 'needs-higher-edit');
    assert.match(r.stderr, /ABOVE the parent that manages the dependency/);
    assert.match(r.stderr, /every app that inherits from that POM/);
    for (const [p, c] of Object.entries(before)) assert.equal(ws.read(p), c, `${p} must be untouched`);
    assert.equal(existsSync(join(app, 'tmp', 'pom-backups')), false);
    assert.equal(existsSync(join(app, 'parent-fork')), false);
    assert.equal(resolvedHttp(app), '1.9.0');
  });
});

test('dry-run (neutral and --mode=direct) reports needsHigherEdit[] with exit 0 and writes no POM', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const before = pomsOf(ws);
    for (const args of [['--dry-run'], [D, '--dry-run']]) {
      const r = fork(app, ...args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(r.json.needsHigherEdit, EXPECTED_NEEDS);
      assert.ok(r.json.warnings.some((w) => /consent/.test(w)), r.json.warnings.join('\n'));
      for (const [p, c] of Object.entries(before)) assert.equal(ws.read(p), c);
      assert.equal(existsSync(join(app, 'tmp', 'pom-backups')), false);
    }
  });
});

test('direct mode with --allow-higher-edit: the higher POM is snapshotted and edited, verify passes, ancestor <version>s and app <parent> unchanged', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const before = pomsOf(ws);
    const r = fork(app, D, '--allow-higher-edit');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.verify.ok, true);
    assert.equal(r.json.allowHigherEdit, true);
    assert.deepEqual(r.json.needsHigherEdit, EXPECTED_NEEDS);
    assert.match(ws.read(HIGHER), /<http\.version>1\.10\.0<\/http\.version>/);
    assert.equal(ownVersion(ws.read(HIGHER)), '1.0.0');
    assert.equal(ownVersion(ws.read('common-parent/pom.xml')), '2.0.0');
    assert.equal(ws.read('apps/appA/pom.xml'), before['apps/appA/pom.xml'], 'the app <parent> and pom stay byte-identical');
    assert.equal(r.json.backedUp.length, 2, 'the owning POM and the higher POM are both snapshotted');
    assert.ok(r.json.backedUp.includes(ws.path(HIGHER)));
    assert.ok(r.json.warnings.some((w) => /ABOVE the parent that manages the dependency/.test(w)), r.json.warnings.join('\n'));
    assert.equal(resolvedHttp(app), '1.10.0');
    // a verify run (Step 18) with the same consent passes and writes nothing
    const v = fork(app, '--phase=verify', D, '--allow-higher-edit');
    assert.equal(v.status, 0, v.stdout + v.stderr);
  });
});

test('direct mode with persisted .parentPom.allowHigherEdit and no flag behaves like the flag; the flag also works without persistence', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    writeFileSync(join(app, 'tmp', 'upgrade-targets.json'), JSON.stringify({ parentPom: { mode: 'direct', allowHigherEdit: true } }));
    const r = fork(app);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.allowHigherEdit, true);
    assert.match(ws.read(HIGHER), /<http\.version>1\.10\.0<\/http\.version>/);
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('persisted .parentPom.allowHigherEdit: false (or absent) is no consent; a non-boolean value exits 1', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    writeFileSync(join(app, 'tmp', 'upgrade-targets.json'), JSON.stringify({ parentPom: { mode: 'direct', allowHigherEdit: false } }));
    assert.equal(fork(app).status, 2);
    writeFileSync(join(app, 'tmp', 'upgrade-targets.json'), JSON.stringify({ parentPom: { mode: 'direct', allowHigherEdit: 'yes' } }));
    const bad = fork(app);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /allowHigherEdit must be true or false/);
  });
});

test('rollback (direct) restores the higher POM too', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const before = pomsOf(ws);
    assert.equal(fork(app, D, '--allow-higher-edit').status, 0);
    assert.notEqual(ws.read(HIGHER), before[HIGHER]);
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const [p, c] of Object.entries(before)) assert.equal(ws.read(p), c, `${p} must be restored`);
  });
});

test('fork mode is unaffected by consent: it still copies the higher POM, reports no needsHigherEdit, and never writes the originals', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const before = { [HIGHER]: ws.read(HIGHER), 'common-parent/pom.xml': ws.read('common-parent/pom.xml') };
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.needsHigherEdit, []);
    for (const [p, c] of Object.entries(before)) assert.equal(ws.read(p), c);
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});

test('direct mode, property defined in the owning POM itself: no consent needed (needsHigherEdit empty)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, { managed: [dep('mule-http-connector', '${http.version}')], props: { 'http.version': '1.9.0' } });
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const r = fork(app, D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.needsHigherEdit, []);
  });
});

test('direct mode verify: an ancestor <version> that moved fails (exit 1)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, D).status, 0);
    writeFileSync(ws.path('common-parent/pom.xml'), ws.read('common-parent/pom.xml').replace(/(<artifactId>common-parent<\/artifactId>\s*<version>)1\.0\.0/, '$11.1.0'));
    const r = fork(app, '--phase=verify', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /own <version> changed from 1\.0\.0 to 1\.1\.0/);
  });
});

test('direct mode after a fork-mode run: exit 1 telling the operator to roll back first', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    const r = fork(app, D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /--phase=rollback/);
  });
});

// ---- 13. rollback ---------------------------------------------------------------

test('rollback (fork): deletes parent-fork/ and restores the app <parent> block exactly', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const appBefore = ws.read('apps/appA/pom.xml');
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, F).status, 0);
    const r = fork(app, '--phase=rollback', F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(existsSync(ws.path('apps/appA/parent-fork')), false);
    assert.equal(ws.read('apps/appA/pom.xml'), appBefore);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
    assert.equal(resolvedHttp(app), '1.9.0');
  });
});

test('rollback (direct): restores the ancestor from tmp/pom-backups/', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, D).status, 0);
    assert.notEqual(ws.read('common-parent/pom.xml'), parentBefore);
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
  });
});

test('rollback (fork) with the app-POM backup MISSING: exit 1, parent-fork/ still exists, nothing deleted, app POM unchanged', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, F).status, 0);
    rmSync(join(app, 'tmp', 'pom-backups'), { recursive: true, force: true });
    const forkedApp = ws.read('apps/appA/pom.xml');
    const forkTree = treeOf(join(app, 'parent-fork'));
    const r = fork(app, '--phase=rollback', F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /nothing was deleted/);
    assert.equal(existsSync(join(app, 'parent-fork')), true);
    assert.deepEqual(treeOf(join(app, 'parent-fork')), forkTree);
    assert.equal(ws.read('apps/appA/pom.xml'), forkedApp);
  });
});

test('rollback with no mode: a no-parent app and an app with a parent but no parent-fork/ and no snapshots both exit 0, writing only the result JSON', () => {
  withWorkspace((ws) => {
    ws.write('apps/solo/pom.xml', pom({ artifactId: 'solo', packaging: 'mule-application', deps: [dep('mule-http-connector', '1.9.0')] }));
    const solo = ws.path('apps/solo');
    const { addApp } = singleParent(ws);
    const withParent = addApp('appB');
    for (const app of [solo, withParent]) {
      mkdirSync(join(app, 'tmp'), { recursive: true });
      const pomBefore = readFileSync(join(app, 'pom.xml'), 'utf8');
      const r = fork(app, '--phase=rollback');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(r.json.warnings.some((w) => /Nothing to roll back/.test(w)));
      assert.equal(readFileSync(join(app, 'pom.xml'), 'utf8'), pomBefore);
      assert.deepEqual(readdirSync(join(app, 'tmp')), ['parent-pom-rollback.json']);
      assert.equal(existsSync(join(app, 'parent-fork')), false);
    }
  });
});

test('direct rollback restores an ancestor whose file is not named pom.xml (<relativePath> may name any *.xml)', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    // Rename the shared parent to shared-parent.xml and point the app at it.
    const original = ws.read('common-parent/pom.xml');
    ws.write('common-parent/shared-parent.xml', original);
    rmSync(ws.path('common-parent/pom.xml'));
    ws.write('apps/appA/pom.xml', ws.read('apps/appA/pom.xml').replace('../../common-parent/pom.xml', '../../common-parent/shared-parent.xml'));
    prepare(app, { http: '1.10.0' });
    const e = fork(app, D);
    assert.equal(e.status, 0, e.stdout + e.stderr);
    assert.notEqual(ws.read('common-parent/shared-parent.xml'), original, 'direct edit should have changed the parent');
    // With no mode recorded, the snapshot counts as something to undo.
    assert.equal(fork(app, '--phase=rollback').status, 1);
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/shared-parent.xml'), original);
  });
});

test('direct rollback refuses a snapshot whose manifest path is not in the app\'s parent chain (or not *.xml), and still restores the real ancestor', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, D).status, 0);
    assert.notEqual(ws.read('common-parent/pom.xml'), parentBefore);

    // Planted snapshots (with manifest entries): an unrelated XML file, and a non-XML file that IS next to the chain.
    ws.write('victim/important.xml', 'ORIGINAL VICTIM');
    ws.write('victim/notes.txt', 'ORIGINAL NOTES');
    plantSnapshot(app, ws.path('victim/important.xml'));
    plantSnapshot(app, ws.path('victim/notes.txt'));

    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(ws.read('victim/important.xml'), 'ORIGINAL VICTIM');
    assert.equal(ws.read('victim/notes.txt'), 'ORIGINAL NOTES');
    assert.match(r.stderr, /refused to restore .*important\.xml: it is not an \*\.xml POM in this app's parent chain/);
    assert.match(r.stderr, /refused to restore .*notes\.txt: it is not an \*\.xml POM in this app's parent chain/);
    assert.equal(r.json.verify.ok, false);
    // The legitimate ancestor snapshot is still restored.
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
  });
});

// ---- 12b. snapshot manifest safety, staleness, filename length ------------------

test('direct rollback refuses a snapshot with no manifest entry, a corrupt manifest, and an entry filed under the wrong name — nothing is written', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, D).status, 0);
    const edited = ws.read('common-parent/pom.xml');
    assert.notEqual(edited, parentBefore);
    const manifestFile = join(backupsDir(app), 'manifest.json');
    const good = readFileSync(manifestFile, 'utf8');
    const parentName = snapName(ws.path('common-parent/pom.xml'));

    // (a) the real ancestor's snapshot, manifest gone
    rmSync(manifestFile);
    let r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`refused to restore snapshot ${parentName.replace('.', '\\.')}.*no valid entry`));
    assert.equal(ws.read('common-parent/pom.xml'), edited);

    // (b) corrupt manifest
    writeFileSync(manifestFile, '{ not json');
    r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), edited);

    // (c) a manifest entry for the chain POM filed under a name that is not the hash of its path
    const m = JSON.parse(good);
    writeFileSync(manifestFile, JSON.stringify({ [parentName]: { pomPath: ws.path('common-parent/pom.xml'), editedSha256: sha(edited) }, ['0'.repeat(64) + '.pom']: m[parentName] }));
    writeFileSync(join(backupsDir(app), '0'.repeat(64) + '.pom'), 'PLANTED');
    r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /refused to restore snapshot 0{64}\.pom/);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore, 'the correctly named entry still restores the real ancestor');
    assert.equal(readFileSync(join(backupsDir(app), '0'.repeat(64) + '.pom'), 'utf8'), 'PLANTED');
  });
});

test('direct rollback refuses a shared parent that changed since the skill edited it (e.g. a git pull): exit 1, file untouched, says why', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    assert.equal(fork(app, D).status, 0);
    const pulled = ws.read('common-parent/pom.xml').replace('</project>', '  <!-- pulled from origin -->\n</project>');
    ws.write('common-parent/pom.xml', pulled);
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), pulled);
    assert.match(r.stderr, /refused to restore .*common-parent.*pom\.xml: it changed since the skill edited it/);
    assert.ok(r.stderr.includes(join(backupsDir(app), snapName(ws.path('common-parent/pom.xml')))), 'names the snapshot to restore by hand');
    assert.equal(r.json.verify.ok, false);
  });
});

test('direct: an edit re-run keeps the pristine baseline, so rollback after two edit runs restores the original byte-for-byte', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const parentBefore = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, D).status, 0);
    const again = fork(app, D);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.deepEqual(again.json.backedUp, [], 'no new snapshot on the re-run');
    assert.ok(!again.json.warnings.some((w) => /stale/.test(w)));
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), parentBefore);
  });
});

test('direct edit over a leftover snapshot of a parent that has since changed: takes a fresh snapshot, warns, and rollback restores the CURRENT pre-edit content', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws);
    const app = addApp('appA');
    prepare(app, { http: '1.10.0' });
    const original = ws.read('common-parent/pom.xml');
    assert.equal(fork(app, D).status, 0); // abandoned run: snapshot of `original` survives in tmp/
    // The shared parent moves on (pull): different content, connector still at the old version.
    const pulled = original.replace('</project>', '  <!-- teammate commit -->\n</project>');
    ws.write('common-parent/pom.xml', pulled);
    const e = fork(app, D);
    assert.equal(e.status, 0, e.stdout + e.stderr);
    assert.deepEqual(e.json.backedUp, [ws.path('common-parent/pom.xml')]);
    assert.ok(e.json.warnings.some((w) => /stale/.test(w) && w.includes(ws.path('common-parent/pom.xml'))));
    assert.equal(readFileSync(join(backupsDir(app), snapName(ws.path('common-parent/pom.xml'))), 'utf8'), pulled);
    assert.equal(depVersion(ws.read('common-parent/pom.xml'), 'mule-http-connector'), '1.10.0');
    assert.equal(fork(app, '--phase=verify', D).status, 0);
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(ws.read('common-parent/pom.xml'), pulled);
    assert.notEqual(ws.read('common-parent/pom.xml'), original);
  });
});

test('direct mode with a parent POM path far longer than a filename limit (>200 bytes): edit and rollback work, no ENAMETOOLONG', () => {
  withWorkspace((ws) => {
    const deep = ['a', 'b', 'c', 'd'].map((c) => c.repeat(60)).join('/');
    ws.write(`${deep}/common-parent/pom.xml`, pom({ artifactId: 'common-parent', version: '1.0.0', packaging: 'pom', managed: [dep('mule-http-connector', '1.9.0')] }));
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application',
      parent: { artifactId: 'common-parent', version: '1.0.0', relativePath: `../../${deep}/common-parent/pom.xml` },
      deps: [dep('mule-http-connector')],
    }));
    const app = ws.path('apps/appA');
    const parentFile = ws.path(deep, 'common-parent/pom.xml');
    assert.ok(Buffer.byteLength(parentFile) > 200, `path is ${Buffer.byteLength(parentFile)} bytes`);
    prepare(app, { http: '1.10.0' });
    const before = readFileSync(parentFile, 'utf8');
    const e = fork(app, D);
    assert.equal(e.status, 0, e.stdout + e.stderr);
    assert.doesNotMatch(e.stderr + e.stdout, /ENAMETOOLONG/);
    assert.equal(depVersion(readFileSync(parentFile, 'utf8'), 'mule-http-connector'), '1.10.0');
    const r = fork(app, '--phase=rollback', D);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(parentFile, 'utf8'), before);
  });
});

// ---- 13b. XML-significant / replacement-pattern characters in the root POM path ------

for (const [label, dir, escapedDir] of [['an ampersand', 'R&D', 'R&amp;D'], ['a $& replacement pattern', '$&dir', '$&amp;dir']]) {
  test(`root POM path containing ${label}: the copy's <relativePath> is valid XML with the literal text; edit and verify pass`, () => {
    withWorkspace((ws) => {
      ws.write(`${dir}/root/pom.xml`, pom({ artifactId: 'root-parent', version: '1.0.0', packaging: 'pom' }));
      ws.write('mid-parent/pom.xml', pom({
        artifactId: 'mid-parent', version: '2.0.0', packaging: 'pom',
        parent: { artifactId: 'root-parent', version: '1.0.0', relativePath: `../${escapedDir}/root/pom.xml` },
        managed: [dep('mule-http-connector', '1.9.0')],
      }));
      ws.write('apps/appA/pom.xml', pom({
        artifactId: 'appA', packaging: 'mule-application',
        parent: { artifactId: 'mid-parent', version: '2.0.0', relativePath: '../../mid-parent/pom.xml' },
        deps: [dep('mule-http-connector')],
      }));
      const app = ws.path('apps/appA');
      prepare(app, { http: '1.10.0' });
      const originalRoot = ws.read(`${dir}/root/pom.xml`);
      const r = fork(app, F);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const copy = readFileSync(join(app, 'parent-fork', 'mid-parent', 'pom.xml'), 'utf8');
      const rel = (copy.match(/<parent>[\s\S]*?<relativePath>([^<]*)<\/relativePath>/) || [])[1];
      assert.ok(rel.includes(escapedDir), `escaped form expected in ${rel}`);
      assert.doesNotMatch(rel, /\$&amp;amp;|&amp;amp;/, 'must not be double-escaped or pattern-expanded');
      // the script's own parser reads it back as the literal directory name and the chain resolves through it
      assert.equal(fork(app, '--phase=verify', F).status, 0);
      assert.equal(ws.read(`${dir}/root/pom.xml`), originalRoot);
      assert.equal(resolvedHttp(app), '1.10.0');
    });
  });
}

// ---- 14. verify-must-fail-on-unchanged ------------------------------------------

test('two connectors sharing ONE ${property} but with different targets: report a failure rather than silently picking one', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, {
      managed: [dep('mule-http-connector', '${conn.version}'), dep('mule-sockets-connector', '${conn.version}')],
      props: { 'conn.version': '1.9.0' },
    });
    const app = addApp('appA', [dep('mule-http-connector'), dep('mule-sockets-connector')]);
    prepare(app, { http: '1.10.0', sockets: '1.2.5' });
    for (const m of [F, D]) {
      const r = fork(app, m);
      assert.ok(r.status === 1 && r.json.verify.ok === false, `${m}: exit=${r.status}, verify.ok=${r.json.verify.ok}: a connector was left at the wrong version without failing`);
      fork(app, '--phase=rollback', m);
    }
  });
});

test('connector version property is overridden in the CHILD: the edit cannot take effect, so verify fails (exit 1) instead of reporting success', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, {
      managed: [dep('mule-http-connector', '${http.version}')],
      props: { 'http.version': '1.9.0' },
    });
    const app = addApp('appA');
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application', props: { 'http.version': '1.9.0' },
      parent: { artifactId: 'common-parent', version: '1.0.0', relativePath: '../../common-parent/pom.xml' },
      deps: [dep('mule-http-connector')],
    }));
    prepare(app, { http: '1.10.0' });
    const r = fork(app, F);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.verify.ok, false);
    assert.match(r.stderr, /connector http .*expected 1\.10\.0 but the child resolves 1\.9\.0/);
  });
});

test('stale connectors.json (version null, no versionManagedIn) and a child override: still fails verify rather than reporting success', () => {
  withWorkspace((ws) => {
    const { addApp } = singleParent(ws, {
      managed: [dep('mule-http-connector', '${http.version}')],
      props: { 'http.version': '1.9.0' },
    });
    const app = addApp('appA');
    ws.write('apps/appA/pom.xml', pom({
      artifactId: 'appA', packaging: 'mule-application', props: { 'http.version': '1.9.0' },
      parent: { artifactId: 'common-parent', version: '1.0.0', relativePath: '../../common-parent/pom.xml' },
      deps: [dep('mule-http-connector')],
    }));
    prepare(app, { http: '1.10.0' });
    const file = join(app, 'tmp', 'connectors.json');
    const j = JSON.parse(readFileSync(file, 'utf8'));
    for (const c of j.connectors) { c.version = null; c.versionResolved = false; delete c.versionManagedIn; }
    writeFileSync(file, JSON.stringify(j));
    const r = fork(app, D);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.verify.ok, false);
    assert.match(r.stderr, /connector http .*expected 1\.10\.0/);
  });
});

test('stale connectors.json (version null, no versionManagedIn) with a grandparent property: the edit follows the property and verify passes', () => {
  withWorkspace((ws) => {
    const app = propertyInGrandparent(ws);
    prepare(app, { http: '1.10.0' });
    const file = join(app, 'tmp', 'connectors.json');
    const j = JSON.parse(readFileSync(file, 'utf8'));
    for (const c of j.connectors) { c.version = null; c.versionResolved = false; delete c.versionManagedIn; }
    writeFileSync(file, JSON.stringify(j));
    const r = fork(app, F);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(resolvedHttp(app), '1.10.0');
  });
});
