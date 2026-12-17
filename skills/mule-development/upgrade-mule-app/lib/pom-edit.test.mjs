// Run: node --test skills/mule-development/upgrade-mule-app/lib/pom-edit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bumpOwnVersion, repointParentVersion, insertOwnVersion, setParentRelativePath, restoreParentBlock } from './pom-edit.mjs';

// These tests pin the comment handling of every writer that locates the
// top-level <parent> block: a commented-out <parent> (left behind when a team
// switches parents) must be skipped, and must stay byte-identical.

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pom-edit-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function writePom(dir, name, xml) {
  const p = join(dir, name);
  writeFileSync(p, xml);
  return p;
}

const OLD_COMMENT = `<!--
  <parent>
    <groupId>com.old</groupId>
    <artifactId>old-parent</artifactId>
    <version>0.0.1</version>
    <relativePath>../old/pom.xml</relativePath>
  </parent>
  -->`;

const REAL_PARENT = `<parent>
    <groupId>com.acme</groupId>
    <artifactId>acme-parent</artifactId>
    <version>1.0.0</version>
    <relativePath>../pom.xml</relativePath>
  </parent>`;

/** A child POM; `lead` is whatever precedes the real <parent> (a comment, or nothing). */
function pom({ lead = '', parent = REAL_PARENT, own = '<version>2.0.0</version>', eol = '\n' } = {}) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<project>',
    '  <modelVersion>4.0.0</modelVersion>',
    ...(lead ? [`  ${lead}`] : []),
    ...(parent ? [`  ${parent}`] : []),
    '  <groupId>com.acme</groupId>',
    '  <artifactId>child</artifactId>',
    ...(own ? [`  ${own}`] : []),
    '  <dependencies>',
    '    <dependency><groupId>g</groupId><artifactId>a</artifactId><version>9.9.9</version></dependency>',
    '  </dependencies>',
    '</project>',
    '',
  ];
  return lines.join(eol);
}

const log = () => [];

// ---------- repointParentVersion ----------

test('repointParentVersion: edits the real <parent>, not a commented-out one before it', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT });
  const p = writePom(dir, 'pom.xml', xml);
  const l = log();
  const r = repointParentVersion(p, '1.0.0-fork', l);
  assert.deepEqual(r, { changed: true, from: '1.0.0' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>'));
  assert.equal(l[0].status, 'ok');
}));

test('repointParentVersion: the identity check reads the real block, not the comment', () => withDir((dir) => {
  const p = writePom(dir, 'pom.xml', pom({ lead: OLD_COMMENT }));
  const l = log();
  const r = repointParentVersion(p, '1.0.0-fork', l, { groupId: 'com.acme', artifactId: 'acme-parent' });
  assert.equal(r.changed, true);
  const skip = repointParentVersion(writePom(dir, 'other.xml', pom({ lead: OLD_COMMENT })), '9', l, { artifactId: 'old-parent' });
  assert.equal(skip.changed, false);
  assert.equal(l.at(-1).status, 'skip');
}));

test('repointParentVersion: a comment holding only </parent> text does not close the real block early', () => withDir((dir) => {
  const parent = `<parent>
    <groupId>com.acme</groupId>
    <!-- was </parent> once -->
    <artifactId>acme-parent</artifactId>
    <version>1.0.0</version>
  </parent>`;
  const xml = pom({ parent });
  const p = writePom(dir, 'pom.xml', xml);
  const r = repointParentVersion(p, '1.0.0-fork', log());
  assert.equal(r.changed, true);
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>'));
}));

test('repointParentVersion: a POM whose only <parent> is commented out has no parent block', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT, parent: '' });
  const p = writePom(dir, 'pom.xml', xml);
  const l = log();
  assert.deepEqual(repointParentVersion(p, '9.9.9', l), { changed: false, from: null });
  assert.equal(l[0].reason, 'no <parent> block');
  assert.equal(readFileSync(p, 'utf8'), xml);
}));

test('repointParentVersion: no comments (regression)', () => withDir((dir) => {
  const xml = pom();
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(repointParentVersion(p, '1.0.0-fork', log()), { changed: true, from: '1.0.0' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>'));
  assert.deepEqual(repointParentVersion(p, '1.0.0-fork', log()), { changed: false, from: '1.0.0-fork' });
}));

// ---------- insertOwnVersion ----------

test('insertOwnVersion: anchors after the real </parent>, not after a commented-out one', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT, own: '' });
  const p = writePom(dir, 'pom.xml', xml);
  const l = log();
  assert.equal(insertOwnVersion(p, '1.0.0-fork', l), true);
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<artifactId>child</artifactId>', '<artifactId>child</artifactId>\n  <version>1.0.0-fork</version>'));
  assert.equal(l[0].status, 'ok');
}));

test('insertOwnVersion: the commented parent version is not mistaken for a project version', () => withDir((dir) => {
  // Only a commented <parent> (with its own <version>) and no real <parent>: the
  // POM still has no project-level version, so one must be inserted.
  const xml = pom({ lead: OLD_COMMENT, parent: '', own: '' });
  const p = writePom(dir, 'pom.xml', xml);
  assert.equal(insertOwnVersion(p, '1.0.0-fork', log()), true);
  const out = readFileSync(p, 'utf8');
  assert.ok(out.includes(OLD_COMMENT));
  assert.ok(out.includes('<artifactId>child</artifactId>\n  <version>1.0.0-fork</version>'));
}));

test('insertOwnVersion: skips when the real POM already declares a version, even with a commented parent', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT });
  const p = writePom(dir, 'pom.xml', xml);
  const l = log();
  assert.equal(insertOwnVersion(p, '1.0.0-fork', l), false);
  assert.equal(l[0].status, 'skip');
  assert.equal(readFileSync(p, 'utf8'), xml);
}));

test('insertOwnVersion: no comments (regression), preserves indentation and CRLF', () => withDir((dir) => {
  const xml = pom({ own: '', eol: '\r\n' });
  const p = writePom(dir, 'pom.xml', xml);
  assert.equal(insertOwnVersion(p, '1.0.0-fork', log()), true);
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<artifactId>child</artifactId>', '<artifactId>child</artifactId>\n  <version>1.0.0-fork</version>'));
}));

// ---------- bumpOwnVersion (anchors on </parent> the same way) ----------

test('bumpOwnVersion: bumps the project version, ignoring a commented-out <parent> before the real one', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT });
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(bumpOwnVersion(p, '2.0.0-fork', log()), { changed: true, from: '2.0.0' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<version>2.0.0</version>', '<version>2.0.0-fork</version>'));
}));

test('bumpOwnVersion: a commented parent <version> is not taken as the project version', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT, parent: '' });
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(bumpOwnVersion(p, '2.0.0-fork', log()), { changed: true, from: '2.0.0' });
  const out = readFileSync(p, 'utf8');
  assert.ok(out.includes(OLD_COMMENT));
  assert.ok(out.includes('<version>2.0.0-fork</version>'));
}));

test('bumpOwnVersion: no comments (regression)', () => withDir((dir) => {
  const xml = pom();
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(bumpOwnVersion(p, '2.0.0-fork', log()), { changed: true, from: '2.0.0' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<version>2.0.0</version>', '<version>2.0.0-fork</version>'));
}));

// ---------- setParentRelativePath ----------

test('setParentRelativePath: replaces the real <relativePath>, leaving the commented parent untouched', () => withDir((dir) => {
  const xml = pom({ lead: OLD_COMMENT });
  const p = writePom(dir, 'pom.xml', xml);
  const l = log();
  assert.deepEqual(setParentRelativePath(p, '../../pom.xml', l), { changed: true, from: '../pom.xml' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<relativePath>../pom.xml</relativePath>', '<relativePath>../../pom.xml</relativePath>'));
}));

test('setParentRelativePath: inserts after the real <version>, not inside the comment', () => withDir((dir) => {
  const parent = `<parent>
    <groupId>com.acme</groupId>
    <artifactId>acme-parent</artifactId>
    <version>1.0.0</version>
  </parent>`;
  const xml = pom({ lead: OLD_COMMENT, parent });
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(setParentRelativePath(p, '../pom.xml', log()), { changed: true, from: '' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace(
    `<artifactId>acme-parent</artifactId>\n    <version>1.0.0</version>`,
    `<artifactId>acme-parent</artifactId>\n    <version>1.0.0</version>\n    <relativePath>../pom.xml</relativePath>`,
  ));
}));

test('setParentRelativePath: a comment holding only </parent> text does not close the real block early', () => withDir((dir) => {
  const parent = `<parent>
    <groupId>com.acme</groupId>
    <!-- </parent> -->
    <artifactId>acme-parent</artifactId>
    <version>1.0.0</version>
  </parent>`;
  const xml = pom({ parent });
  const p = writePom(dir, 'pom.xml', xml);
  assert.equal(setParentRelativePath(p, '../pom.xml', log()).changed, true);
  const out = readFileSync(p, 'utf8');
  assert.ok(out.includes('<!-- </parent> -->'));
  assert.ok(out.includes('<version>1.0.0</version>\n    <relativePath>../pom.xml</relativePath>\n  </parent>'));
}));

test('setParentRelativePath: no comments (regression), no-op when already equal', () => withDir((dir) => {
  const xml = pom();
  const p = writePom(dir, 'pom.xml', xml);
  assert.deepEqual(setParentRelativePath(p, '../../pom.xml', log()), { changed: true, from: '../pom.xml' });
  assert.equal(readFileSync(p, 'utf8'), xml.replace('<relativePath>../pom.xml</relativePath>', '<relativePath>../../pom.xml</relativePath>'));
  const l = log();
  assert.deepEqual(setParentRelativePath(p, '../../pom.xml', l), { changed: false, from: '../../pom.xml' });
  assert.equal(l[0].status, 'no-op');
}));

// ---------- restoreParentBlock ----------

test('restoreParentBlock: restores the real block from the real block of the backup, ignoring comments in both', () => withDir((dir) => {
  const backup = pom({ lead: OLD_COMMENT });
  const live = pom({ lead: OLD_COMMENT }).replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>').replace('<relativePath>../pom.xml</relativePath>', '<relativePath>../fork/pom.xml</relativePath>');
  const bp = writePom(dir, 'pom.xml.bak', backup);
  const p = writePom(dir, 'pom.xml', live);
  const l = log();
  assert.equal(restoreParentBlock(p, bp, l), true);
  assert.equal(readFileSync(p, 'utf8'), backup);
  assert.equal(l[0].status, 'ok');
}));

test('restoreParentBlock: keeps other edits made since the backup; comment before the live block is untouched', () => withDir((dir) => {
  const backup = pom({ lead: OLD_COMMENT });
  const live = pom({ lead: OLD_COMMENT }).replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>').replace('<version>9.9.9</version>', '<version>8.8.8</version>');
  const bp = writePom(dir, 'pom.xml.bak', backup);
  const p = writePom(dir, 'pom.xml', live);
  assert.equal(restoreParentBlock(p, bp, log()), true);
  assert.equal(readFileSync(p, 'utf8'), backup.replace('<version>9.9.9</version>', '<version>8.8.8</version>'));
}));

test("restoreParentBlock: the backup's commented parent is skipped in favour of its real block", () => withDir((dir) => {
  // The backup has a commented parent first; the live POM has none. The real
  // block must come from the backup's real <parent>, not from its comment.
  const backup = pom({ lead: OLD_COMMENT });
  const live = pom().replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>');
  const bp = writePom(dir, 'pom.xml.bak', backup);
  const p = writePom(dir, 'pom.xml', live);
  assert.equal(restoreParentBlock(p, bp, log()), true);
  assert.equal(readFileSync(p, 'utf8'), pom());
}));

test('restoreParentBlock: a POM with only a commented parent counts as having no <parent> block', () => withDir((dir) => {
  const only = pom({ lead: OLD_COMMENT, parent: '' });
  const bp = writePom(dir, 'pom.xml.bak', pom());
  const p = writePom(dir, 'pom.xml', only);
  const l = log();
  assert.equal(restoreParentBlock(p, bp, l), false);
  assert.equal(l[0].status, 'not-found');
  assert.equal(readFileSync(p, 'utf8'), only);
}));

test('restoreParentBlock: no comments (regression), no-op when already equal', () => withDir((dir) => {
  const backup = pom();
  const live = backup.replace('<version>1.0.0</version>', '<version>1.0.0-fork</version>');
  const bp = writePom(dir, 'pom.xml.bak', backup);
  const p = writePom(dir, 'pom.xml', live);
  assert.equal(restoreParentBlock(p, bp, log()), true);
  assert.equal(readFileSync(p, 'utf8'), backup);
  const l = log();
  assert.equal(restoreParentBlock(p, bp, l), false);
  assert.equal(l[0].status, 'no-op');
}));
