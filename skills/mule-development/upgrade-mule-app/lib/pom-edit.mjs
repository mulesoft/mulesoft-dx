// pom-edit.mjs — deterministic pom.xml + mule-artifact.json + flow-XML edits.
//
// Regex-based rewrite — no XML parser dependency — so edits are surgical and
// preserve the original file's whitespace/layout.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

function _read(p) { return readFileSync(p, 'utf8'); }
function _write(p, content) { writeFileSync(p, content); }

// ---------- POM element replace / insert ----------

function _escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** Escape text for use as XML element content. */
function _xmlEscape(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/**
 * Byte ranges of every `<!-- ... -->` comment in the document. Used to keep the
 * regex-based writers from editing commented-out markup (a stale <dependency> or
 * <plugin> a team left disabled must stay a comment, never get "bumped").
 * @param {string} text
 * @returns {Array<[number, number]>} [start, end) pairs, in document order.
 */
function _commentRanges(text) {
  const ranges = [];
  const re = /<!--[\s\S]*?-->/g;
  for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/** True when `index` falls inside any comment range. */
function _inComment(index, ranges) {
  for (const [s, e] of ranges) {
    if (index >= s && index < e) return true;
  }
  return false;
}

/**
 * Locate the real top-level `<parent>…</parent>` block: the first `<parent>` that
 * is not inside a comment, closed by the first `</parent>` after it that is not
 * inside a comment. A team that switches parents often leaves the old block
 * commented out above the live one — that copy must never be read or edited.
 * @param {string} text
 * @returns {{start:number, end:number, raw:string, inner:string}|null} `[start, end)`
 *   spans the whole block; `inner` is the text between the tags. Null when absent.
 */
function _findParentBlock(text) {
  const comments = _commentRanges(text);
  const open = [...text.matchAll(/<parent>/g)].find((m) => !_inComment(m.index, comments));
  if (!open) return null;
  const innerStart = open.index + '<parent>'.length;
  const close = [...text.matchAll(/<\/parent>/g)].find((m) => m.index >= innerStart && !_inComment(m.index, comments));
  if (!close) return null;
  const end = close.index + '</parent>'.length;
  return { start: open.index, end, raw: text.slice(open.index, end), inner: text.slice(innerStart, close.index) };
}

/** `text` with every comment blanked to spaces (same length, so indices still line up). */
function _maskComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
}

/**
 * Map a composite `${a}.${b}...`-style version expression to the per-property
 * values that make it resolve to `targetVersion`. Handles the shapes the read
 * side (`resolveValue`) resolves and that a POM realistically uses to split a
 * version across properties:
 *   - `${major}.${minor}.${patch}` → {major:'1', minor:'8', patch:'1'}
 *   - `1.7.${patch}` (literal + property) → {patch:'1'} (literals must already match)
 *   - `v${x}` / prefixed segments → the property gets the segment minus the literal
 *
 * The mapping is DETERMINISTIC, not a guess: the expression is tokenised into an
 * exact regex whose only capture groups are the `${prop}` refs, then matched
 * against `targetVersion`. A property that appears twice must resolve to the SAME
 * value (back-reference) or the match fails. Returns:
 *   - a `{propName: value}` map when the target maps cleanly, OR
 *   - `null` when it can't be mapped safely (literal mismatch, wrong segment
 *     count, or one property forced to two different values) — the caller then
 *     warns instead of writing a wrong value.
 * @param {string} expr The raw `<version>` text, e.g. "${email.major}.${email.minor}.${email.patch}".
 * @param {string} targetVersion The resolved target, e.g. "1.8.1".
 * @returns {Record<string,string>|null}
 */
export function decomposeComposite(expr, targetVersion) {
  const props = [];
  let pattern = '';
  let i = 0;
  const re = /\$\{([^}]+)\}/g;
  let m;
  while ((m = re.exec(expr)) !== null) {
    // Literal text between the previous ref and this one must match verbatim.
    pattern += _escapeRegExp(expr.slice(i, m.index));
    const name = m[1];
    const prevIdx = props.indexOf(name);
    if (prevIdx >= 0) {
      // Repeated property → back-reference so both sites must agree.
      pattern += `\\${prevIdx + 1}`;
    } else {
      props.push(name);
      pattern += '(.+?)';
    }
    i = m.index + m[0].length;
  }
  pattern += _escapeRegExp(expr.slice(i));
  if (props.length === 0) return null; // not composite — no ${...} refs
  const matched = new RegExp(`^${pattern}$`).exec(targetVersion);
  if (!matched) return null; // literals/segment-count don't line up with the target
  const out = {};
  for (let k = 0; k < props.length; k++) out[props[k]] = matched[k + 1];
  return out;
}

/**
 * Replace body of `<tag>...</tag>` inline (whole document, all occurrences).
 * @param {string} text Full document text.
 * @param {string} tag Element local name.
 * @param {string} newValue Replacement body.
 * @returns {{text:string, changed:boolean}}
 */
export function replaceElement(text, tag, newValue) {
  const pat = new RegExp(`(<${_escapeRegExp(tag)}>)([^<]*)(</${_escapeRegExp(tag)}>)`, 'g');
  const comments = _commentRanges(text);
  let changed = false;
  const out = text.replace(pat, (m, open, body, close, offset) => {
    if (_inComment(offset, comments)) return m; // never edit inside <!-- ... -->
    if (body === newValue) return m;
    changed = true;
    return `${open}${newValue}${close}`;
  });
  return { text: out, changed };
}

/**
 * Insert `<tag>value</tag>` into `<properties>...</properties>` if absent.
 * Best-effort indentation preservation.
 * @param {string} text
 * @param {string} tag
 * @param {string} value
 * @param {{topLevelOnly?: boolean}} [opts] Only the project-level `<properties>`
 *   (never a profile's); created when absent.
 * @returns {{text:string, inserted:boolean, reason?:'exists'|'no-anchor'}}
 */
export function insertProperty(text, tag, value, { topLevelOnly = false } = {}) {
  // dotall via [\s\S] since JS regex has no DOTALL flag pre-ES2018 in the
  // portable-safe subset.
  // Target the first BUILD/PROFILE <properties> — never a plugin's own
  // <properties> (e.g. mule-maven-plugin > cloudHubDeployment > <properties>),
  // which holds deployment key/values, not project properties. With
  // `topLevelOnly`, profile <properties> are skipped too: a property that must
  // apply whichever profiles are active has to live in the project's own block.
  // Matched on the comment-masked text (same length, offsets line up): a
  // commented-out <properties>, </properties> or property is never taken as live
  // — inserting into a commented block would silently ship an un-upgraded POM.
  const live = _maskComments(text);
  const pluginProps = _pluginPropertiesRanges(text);
  const profiles = topLevelOnly ? _profilesRanges(text) : [];
  const skip = (i) => _inComment(i, pluginProps) || _inComment(i, profiles);
  let m = null;
  for (const mm of live.matchAll(/(<properties\s*>)([\s\S]*?)(<\/properties\s*>)/g)) {
    if (skip(mm.index)) continue; // plugin/deployment props (and profiles, with topLevelOnly)
    m = mm; break;
  }
  if (!m) {
    // An empty self-closing <properties/> is the block: expand it rather than
    // create a second <properties>, which Maven rejects.
    const sc = [...live.matchAll(/<properties\s*\/>/g)].find((x) => !skip(x.index));
    if (sc) {
      const indM = text.slice(0, sc.index).match(/(?:^|\n)([ \t]*)$/);
      const ind = indM ? indM[1] : '';
      const block = `<properties>\n${ind}  <${tag}>${value}</${tag}>\n${ind}</properties>`;
      return { text: text.slice(0, sc.index) + block + text.slice(sc.index + sc[0].length), inserted: true };
    }
  }
  if (!m) {
    // No <properties> block — create one (after </modelVersion>, else after the
    // <project> open tag) so the property has a home. Without this, an app that
    // needs a compiler level but declares no properties would get none at all.
    const anchor = text.match(/<\/modelVersion>/) || text.match(/<project\b[^>]*>/);
    if (!anchor) return { text, inserted: false, reason: 'no-anchor' };
    const idx = anchor.index + anchor[0].length;
    const indM = text.slice(idx).match(/\n([ \t]+)\S/);
    const ind = indM ? indM[1] : '  ';
    const block = `\n${ind}<properties>\n${ind}  <${tag}>${value}</${tag}>\n${ind}</properties>`;
    return { text: text.slice(0, idx) + block + text.slice(idx), inserted: true };
  }
  const start = m.index + m[1].length;
  const body = text.slice(start, start + m[2].length); // original text, comments kept
  const tagRe = new RegExp(`<${_escapeRegExp(tag)}>`);
  if (tagRe.test(m[2])) return { text, inserted: false, reason: 'exists' };
  const indentMatch = body.match(/\n([ \t]+)</);
  const indent = indentMatch ? indentMatch[1] : '    ';
  // Preserve the closing tag's ORIGINAL indentation (the whitespace that sat
  // just before </properties>) rather than guessing a fixed 4-space dedent —
  // tab-indented POMs would otherwise lose the closing tag's indent.
  const closeIndentMatch = body.match(/\n([ \t]*)$/);
  const trailingIndent = closeIndentMatch ? closeIndentMatch[1] : '';
  const newBody = `${body.replace(/\s+$/, '')}\n${indent}<${tag}>${value}</${tag}>\n${trailingIndent}`;
  const end = start + body.length;
  const newText = text.slice(0, start) + newBody + text.slice(end);
  return { text: newText, inserted: true };
}

/**
 * True when `dir` (recursively) contains a `.java` file. Gates the compiler-level
 * insert: javac only checks the source level when there are sources to compile.
 * Missing/unreadable dir → false.
 * @param {string} dir
 * @returns {boolean}
 */
function _hasJavaFiles(dir) {
  if (!existsSync(dir)) return false;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (_hasJavaFiles(full)) return true;
    } else if (e.name.endsWith('.java')) {
      return true;
    }
  }
  return false;
}

/**
 * Byte ranges of every `<properties>` block nested inside a `<plugin>` — i.e.
 * plugin/deployment configuration properties (e.g. mule-maven-plugin >
 * cloudHubDeployment > <properties>), NOT the project/profile build properties.
 * The compiler level's property home is a build/profile <properties>; a
 * `maven.compiler.*` key inside a plugin's <properties> is a deployment value and
 * must not be read as — or rewritten into — the build compiler level.
 */
function _pluginPropertiesRanges(text) {
  const ranges = [];
  for (const b of _findPluginBlocks(text)) {
    const base = b.start + '<plugin>'.length;
    for (const m of b.inner.matchAll(/<properties\s*(?:>[\s\S]*?<\/properties\s*>|\/>)/g)) {
      ranges.push([base + m.index, base + m.index + m[0].length]);
    }
  }
  return ranges;
}

/**
 * Byte ranges of every live `<profiles>…</profiles>` block. Matched on the
 * comment-masked text (same length, so offsets line up), so a `<profiles>` or
 * `</profiles>` inside a comment neither opens nor closes a range.
 */
function _profilesRanges(text) {
  const live = _maskComments(text);
  const ranges = [];
  for (const m of live.matchAll(/<profiles(?:\s[^>]*)?(?<!\/)>[\s\S]*?<\/profiles\s*>/g)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

/** True when `<tag>` is declared live in a build/profile (non-plugin) `<properties>`. */
function _hasBuildProperty(text, tag) {
  const comments = _commentRanges(text);
  const pluginProps = _pluginPropertiesRanges(text);
  for (const m of text.matchAll(new RegExp(`<${_escapeRegExp(tag)}>`, 'g'))) {
    if (_inComment(m.index, comments)) continue;
    if (_inComment(m.index, pluginProps)) continue; // skip plugin/deployment props
    return true;
  }
  return false;
}

/** Replace `<tag>` body only in build/profile (non-plugin) `<properties>` (comment-safe, all sites). */
function _replaceBuildProperty(text, tag, newValue) {
  const comments = _commentRanges(text);
  const pluginProps = _pluginPropertiesRanges(text);
  const pat = new RegExp(`(<${_escapeRegExp(tag)}>)([^<]*)(</${_escapeRegExp(tag)}>)`, 'g');
  let changed = false;
  const out = text.replace(pat, (m, open, body, close, offset) => {
    if (_inComment(offset, comments) || _inComment(offset, pluginProps)) return m;
    if (body === newValue) return m;
    changed = true;
    return `${open}${newValue}${close}`;
  });
  return { text: out, changed };
}

/** Drop a build/profile (non-plugin) `<tag>...</tag>` line (comment-safe), leaving no blank gap. */
function _removeBuildProperty(text, tag) {
  const re = new RegExp(`(^|\\n)([ \\t]*)<${_escapeRegExp(tag)}>[^<]*</${_escapeRegExp(tag)}>[ \\t]*(?=\\n|$)`, 'g');
  const comments = _commentRanges(text);
  const pluginProps = _pluginPropertiesRanges(text);
  return text.replace(re, (m, lead, indent, offset) => {
    const at = offset + lead.length + indent.length;
    return (_inComment(at, comments) || _inComment(at, pluginProps)) ? m : '';
  });
}

/**
 * Strip every inline <source>/<target>/<release> from maven-compiler-plugin
 * blocks so properties become the single home for the level. `present` = the
 * plugin declared any level. Comment-safe; multi-block.
 * @returns {{text:string, present:boolean}}
 */
function _stripCompilerPluginLevels(text) {
  // Match a level tag's whole line (leading \n + indent + tag + trailing spaces,
  // not the next newline) so dropping one leaves no blank gap.
  const levelRe = /(^|\n)([ \t]*)<(?:source|target|release)>[^<]*<\/(?:source|target|release)>[ \t]*(?=\n|$)/g;
  const edits = [];
  let present = false;
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'maven-compiler-plugin') continue;
    const inner = b.inner;
    const cr = _commentRanges(inner);
    const hits = [];
    for (const m of inner.matchAll(levelRe)) {
      if (_inComment(m.index + m[1].length + m[2].length, cr)) continue;
      hits.push(m);
    }
    if (hits.length === 0) continue;
    present = true;
    let newInner = inner;
    // Splice last→first so earlier offsets stay valid.
    for (let i = hits.length - 1; i >= 0; i--) {
      const m = hits[i];
      newInner = newInner.slice(0, m.index) + newInner.slice(m.index + m[0].length);
    }
    edits.push({ start: b.start, end: b.end, full: `<plugin>${newInner}</plugin>` });
  }
  if (edits.length === 0) return { text, present };
  edits.sort((a, z) => z.start - a.start);
  let out = text;
  for (const ed of edits) out = out.slice(0, ed.start) + ed.full + out.slice(ed.end);
  return { text: out, present };
}

/** Replace the body of every live (non-comment) `<tag>` in `text`. */
function _replaceBodyLive(text, tag, value) {
  const cr = _commentRanges(text);
  return text.replace(new RegExp(`(<${tag}>)([^<]*)(</${tag}>)`, 'g'), (m, o, b, c, off) =>
    _inComment(off, cr) ? m : `${o}${value}${c}`);
}

/** Drop the whole line holding a live `<tag>...</tag>` (comment-safe). */
function _removeElementLine(text, tag) {
  const re = new RegExp(`(^|\\n)([ \\t]*)<${tag}>[^<]*</${tag}>[ \\t]*(?=\\n|$)`, 'g');
  const cr = _commentRanges(text);
  return text.replace(re, (m, lead, ind, off) =>
    _inComment(off + lead.length + ind.length, cr) ? m : '');
}

/** Convert a live `<from>...</from>` to `<to>value</to>` in place (keeps indent). */
function _convertElementLive(text, from, to, value) {
  const cr = _commentRanges(text);
  return text.replace(new RegExp(`(<${from}>)([^<]*)(</${from}>)`, 'g'), (m, o, b, c, off) =>
    _inComment(off, cr) ? m : `<${to}>${value}</${to}>`);
}

/** True when a level tag has a live occurrence anywhere in `inner`. */
function _liveHas(inner, tag) {
  const cr = _commentRanges(inner);
  for (const m of inner.matchAll(new RegExp(`<${tag}>`, 'g')))
    if (!_inComment(m.index, cr)) return true;
  return false;
}

/**
 * Bump inline maven-compiler-plugin levels in place, per block (stays in scope,
 * e.g. inside a <profile>): <release> bumped; <source>+<target> bumped; a lone
 * <target>/<source> converted to <release> (completing it).
 * @returns {{text:string, present:boolean, changes:string[]}}
 */
function _bumpInlineCompilerLevels(text, targetJava) {
  const changes = [];
  let present = false;
  const edits = [];
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'maven-compiler-plugin') continue;
    const hasSrc = _liveHas(b.inner, 'source');
    const hasTgt = _liveHas(b.inner, 'target');
    const hasRel = _liveHas(b.inner, 'release');
    if (!hasSrc && !hasTgt && !hasRel) continue;
    present = true;
    let inner = b.inner;
    if (hasRel) {
      inner = _replaceBodyLive(inner, 'release', targetJava);
      if (hasSrc) { inner = _removeElementLine(inner, 'source'); changes.push('removed inline <source> (superseded by <release>)'); }
      if (hasTgt) { inner = _removeElementLine(inner, 'target'); changes.push('removed inline <target> (superseded by <release>)'); }
      changes.push(`inline <release>=${targetJava}`);
    } else if (hasSrc && hasTgt) {
      inner = _replaceBodyLive(inner, 'source', targetJava);
      inner = _replaceBodyLive(inner, 'target', targetJava);
      changes.push(`inline <source>/<target>=${targetJava}`);
    } else if (hasTgt) {
      inner = _convertElementLive(inner, 'target', 'release', targetJava);
      changes.push(`inline <target> → <release>${targetJava}`);
    } else {
      inner = _convertElementLive(inner, 'source', 'release', targetJava);
      changes.push(`inline <source> → <release>${targetJava}`);
    }
    edits.push({ start: b.start, end: b.end, full: `<plugin>${inner}</plugin>` });
  }
  if (!edits.length) return { text, present, changes };
  edits.sort((a, z) => z.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.full + out.slice(e.end);
  return { text: out, present, changes };
}

/** True when a maven-compiler-plugin sets the level via <compilerArgs>/<compilerArgument> (-source/-target/--release). */
function _compilerArgsSetLevel(text) {
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'maven-compiler-plugin') continue;
    const cr = _commentRanges(b.inner);
    for (const m of b.inner.matchAll(/<compilerArg(?:s|ument)>([\s\S]*?)<\/compilerArg(?:s|ument)>/g)) {
      if (_inComment(m.index, cr)) continue;
      // Trailing `=` covers the `--release=17` form; `[\s<]`/$ the space-separated form.
      if (/(?:^|[\s>])-{1,2}(?:source|target|release)(?:[\s<=]|$)/.test(m[1])) return true;
    }
  }
  return false;
}

/** True when a test-compile level (testSource/testTarget/testRelease, prop or inline) is present. */
function _hasTestCompileLevel(text) {
  const cr = _commentRanges(text);
  for (const m of text.matchAll(/<(?:maven\.compiler\.)?test(?:Source|Target|Release)>/g))
    if (!_inComment(m.index, cr)) return true;
  return false;
}

/**
 * Post-condition WARN: any live `maven.compiler.{source,target,release}` PROPERTY still not
 * at the target is one we don't own (build props read target by now) — it's stale in a place
 * we don't rewrite (e.g. cloudHubDeployment <properties>). Surface it; don't touch it.
 * Property form only (bare inline is handled elsewhere, and a bare <target> is a CloudHub
 * target name); `${...}` values ride a property bump. Comment-safe.
 * @returns {string[]}
 */
function _staleCompilerLevelWarns(text, targetJava) {
  const warns = [];
  const cr = _commentRanges(text);
  for (const m of text.matchAll(/<(maven\.compiler\.(?:source|target|release))>([^<]*)<\/\1>/g)) {
    if (_inComment(m.index, cr)) continue;
    const val = m[2].trim();
    if (val && !val.startsWith('${') && val !== targetJava) {
      warns.push(`WARN: ${m[1]}=${val} left unchanged — not the build compiler level this script owns (e.g. inside a plugin/deployment <properties> like cloudHubDeployment); review whether it should target Java ${targetJava}`);
    }
  }
  return warns;
}

/**
 * WARN when maven-toolchains-plugin pins a `<jdk><version>` that isn't the target Java.
 * The toolchain picks the JDK regardless of JAVA_HOME, so a stale pin compiles on the old
 * JDK silently. Not rewritten (version/vendor is environment-specific). Comment-safe.
 * @returns {string[]}
 */
function _toolchainJdkWarns(text, targetJava) {
  const warns = [];
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'maven-toolchains-plugin') continue;
    const cr = _commentRanges(b.inner);
    for (const jm of b.inner.matchAll(/<jdk>([\s\S]*?)<\/jdk>/g)) {
      if (_inComment(jm.index, cr)) continue;
      const vm = jm[1].match(/<version>([^<]*)<\/version>/);
      const v = vm ? vm[1].trim() : '';
      if (v && !v.startsWith('${') && v !== targetJava) {
        warns.push(`WARN: maven-toolchains-plugin pins <jdk><version>${v}</version> — the build compiles under that JDK regardless of JAVA_HOME; review whether it should be Java ${targetJava}`);
      }
    }
  }
  return warns;
}

/**
 * WARN when maven-enforcer-plugin declares a live `<requireJavaVersion>` — its range may
 * reject the target JDK. Parsing ranges is error-prone, so flag for the agent to verify
 * rather than guess. Comment-safe.
 * @returns {string[]}
 */
function _enforcerJavaWarns(text, targetJava) {
  const warns = [];
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'maven-enforcer-plugin') continue;
    const cr = _commentRanges(b.inner);
    for (const m of b.inner.matchAll(/<requireJavaVersion>([\s\S]*?)<\/requireJavaVersion>/g)) {
      if (_inComment(m.index, cr)) continue;
      const vm = m[1].match(/<version>([^<]*)<\/version>/);
      const range = vm ? vm[1].trim() : '(unspecified)';
      warns.push(`WARN: maven-enforcer-plugin <requireJavaVersion>${range}</requireJavaVersion> present — verify its range permits Java ${targetJava} or the enforce check will fail the build`);
    }
  }
  return warns;
}

/**
 * Bump the Java compiler level to targetJava in place. Invariant: `release` never
 * coexists with `source`/`target`, and a lone target/source is completed. Level in
 * both plugin config and properties collapses to the property home; nothing
 * declared + Java present inserts release (unless <compilerArgs> sets it → warn).
 * @returns {{text:string, changes:string[]}}
 */
function normalizeCompilerLevel(text, targetJava, hasJavaSources) {
  const changes = [];
  let out = text;

  const propRel = _hasBuildProperty(out, 'maven.compiler.release');
  const propSrc = _hasBuildProperty(out, 'maven.compiler.source');
  const propTgt = _hasBuildProperty(out, 'maven.compiler.target');
  const hasProp = propRel || propSrc || propTgt;
  const hasInline = _bumpInlineCompilerLevels(out, targetJava).present;

  const bumpProps = () => {
    const bump = (tag) => {
      const r = _replaceBuildProperty(out, tag, targetJava);
      out = r.text;
      if (r.changed) changes.push(`${tag}=${targetJava}`);
    };
    if (propRel) {
      bump('maven.compiler.release');
      for (const t of ['maven.compiler.source', 'maven.compiler.target']) {
        if (_hasBuildProperty(out, t)) { out = _removeBuildProperty(out, t); changes.push(`removed ${t} (superseded by release)`); }
      }
    } else {
      for (const t of ['maven.compiler.source', 'maven.compiler.target']) {
        if (_hasBuildProperty(out, t)) bump(t);
        else { const ins = insertProperty(out, t, targetJava); if (ins.inserted) { out = ins.text; changes.push(`${t}=${targetJava} (inserted)`); } }
      }
    }
  };

  if (_compilerArgsSetLevel(out)) {
    // Fronts every branch: if <compilerArgs> sets the level, bumping a coexisting
    // property/inline level would make javac reject the build (release vs source/target).
    // Leave it and WARN for manual reconciliation.
    changes.push(`WARN: compiler level set via <compilerArgs> (-source/-target/--release) — not auto-bumped; any declared maven.compiler.* / inline level left unchanged to avoid a -source/-target vs --release conflict; verify it targets Java ${targetJava}`);
  } else if (hasInline && hasProp) {
    // Level declared in two mechanisms — the one shape an in-place bump could leave
    // as `release` beside `source`/`target`. Collapse into the property home.
    const s = _stripCompilerPluginLevels(out);
    out = s.text;
    changes.push('collapsed inline maven-compiler-plugin level into properties (declared in both)');
    bumpProps();
  } else if (hasInline) {
    const inl = _bumpInlineCompilerLevels(out, targetJava);
    out = inl.text;
    changes.push(...inl.changes);
  } else if (hasProp) {
    bumpProps();
  } else if (hasJavaSources) {
    const ins = insertProperty(out, 'maven.compiler.release', targetJava);
    if (ins.inserted) { out = ins.text; changes.push(`maven.compiler.release=${targetJava} (inserted)`); }
  }

  if (_hasTestCompileLevel(out)) {
    changes.push(`WARN: test-compile level (testSource/testTarget/testRelease) present — not auto-bumped; verify it targets Java ${targetJava}`);
  }

  // Post-condition: any maven.compiler.* still not at target is one we don't own
  // (plugin/deployment <properties>, etc.) — surface it, don't rewrite it.
  changes.push(..._staleCompilerLevelWarns(out, targetJava));

  return { text: out, changes };
}

// ---------- Runtime + Java bump (edit_pom + edit_mule_artifact) ----------

/**
 * @param {string} pomPath
 * @param {string} targetMule
 * @param {string} targetJava
 * @param {string|null} muleMavenPlugin Resolved latest MMP version (Step 11a),
 *   or null/empty to leave <mule.maven.plugin.version> untouched.
 * @param {Array<object>} log Mutated with per-file status entries.
 */
export function editPomRuntime(pomPath, targetMule, targetJava, muleMavenPlugin, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return;
  }
  let text = _read(pomPath);
  const original = text;
  const changes = [];

  // Java-related tags: bumped in place only if present, never inserted when
  // absent. The maven.compiler.* level is owned by normalizeCompilerLevel below
  // (which handles inline plugin config + insert), so it's not in this loop.
  const tags = [
    ['javaVersion', targetJava],
    ['java.version', targetJava],
    ['jdk.version', targetJava],
  ];
  for (const [tag, val] of tags) {
    const r = replaceElement(text, tag, val);
    if (r.changed) {
      text = r.text;
      changes.push(`${tag}=${val}`);
    }
  }

  // <app.runtime> is the one runtime property we always want present — bump it
  // if declared, otherwise insert it into <properties>.
  const rtReplace = replaceElement(text, 'app.runtime', targetMule);
  if (rtReplace.changed) {
    text = rtReplace.text;
    changes.push(`app.runtime=${targetMule}`);
  } else {
    const rtInsert = insertProperty(text, 'app.runtime', targetMule);
    if (rtInsert.inserted) {
      text = rtInsert.text;
      changes.push(`app.runtime=${targetMule} (inserted)`);
    }
  }

  const mmp = muleMavenPlugin;
  if (mmp) {
    // Prefer the property form: bump <mule.maven.plugin.version> if declared.
    const rr = replaceElement(text, 'mule.maven.plugin.version', mmp);
    if (rr.changed) {
      text = rr.text;
      changes.push(`mule.maven.plugin.version=${mmp}`);
    } else {
      // No such property. If the plugin pins its version as a LITERAL inside the
      // <plugin> block, edit that in place (same writer the Step 3c baseline uses);
      // otherwise insert the property.
      const lit = _setPluginVersionInText(text, {
        groupId: 'org.mule.tools.maven',
        artifactId: 'mule-maven-plugin',
        version: mmp,
      });
      if (lit.changed) {
        text = lit.text;
        changes.push(`mule-maven-plugin <version>=${mmp} (literal)`);
      } else {
        const ins = insertProperty(text, 'mule.maven.plugin.version', mmp);
        if (ins.inserted) {
          text = ins.text;
          changes.push(`mule.maven.plugin.version=${mmp} (inserted)`);
        }
      }
    }
  } else {
    log.push({
      file: pomPath,
      status: 'warn',
      reason: 'no mule-maven-plugin version supplied (Step 11a) — leaving <mule.maven.plugin.version> unchanged',
    });
  }

  // Normalize the compiler level (properties + inline plugin config) to targetJava
  // in one non-conflicting home. Insert only matters when Java is compiled — a
  // missing level makes javac fall back to a default newer JDKs reject.
  const projectDir = path.dirname(pomPath);
  const hasJavaSources =
    _hasJavaFiles(path.join(projectDir, 'src/main/java')) ||
    _hasJavaFiles(path.join(projectDir, 'src/test/java'));
  // Always propagate lvl.changes — a warn-only outcome (compilerArgs/test level)
  // records a message without mutating text and must still surface.
  const lvl = normalizeCompilerLevel(text, targetJava, hasJavaSources);
  text = lvl.text;
  changes.push(...lvl.changes);

  // JDK-selection gating we don't rewrite — surface as WARNs (toolchains pin, enforcer range).
  changes.push(..._toolchainJdkWarns(text, targetJava));
  changes.push(..._enforcerJavaWarns(text, targetJava));

  if (text !== original) {
    _write(pomPath, text);
    log.push({ file: pomPath, status: 'applied', changes });
  } else {
    // Keep `changes`: a WARN-only outcome (stale compiler level in a deployment
    // <properties>, toolchains/enforcer pins) mutates nothing but must still surface.
    log.push({ file: pomPath, status: 'no-op', changes });
  }
}

/**
 * Truncate a Mule runtime version to its `x.y.0` feature line for
 * `minMuleVersion`, which declares the app's required features by the MINOR
 * line, not the patch (4.9.19 → 4.9.0). This matches how ACB and Studio write
 * the manifest, and the Introspection Service depends on the minor-line form.
 * `<app.runtime>` keeps the full patch. Returns the input unchanged if it
 * doesn't parse as `major.minor.patch...`.
 * @param {string} v e.g. "4.9.19"
 * @returns {string} e.g. "4.9.0"
 */
function _featureLineVersion(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\./);
  return m ? `${m[1]}.${m[2]}.0` : v;
}

/**
 * @param {string} artifactPath
 * @param {string} targetMule
 * @param {string} targetJava
 * @param {Array<object>} log
 */
export function editMuleArtifact(artifactPath, targetMule, targetJava, log) {
  if (!existsSync(artifactPath)) {
    log.push({ file: artifactPath, status: 'error', reason: 'mule-artifact.json not found' });
    return;
  }
  const artifact = JSON.parse(_read(artifactPath));
  const changes = [];

  // minMuleVersion is the x.y.0 feature line (see _featureLineVersion), NOT the
  // full patch — this is the platform-correct form (ACB/Studio write it this way
  // and the Introspection Service depends on it). <app.runtime> (editPomRuntime)
  // keeps the full patch. The one hazard of the floor is that MUnit's embedded
  // test runtime otherwise defaults to minMuleVersion, so a 4.9.0 floor would
  // boot the 4.9.0 runtime whose mule-sdk-api enum lacks newer JavaVersion
  // constants (e.g. JAVA_25) and fail connector extension-model parsing; that is
  // handled separately by pinning <runtimeVersion>${app.runtime}</runtimeVersion>
  // in the munit-maven-plugin config (see editMunitRuntimeVersion).
  const minMule = _featureLineVersion(targetMule);
  if (artifact.minMuleVersion !== minMule) {
    artifact.minMuleVersion = minMule;
    changes.push(`minMuleVersion=${minMule}`);
  }

  // Set javaSpecificationVersions to exactly the target Java. This is a REPLACE,
  // not an append: an upgrade drops the EOL Java the app used to support (e.g.
  // moving to 17 must not leave a stale "8" claiming the app still runs on it).
  // Also covers the insert-if-absent case for a manifest that omits it entirely.
  const existing = artifact.javaSpecificationVersions;
  if (!Array.isArray(existing) || existing.length !== 1 || existing[0] !== targetJava) {
    artifact.javaSpecificationVersions = [targetJava];
    changes.push(`javaSpecificationVersions=[${targetJava}]`);
  }

  if (changes.length > 0) {
    _write(artifactPath, JSON.stringify(artifact, null, 2) + '\n');
    log.push({ file: artifactPath, status: 'applied', changes });
  } else {
    log.push({ file: artifactPath, status: 'no-op', changes: [] });
  }
}

// ---------- Connector pin ----------

// Minimal <element><child>…</child></element> plucker; regex-based, relies on
// well-formed Maven pom.xml (elements only, no namespaces on Maven POM tags).
function _findDependencyBlocks(text) {
  const blocks = [];
  const comments = _commentRanges(text);
  const depRe = /<dependency>([\s\S]*?)<\/dependency>/g;
  const matches = text.matchAll(depRe);
  for (const m of matches) {
    if (_inComment(m.index, comments)) continue; // skip commented-out dependencies
    blocks.push({ start: m.index, end: m.index + m[0].length, inner: m[1], full: m[0] });
  }
  return blocks;
}

function _pluckChild(inner, tag) {
  const m = inner.match(new RegExp(`<${_escapeRegExp(tag)}>([^<]*)</${_escapeRegExp(tag)}>`));
  return m ? m[1].trim() : '';
}

/**
 * Bump connector `<version>` in pom.xml for matching groupId+artifactId.
 * Handles inline `<version>x.y.z</version>` and `${prop}` references.
 * @param {string} pomPath
 * @param {{groupId:string, assetId:string, version:string}} gav
 * @param {Array<object>} log
 */
export function editPomDependency(pomPath, gav, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return;
  }
  let text;
  try {
    text = _read(pomPath);
  } catch (e) {
    log.push({ file: pomPath, status: 'error', reason: `read failed: ${e.message}` });
    return;
  }

  const { groupId, assetId, version: newVersion } = gav;
  const blocks = _findDependencyBlocks(text);

  let matched = null;
  for (const b of blocks) {
    if (_pluckChild(b.inner, 'groupId') === groupId && _pluckChild(b.inner, 'artifactId') === assetId) {
      matched = b;
      break;
    }
  }

  if (!matched) {
    log.push({ file: pomPath, status: 'error', reason: `dependency ${groupId}:${assetId} not found` });
    return;
  }

  const vMatch = matched.inner.match(/<version>([^<]*)<\/version>/);
  if (!vMatch) {
    log.push({
      file: pomPath,
      status: 'error',
      reason: `${groupId}:${assetId} missing <version> element`,
    });
    return;
  }
  const vText = vMatch[1].trim();

  // Property reference like ${s3.connector.version}
  const propRefMatch = vText.match(/^\$\{([^}]+)\}$/);
  if (propRefMatch) {
    const propName = propRefMatch[1];
    // Find the property in <properties>
    const propsMatch = text.match(/<properties>([\s\S]*?)<\/properties>/);
    if (!propsMatch) {
      log.push({
        file: pomPath,
        status: 'error',
        reason: `<version> references property \${${propName}} but <properties> block not found`,
      });
      return;
    }
    const propTagRe = new RegExp(`<${_escapeRegExp(propName)}>([^<]*)</${_escapeRegExp(propName)}>`);
    const propBodyMatch = propsMatch[1].match(propTagRe);
    if (!propBodyMatch) {
      log.push({
        file: pomPath,
        status: 'error',
        reason: `property ${propName} not found in <properties>`,
      });
      return;
    }
    const oldVersion = propBodyMatch[1].trim();
    if (oldVersion === newVersion) {
      log.push({ file: pomPath, status: 'no-op', from: oldVersion, to: newVersion });
      return;
    }
    // Replace inside <properties>
    const propsStart = propsMatch.index + '<properties>'.length;
    const propsBody = propsMatch[1];
    const newPropsBody = propsBody.replace(
      propTagRe,
      () => `<${propName}>${newVersion}</${propName}>`,
    );
    const newText = text.slice(0, propsStart) + newPropsBody + text.slice(propsStart + propsBody.length);
    _write(pomPath, newText);
    log.push({ file: pomPath, status: 'ok', from: oldVersion, to: newVersion });
    return;
  }

  // Composite / nested version (e.g. ${major}.${minor}.${patch}, 1.7.${patch}).
  // Map the target back onto the component properties deterministically and bump
  // each — never overwrite the composite expression with a literal (that would
  // destroy the property structure the POM deliberately uses). If it can't be
  // mapped cleanly, warn and leave it for the operator rather than guess.
  if (/\$\{[^}]+\}/.test(vText)) {
    const decomposed = decomposeComposite(vText, newVersion);
    if (!decomposed) {
      log.push({ file: pomPath, status: 'warn', reason: `composite version ${vText} could not be mapped to target ${newVersion} (irregular shape) — left unchanged, bump its component properties by hand` });
      return;
    }
    let changed = false;
    for (const [name, val] of Object.entries(decomposed)) {
      if (setProperty(pomPath, name, val, log)) changed = true;
    }
    log.push({ file: pomPath, status: changed ? 'ok' : 'no-op', from: vText, to: newVersion, properties: decomposed });
    return;
  }

  // Inline version
  const oldVersion = vText;
  if (oldVersion === newVersion) {
    log.push({ file: pomPath, status: 'no-op', from: oldVersion, to: newVersion });
    return;
  }
  const innerNew = matched.inner.replace(/<version>[^<]*<\/version>/, () => `<version>${newVersion}</version>`);
  const newFull = `<dependency>${innerNew}</dependency>`;
  const newText = text.slice(0, matched.start) + newFull + text.slice(matched.end);
  _write(pomPath, newText);
  log.push({ file: pomPath, status: 'ok', from: oldVersion, to: newVersion });
}

// ---------- Plugin version pin ----------

function _findPluginBlocks(text) {
  const blocks = [];
  const comments = _commentRanges(text);
  const re = /<plugin>([\s\S]*?)<\/plugin>/g;
  for (const m of text.matchAll(re)) {
    if (_inComment(m.index, comments)) continue; // skip commented-out plugins
    blocks.push({ start: m.index, end: m.index + m[0].length, inner: m[1], full: m[0] });
  }
  return blocks;
}

/**
 * Text-level transform: set the LITERAL `<version>` of every `<plugin>` block
 * matching artifactId (+ groupId when declared) to `newVersion`. Rewrites ONLY
 * the version inside matched plugin blocks — never a bare `<version>` elsewhere
 * — so POMs with multiple plugin blocks (build/plugins + pluginManagement) stay
 * safe. A `${property}` version is left untouched (that is the -D path).
 * @param {string} text
 * @param {{groupId?:string, artifactId:string, version:string}} target
 * @returns {{text:string, changed:boolean, matched:boolean, results:Array<object>}}
 */
function _setPluginVersionInText(text, target) {
  const { groupId, artifactId, version: newVersion } = target;
  const blocks = _findPluginBlocks(text);
  const matches = blocks.filter((b) => {
    if (_pluckChild(b.inner, 'artifactId') !== artifactId) return false;
    const gid = _pluckChild(b.inner, 'groupId');
    return !groupId || !gid || gid === groupId;
  });

  let changed = false;
  const results = [];
  // Rebuild the document back-to-front so earlier edits don't shift later offsets.
  for (const b of [...matches].sort((a, c) => c.start - a.start)) {
    const vMatch = b.inner.match(/<version>([^<]*)<\/version>/);
    if (!vMatch) {
      results.push({ status: 'skip', reason: 'no <version> in plugin block' });
      continue;
    }
    const vText = vMatch[1].trim();
    if (/^\$\{[^}]+\}$/.test(vText)) {
      results.push({ status: 'skip', from: vText, reason: 'version is a ${property} — override with -D instead' });
      continue;
    }
    if (vText === newVersion) {
      results.push({ status: 'no-op', from: vText, to: newVersion });
      continue;
    }
    const innerNew = b.inner.replace(/<version>[^<]*<\/version>/, () => `<version>${newVersion}</version>`);
    text = text.slice(0, b.start) + `<plugin>${innerNew}</plugin>` + text.slice(b.end);
    changed = true;
    results.push({ status: 'ok', from: vText, to: newVersion });
  }
  return { text, changed, matched: matches.length > 0, results };
}

/**
 * Text-level transform: set the LITERAL `<version>` of every `<dependency>`
 * block matching artifactId (+ groupId when declared) to `newVersion`. Same
 * contract as `_setPluginVersionInText` but for dependency blocks — rewrites
 * back-to-front, skips `${property}` versions (those ride a shared property that
 * is bumped separately), and never touches a bare `<version>` elsewhere.
 * @param {string} text
 * @param {{groupId?:string, artifactId:string, version:string}} target
 * @returns {{text:string, changed:boolean, matched:boolean, results:Array<object>}}
 */
function _setDependencyVersionInText(text, target) {
  const { groupId, artifactId, version: newVersion } = target;
  const blocks = _findDependencyBlocks(text);
  const matches = blocks.filter((b) => {
    if (_pluckChild(b.inner, 'artifactId') !== artifactId) return false;
    const gid = _pluckChild(b.inner, 'groupId');
    return !groupId || !gid || gid === groupId;
  });

  let changed = false;
  const results = [];
  for (const b of [...matches].sort((a, c) => c.start - a.start)) {
    const vMatch = b.inner.match(/<version>([^<]*)<\/version>/);
    if (!vMatch) {
      results.push({ status: 'skip', reason: 'no <version> in dependency block' });
      continue;
    }
    const vText = vMatch[1].trim();
    if (/^\$\{[^}]+\}$/.test(vText)) {
      results.push({ status: 'skip', from: vText, reason: 'version is a ${property} — bumped via the property' });
      continue;
    }
    if (vText === newVersion) {
      results.push({ status: 'no-op', from: vText, to: newVersion });
      continue;
    }
    const innerNew = b.inner.replace(/<version>[^<]*<\/version>/, () => `<version>${newVersion}</version>`);
    text = text.slice(0, b.start) + `<dependency>${innerNew}</dependency>` + text.slice(b.end);
    changed = true;
    results.push({ status: 'ok', from: vText, to: newVersion });
  }
  return { text, changed, matched: matches.length > 0, results };
}

/**
 * Bump every MUnit version site in pom.xml to `version`, deterministically.
 *
 * MUnit spreads across several shapes, and a real pom can mix them (a
 * `<munit.version>` property that some artifacts reference and others ignore in
 * favour of a hardcoded literal — seen in the wild). This bumps every version
 * site in one pass so none is left stale:
 *   - the `<munit.version>` property (if declared),
 *   - the `munit-maven-plugin` `<plugin>` block's literal version,
 *   - the `munit-runner` / `munit-tools` `<dependency>` blocks' literal versions,
 *   - any property referenced by a MUnit `${prop}` version (deps or plugin),
 *     whatever it is named — e.g. `<munit-runner.version>` /
 *     `<munit-tools.version>` or a custom `<munit.plugin.version>` — so a
 *     property-driven pom under a non-`munit.version` name isn't silently skipped.
 * The literal writers skip `${property}` versions; the reference pass bumps the
 * property those refs point at (mirrors the follow in `editPomDependency`). Per the MUnit-in-Maven docs the
 * groupIds differ: the `munit-maven-plugin` is `com.mulesoft.munit.tools`, while
 * the `munit-runner` / `munit-tools` dependencies are `com.mulesoft.munit`.
 *
 * @param {string} pomPath
 * @param {string|null} version Latest MUnit resolved live (Step 11a), or null/empty to skip.
 * @param {Array<object>} log Mutated with a per-file status entry.
 */
export function editMunitVersion(pomPath, version, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return;
  }
  if (!version) {
    log.push({ file: pomPath, status: 'warn', reason: 'no MUnit version supplied (Step 11a) — leaving MUnit versions unchanged' });
    return;
  }
  let text = _read(pomPath);
  const original = text;
  const changes = [];
  const PLUGIN_GROUP = 'com.mulesoft.munit.tools'; // munit-maven-plugin
  const DEP_GROUP = 'com.mulesoft.munit';          // munit-runner / munit-tools

  const prop = replaceElement(text, 'munit.version', version);
  if (prop.changed) {
    text = prop.text;
    changes.push(`munit.version=${version}`);
  }

  const plug = _setPluginVersionInText(text, { groupId: PLUGIN_GROUP, artifactId: 'munit-maven-plugin', version });
  if (plug.changed) {
    text = plug.text;
    changes.push(`munit-maven-plugin <version>=${version} (literal)`);
  }

  for (const artifactId of ['munit-runner', 'munit-tools']) {
    const dep = _setDependencyVersionInText(text, { groupId: DEP_GROUP, artifactId, version });
    if (dep.changed) {
      text = dep.text;
      changes.push(`${artifactId} <version>=${version} (literal)`);
    }
  }

  // The literal passes above skip ${...} versions, so follow every MUnit
  // ${prop} reference to its property and bump that (deps or plugin, whatever
  // the property is named). Each property bumped once — a shared one is one edit.
  const refProps = []; // { propName, from }
  // munit-runner / munit-tools dependency <version> refs.
  for (const b of _findDependencyBlocks(text)) {
    if (_pluckChild(b.inner, 'groupId') !== DEP_GROUP) continue;
    const artifactId = _pluckChild(b.inner, 'artifactId');
    if (artifactId !== 'munit-runner' && artifactId !== 'munit-tools') continue;
    const refMatch = _pluckChild(b.inner, 'version').match(/^\$\{([^}]+)\}$/);
    if (refMatch) refProps.push({ propName: refMatch[1], from: artifactId });
  }
  // munit-maven-plugin <version> ref.
  for (const b of _findPluginBlocks(text)) {
    if (_pluckChild(b.inner, 'artifactId') !== 'munit-maven-plugin') continue;
    const gid = _pluckChild(b.inner, 'groupId');
    if (gid && gid !== PLUGIN_GROUP) continue;
    const refMatch = _pluckChild(b.inner, 'version').match(/^\$\{([^}]+)\}$/);
    if (refMatch) refProps.push({ propName: refMatch[1], from: 'munit-maven-plugin' });
  }

  const bumpedProps = new Set(['munit.version']); // already handled above
  for (const { propName, from } of refProps) {
    if (bumpedProps.has(propName)) continue;
    bumpedProps.add(propName);
    const ref = replaceElement(text, propName, version);
    if (ref.changed) {
      text = ref.text;
      changes.push(`${propName}=${version} (property ref from ${from})`);
    }
  }

  if (text !== original) {
    _write(pomPath, text);
    log.push({ file: pomPath, status: 'applied', changes });
  } else {
    log.push({ file: pomPath, status: 'no-op', changes: [] });
  }
}

const RUNTIME_VERSION_PROPERTY = 'app.runtime';
const RUNTIME_VERSION_REF = `\${${RUNTIME_VERSION_PROPERTY}}`;
const RUNTIME_VERSION_ELEMENT = `<runtimeVersion>${RUNTIME_VERSION_REF}</runtimeVersion>`;
const DEFAULT_EXECUTION_ID = 'default'; // Maven's id for an <execution> that declares none

const EMPTY_RUNTIME_VERSION = /<runtimeVersion>\s*<\/runtimeVersion>|<runtimeVersion\s*\/>/;

const RUNTIME_VERSION_KIND = Object.freeze({
  PROPERTY_REFERENCE: 'property-reference',
  LITERAL_PIN: 'literal-pin',
  EMPTY: 'empty',
  UNRECOGNIZED: 'unrecognized',
  ABSENT: 'absent',
});

/**
 * Declare each of `names` in the pom's own `<properties>` as `value`, when the pom
 * does not already declare it. Used when a version `${prop}` is declared in a shared
 * ANCESTOR pom: the child's declaration wins (Maven nearest-wins, resolved against the
 * effective model), so the version can be switched without editing the shared ancestor
 * (the same child-override Step 14 relies on for `<app.runtime>`). A name the pom
 * already declares is left alone — its own writer owns it.
 *
 * @param {string} pomPath
 * @param {string[]} names Property names to declare.
 * @param {string} value
 * @param {Array<object>} log Mutated with a status entry per name.
 */
export function insertPropertyOverrides(pomPath, names, value, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return;
  }
  let text = _read(pomPath);
  const original = text;
  for (const name of names) {
    // Project-level <properties> only: an override inside a profile would apply
    // only while that profile is active, leaving the ancestor's value in effect.
    const r = insertProperty(text, name, value, { topLevelOnly: true });
    if (r.inserted) {
      text = r.text;
      log.push({ file: pomPath, status: 'inserted', property: name, to: value });
    } else if (r.reason === 'exists') {
      log.push({ file: pomPath, status: 'no-op', property: name, reason: 'already declared in this pom\'s <properties>' });
    } else {
      log.push({ file: pomPath, status: 'error', property: name, reason: 'no <project> element to add a <properties> override to' });
    }
  }
  if (text !== original) _write(pomPath, text);
}

/**
 * Pin the munit-maven-plugin's embedded test runtime to the target runtime.
 *
 * Why required: MUnit picks its runtime from <runtimeVersion>, else falls back
 * to minMuleVersion. We write minMuleVersion as the x.y.0 feature line, so that
 * fallback boots the x.y.0 runtime — whose bundled mule-sdk-api JavaVersion enum
 * can lack newer constants (e.g. JAVA_25). Connectors compiled against the target
 * patch then throw EnumConstantNotPresentException and MUnit never runs. Pinning
 * runtimeVersion forces the test runtime to match the deploy runtime.
 *
 * Every munit-maven-plugin block is handled, and within each block every place a
 * <runtimeVersion> can be declared:
 * - Plugin level: a ${prop} reference has its property bumped to targetRuntime; an
 *   empty element is filled and a missing one inserted as ${app.runtime}; a literal
 *   pin, or one with an unrecognized shape (e.g. with attributes), is left untouched,
 *   with a warn unless it already equals targetRuntime.
 * - Each <execution>'s <configuration>: the same rules, because Maven gives it
 *   precedence over the plugin level when that execution runs (e.g. `mvn test`) —
 *   except a missing one stays missing, since the execution inherits the plugin level.
 * - A pluginManagement block is overridden by a <plugins> block outside <profiles>
 *   (or in an activeByDefault profile), because Maven uses that one instead: its
 *   execution is skipped when such a block declares the same execution id with its
 *   own <runtimeVersion>, and a stale plugin-level pin is a no-op, not a warn, when
 *   such a block exists (it always ends with a plugin-level <runtimeVersion>).
 * No-op if the plugin is absent.
 *
 * @param {string} pomPath
 * @param {string|null} targetRuntime Target runtime (`.mule.to`, the full patch);
 *   used only to bump a `${prop}`-referenced `<runtimeVersion>`. When absent, a
 *   property-referenced pin is left unchanged (with a warn).
 * @param {Array<object>} log Mutated with a per-file status entry.
 */
export function editMunitRuntimeVersion(pomPath, targetRuntime, log) {
  const logEntry = (fields) => ({ file: pomPath, ...fields });

  if (!existsSync(pomPath)) {
    log.push(logEntry({ status: 'error', reason: 'pom.xml not found' }));
    return;
  }
  const text = _read(pomPath);

  const munitBlocks = _findPluginBlocks(text).filter(_isMunitPlugin);
  if (munitBlocks.length === 0) {
    log.push(logEntry({ status: 'no-op', reason: 'munit-maven-plugin block not found' }));
    return;
  }

  // A pluginManagement block's pins are overridden by a <plugins> block that always applies (outside <profiles>, or in
  // an activeByDefault profile). A non-default profile doesn't count: a plain `mvn test` doesn't activate it, so the
  // managed pin still applies.
  // - Its executions: overridden when such a block declares the same execution id with its own <runtimeVersion>.
  // - Its plugin level: overridden whenever such a block exists, because every non-managed block ends this run with a
  //   plugin-level <runtimeVersion> of its own (kept, filled or inserted).
  const managedRanges = _sectionRanges(text, 'pluginManagement');
  const optionalProfileRanges = _sectionRanges(text, 'profile').filter(([start, end]) => !_isActiveByDefault(text.slice(start, end)));
  const isWithin = (ranges, block) => ranges.some(([start, end]) => block.start >= start && block.end <= end);
  const isManaged = (block) => isWithin(managedRanges, block);
  const alwaysApplyingBlocks = munitBlocks.filter((block) => !isManaged(block) && !isWithin(optionalProfileRanges, block));
  const overriddenExecutionIds = new Set(
    alwaysApplyingBlocks
      .flatMap((block) => _findExecutions(block.inner))
      .filter((execution) => _classifyRuntimeVersion(execution.blankedBody).kind !== RUNTIME_VERSION_KIND.ABSENT)
      .map((execution) => execution.id)
  );

  // Classify every block first. The log follows document order, block by block; the property bumps come last.
  const blockPlans = munitBlocks.map((block, index) =>
    _planMunitBlock(block, {
      blockLabel: munitBlocks.length > 1 ? `block ${index + 1} of ${munitBlocks.length}` : '',
      targetRuntime,
      skipExecutionIds: isManaged(block) ? overriddenExecutionIds : undefined,
      pluginLevelOverridden: isManaged(block) && alwaysApplyingBlocks.length > 0,
    })
  );
  const entries = blockPlans.flatMap((plan) => plan.entries);
  const propertiesToBump = new Set(blockPlans.flatMap((plan) => plan.propertiesToBump));

  // Apply the edits last block to first, so earlier blocks' offsets stay valid.
  let newText = text;
  const blocksToEdit = blockPlans.filter((plan) => plan.insertAtPluginLevel || plan.fillExecutions);
  for (const { block, insertAtPluginLevel, fillExecutions } of [...blocksToEdit].reverse()) {
    let inner = block.inner;
    if (fillExecutions) inner = _fillEmptyExecutionRuntimeVersions(inner);
    if (insertAtPluginLevel) inner = _addRuntimeVersion(inner);
    newText = _replacePluginInner(newText, block, inner);
  }
  if (blocksToEdit.length > 0 && targetRuntime) propertiesToBump.add(RUNTIME_VERSION_PROPERTY);

  for (const propertyName of propertiesToBump) {
    const bump = _bumpReferencedProperty(newText, propertyName, targetRuntime);
    newText = bump.text;
    entries.push(bump.entry);
  }

  if (newText !== text) _write(pomPath, newText);
  log.push(...entries.map(logEntry));
}

function _isMunitPlugin(pluginBlock) {
  return _pluckChild(pluginBlock.inner, 'artifactId') === 'munit-maven-plugin';
}

// [start, end) of each <tag>…</tag> section, ignoring comments.
function _sectionRanges(text, tag) {
  const blanked = _blankOutComments(text);
  return [...blanked.matchAll(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'))].map((m) => [m.index, m.index + m[0].length]);
}

function _isActiveByDefault(profileXml) {
  return /<activeByDefault>\s*true\s*<\/activeByDefault>/.test(_blankOutComments(profileXml));
}

// What to log, which properties to bump and what to edit for one MUnit block: its plugin level, then each execution.
// Executions in skipExecutionIds are overridden elsewhere, so they are not checked. When pluginLevelOverridden, a
// stale plugin-level pin is logged as a no-op instead of a warn, since a <plugins> block's value replaces it.
function _planMunitBlock(block, { blockLabel, targetRuntime, skipExecutionIds = new Set(), pluginLevelOverridden = false }) {
  const blockPlan = { block, entries: [], propertiesToBump: [], insertAtPluginLevel: false, fillExecutions: false };
  const addScope = (scopeXml, { executionId, overridden = false } = {}) => {
    const label = _scopeLabel(blockLabel, executionId);
    const isExecution = executionId !== undefined;
    const { entry, propertyToBump, needsEdit } = _planScope(_classifyRuntimeVersion(scopeXml), { label, isExecution, overridden, targetRuntime });
    if (entry) blockPlan.entries.push(entry);
    if (propertyToBump) blockPlan.propertiesToBump.push(propertyToBump);
    return needsEdit;
  };

  blockPlan.insertAtPluginLevel = addScope(_pluginLevelView(block.inner), { overridden: pluginLevelOverridden });
  for (const execution of _findExecutions(block.inner)) {
    if (skipExecutionIds.has(execution.id)) continue;
    if (addScope(execution.blankedBody, { executionId: execution.id })) blockPlan.fillExecutions = true;
  }
  return blockPlan;
}

// Log-message suffix naming where the <runtimeVersion> is, e.g. ' [block 2 of 3, execution "test"]'; '' for the plugin level of a single block.
function _scopeLabel(blockLabel, executionId) {
  const parts = [blockLabel, executionId !== undefined && `execution "${executionId}"`].filter(Boolean);
  return parts.length > 0 ? ` [${parts.join(', ')}]` : '';
}

// Decides what to do with one <runtimeVersion> (plugin level or an execution): log it, bump its property, or fill/insert it.
// A stale pin is a warn, unless `overridden` (a <plugins> block replaces it), in which case it has no effect and is a no-op.
function _planScope(declared, { label, isExecution, overridden, targetRuntime }) {
  const leftUntouched = (status, why, advice = '') => ({ status, reason: `${why} — left untouched${advice}${label}` });
  const overrides = isExecution ? ', which overrides the plugin-level value during mvn test' : '';
  const advice = `; update or remove it to test on ${targetRuntime ?? 'the upgraded runtime'}`;
  const runtimeVersionSet = (how) => ({ status: 'applied', changes: [`munit-maven-plugin <runtimeVersion>=${RUNTIME_VERSION_REF} (${how})${label}`] });
  const stalePin = (what) =>
    overridden
      ? leftUntouched('no-op', `${what}, but a <plugins> block overrides it`)
      : leftUntouched('warn', `${what}${overrides}`, advice);

  switch (declared.kind) {
    case RUNTIME_VERSION_KIND.PROPERTY_REFERENCE:
      if (targetRuntime) return { propertyToBump: declared.propertyName };
      return { entry: leftUntouched('warn', `runtimeVersion references \${${declared.propertyName}} but no target runtime was supplied`) };
    case RUNTIME_VERSION_KIND.LITERAL_PIN: {
      if (declared.value === targetRuntime) return { entry: leftUntouched('no-op', `runtimeVersion is already pinned to ${targetRuntime}`) };
      return { entry: stalePin(`runtimeVersion is pinned to ${declared.value}`) };
    }
    case RUNTIME_VERSION_KIND.UNRECOGNIZED:
      // Its value can't be read, so it may be a stale pin: same treatment as a literal pin at both levels.
      return { entry: stalePin('runtimeVersion has an unrecognized shape') };
    case RUNTIME_VERSION_KIND.EMPTY:
      return { entry: runtimeVersionSet('filled'), needsEdit: true };
    case RUNTIME_VERSION_KIND.ABSENT:
      if (isExecution) return {}; // inherits the plugin-level value
      return { entry: runtimeVersionSet('inserted'), needsEdit: true };
    default:
      throw new Error(`unhandled runtimeVersion kind: ${declared.kind}`);
  }
}

// Classify the <runtimeVersion> in one scope's XML (the plugin-level view or one execution body).
function _classifyRuntimeVersion(scopeXml) {
  if (EMPTY_RUNTIME_VERSION.test(scopeXml)) return { kind: RUNTIME_VERSION_KIND.EMPTY };
  const simpleElement = scopeXml.match(/<runtimeVersion>([^<]*)<\/runtimeVersion>/);
  if (simpleElement) {
    const reference = simpleElement[1].trim().match(/^\$\{([^}]+)\}$/);
    return reference
      ? { kind: RUNTIME_VERSION_KIND.PROPERTY_REFERENCE, propertyName: reference[1] }
      : { kind: RUNTIME_VERSION_KIND.LITERAL_PIN, value: simpleElement[1].trim() };
  }
  return /<runtimeVersion[\s>/]/.test(scopeXml)
    ? { kind: RUNTIME_VERSION_KIND.UNRECOGNIZED }
    : { kind: RUNTIME_VERSION_KIND.ABSENT };
}

function _replacePluginInner(text, pluginBlock, newInner) {
  return text.slice(0, pluginBlock.start) + `<plugin>${newInner}</plugin>` + text.slice(pluginBlock.end);
}

function _blankOut(text, pattern) {
  return text.replace(pattern, (match) => ' '.repeat(match.length));
}

function _blankOutComments(text) {
  return _commentRanges(text).reduceRight(
    (blanked, [start, end]) => blanked.slice(0, start) + ' '.repeat(end - start) + blanked.slice(end),
    text
  );
}

function _configurationRange(match, selfClosing) {
  return { start: match.index, end: match.index + match[0].length, selfClosing };
}

// The plugin body with comments and <executions> blanked out, same length so indexes line up with the original.
function _pluginLevelView(pluginInner) {
  return _blankOut(_blankOutComments(pluginInner), /<executions>[\s\S]*?<\/executions>/g);
}

// Each <execution> in the plugin body: its own <id>, its body with comments blanked out (for matching only, never
// for writing back), and the offset where that body starts in pluginInner.
function _findExecutions(pluginInner) {
  const executionPattern = /(<execution(?:\s[^>]*)?>)([\s\S]*?)<\/execution>/g;
  return [..._blankOutComments(pluginInner).matchAll(executionPattern)].map((match) => {
    const outsideConfiguration = _blankOut(match[2], /<configuration(?:\s[^>]*)?>[\s\S]*?<\/configuration>/g);
    return {
      id: _pluckChild(outsideConfiguration, 'id') || DEFAULT_EXECUTION_ID,
      blankedBody: match[2],
      bodyStart: match.index + match[1].length,
    };
  });
}

function _fillEmptyExecutionRuntimeVersions(pluginInner) {
  let inner = pluginInner;
  // The blanked body has the same length as the original, so its offsets map 1:1 onto pluginInner; apply last to first.
  for (const execution of _findExecutions(pluginInner).reverse()) {
    const empty = execution.blankedBody.match(EMPTY_RUNTIME_VERSION);
    if (!empty) continue;
    const start = execution.bodyStart + empty.index;
    inner = inner.slice(0, start) + RUNTIME_VERSION_ELEMENT + inner.slice(start + empty[0].length);
  }
  return inner;
}

function _findPluginLevelConfiguration(pluginInner) {
  const pluginLevelOnly = _pluginLevelView(pluginInner);
  const selfClosing = pluginLevelOnly.match(/<configuration(?:\s[^>]*?)?\s*\/>/);
  if (selfClosing) return _configurationRange(selfClosing, true);
  const opening = pluginLevelOnly.match(/<configuration(?:\s[^>]*)?>/);
  if (opening) return _configurationRange(opening, false);
  return null;
}

function _addRuntimeVersion(pluginInner) {
  const eol = pluginInner.includes('\r\n') ? '\r\n' : '\n';
  // The plugin's first child sets the indent; nested elements (e.g. an execution's <configuration>) come later.
  const indentMatch = pluginInner.match(/\n([ \t]+)</);
  const configurationIndent = indentMatch ? indentMatch[1] : '\t\t\t\t';
  const childIndent = configurationIndent + (configurationIndent.includes('\t') ? '\t' : '  ');

  const empty = _pluginLevelView(pluginInner).match(EMPTY_RUNTIME_VERSION);
  if (empty) return pluginInner.slice(0, empty.index) + RUNTIME_VERSION_ELEMENT + pluginInner.slice(empty.index + empty[0].length);

  const isSingleLine = !pluginInner.includes('\n');
  const configuration = _findPluginLevelConfiguration(pluginInner);
  if (configuration?.selfClosing) {
    const openingTag = pluginInner.slice(configuration.start, configuration.end).replace(/\s*\/>$/, '>');
    if (isSingleLine) {
      return pluginInner.slice(0, configuration.start) + `${openingTag}${RUNTIME_VERSION_ELEMENT}</configuration>` + pluginInner.slice(configuration.end);
    }
    const expanded = `${openingTag}${eol}${childIndent}${RUNTIME_VERSION_ELEMENT}${eol}${configurationIndent}</configuration>`;
    return pluginInner.slice(0, configuration.start) + expanded + pluginInner.slice(configuration.end);
  }
  if (configuration) {
    const hasContentOnSameLine = !/^\s/.test(pluginInner.slice(configuration.end));
    const separator = hasContentOnSameLine ? '' : `${eol}${childIndent}`;
    return pluginInner.slice(0, configuration.end) + separator + RUNTIME_VERSION_ELEMENT + pluginInner.slice(configuration.end);
  }
  if (isSingleLine) return `${pluginInner}<configuration>${RUNTIME_VERSION_ELEMENT}</configuration>`;
  const trailingIndent = pluginInner.match(/[ \t]*$/)[0];
  const newConfiguration = `${configurationIndent}<configuration>${eol}${childIndent}${RUNTIME_VERSION_ELEMENT}${eol}${configurationIndent}</configuration>${eol}`;
  return pluginInner.slice(0, pluginInner.length - trailingIndent.length) + newConfiguration + trailingIndent;
}

function _bumpReferencedProperty(text, propertyName, targetRuntime) {
  const bumped = replaceElement(text, propertyName, targetRuntime);
  if (bumped.changed) {
    return { text: bumped.text, entry: { status: 'applied', changes: [`${propertyName}=${targetRuntime} (runtimeVersion property ref)`] } };
  }
  const isDeclaredInThisPom = new RegExp(`<${_escapeRegExp(propertyName)}>`).test(text);
  const reason = isDeclaredInThisPom
    ? `runtimeVersion property ${propertyName} already ${targetRuntime}`
    : `runtimeVersion references \${${propertyName}} but that property is not declared in this pom — left unchanged`;
  return { text, entry: { status: 'no-op', reason } };
}

/**
 * Set the `<version>` of a specific `<plugin>` (matched by artifactId, and
 * groupId when the block declares one) to `newVersion`, in place.
 *
 * This is the LITERAL-version writer that `-D<prop>` cannot cover: when a POM
 * hardcodes `<version>x.y.z</version>` inside the plugin block (e.g.
 * mule-maven-plugin pinned as a literal), the command-line override is ignored,
 * so the element must be edited. Skips (no-op) when the plugin's version is a
 * `${property}` reference — that is the Case-A path handled on the command line.
 * Whitespace/tabs inside the block are irrelevant — matching is structural.
 *
 * @param {string} pomPath
 * @param {{groupId?:string, artifactId:string, version:string}} target
 * @param {Array<object>} log
 */
export function editPluginVersion(pomPath, target, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return;
  }
  let text;
  try {
    text = _read(pomPath);
  } catch (e) {
    log.push({ file: pomPath, status: 'error', reason: `read failed: ${e.message}` });
    return;
  }

  const r = _setPluginVersionInText(text, target);
  if (!r.matched) {
    const { groupId, artifactId } = target;
    log.push({ file: pomPath, status: 'not-found', reason: `plugin ${groupId ? groupId + ':' : ''}${artifactId} not found` });
    return;
  }
  if (r.changed) _write(pomPath, r.text);
  log.push({ file: pomPath, status: r.changed ? 'ok' : 'no-op', plugin: target.artifactId, results: r.results });
}

/**
 * Rewrite xsi:schemaLocation URLs in flow XMLs for a given connector namespace.
 * @param {string} projectDir
 * @param {string} namespacePrefix
 * @param {object} namespaceMetadata Mode-A JSON from describe_connector.
 * @param {Array<object>} log
 */
export function editFlowXsdUrls(projectDir, namespacePrefix, namespaceMetadata, log) {
  const flowDir = path.join(projectDir, 'src', 'main', 'mule');
  if (!existsSync(flowDir)) {
    log.push({ status: 'warn', reason: `flow directory ${flowDir} not found` });
    return;
  }

  const nsInfo = (namespaceMetadata && namespaceMetadata.namespace) || {};
  const targetNsUrl = `http://www.mulesoft.org/schema/mule/${namespacePrefix}`;
  const newXsdUrl = nsInfo.schemaLocation
    ? nsInfo.schemaLocation
    : `http://www.mulesoft.org/schema/mule/${namespacePrefix}/current/mule-${namespacePrefix}.xsd`;

  let entries;
  try {
    entries = readdirSync(flowDir);
  } catch {
    entries = [];
  }
  const flowFiles = entries.filter((f) => f.endsWith('.xml')).map((f) => path.join(flowDir, f));
  if (flowFiles.length === 0) {
    log.push({ status: 'warn', reason: `no flow XMLs found in ${flowDir}` });
    return;
  }

  const targetNsRe = new RegExp(`^${_escapeRegExp(targetNsUrl)}(/|$)`);

  for (const flowFile of flowFiles) {
    try {
      const content = _read(flowFile);
      const schemaLocMatch = content.match(/xsi:schemaLocation="([^"]*)"/);
      if (!schemaLocMatch) {
        log.push({ file: flowFile, status: 'skip', reason: 'no xsi:schemaLocation attribute found' });
        continue;
      }
      const schemaLocValue = schemaLocMatch[1];
      const tokens = schemaLocValue.split(/\s+/).filter((t) => t.length > 0);

      // Collect only XSD URLs that genuinely change (target namespace whose URL
      // differs from newXsdUrl). Most URLs point at /current/ and don't change.
      const oldXsdUrls = [];
      for (let i = 0; i + 1 < tokens.length; i += 2) {
        const xmlnsUrl = tokens[i].trim();
        const xsdUrl = tokens[i + 1].trim();
        if ((xmlnsUrl === targetNsUrl || targetNsRe.test(xmlnsUrl)) && xsdUrl !== newXsdUrl) {
          oldXsdUrls.push(xsdUrl);
        }
      }

      if (oldXsdUrls.length === 0) {
        log.push({
          file: flowFile,
          status: 'skip',
          reason: `namespace ${targetNsUrl} not found or already current in schemaLocation`,
        });
        continue;
      }

      // Surgical in-place replace of just the changed URL token(s) — preserves
      // the original whitespace/layout (no cosmetic reflow of the attribute).
      let newContent = content;
      for (const oldXsd of oldXsdUrls) {
        newContent = newContent.replace(oldXsd, () => newXsdUrl);
      }

      if (newContent !== content) {
        _write(flowFile, newContent);
        log.push({ file: flowFile, status: 'ok', count: oldXsdUrls.length });
      } else {
        log.push({ file: flowFile, status: 'no-op' });
      }
    } catch (e) {
      log.push({ file: flowFile, status: 'error', reason: e.message });
    }
  }
}

// ---------- Parent-POM fork primitives (Step 18) ----------
//
// These are the WRITE-side counterparts to _pom_utils.mjs's read-side chain
// walk. They are all POM-path-parameterized (operate on ANY pom.xml, not just
// the child) and single-purpose so the Step 18 orchestrator can compose them:
// bump the versions an ancestor owns, fork that ancestor's own <version>, then
// repoint the downstream <parent> ref. Regex-based like the rest of this file,
// so original whitespace/layout is preserved.

/**
 * Locate every `<dependencyManagement>…</dependencyManagement>` region so a
 * dependency-block edit can be told whether it sits under management or under a
 * live `<dependencies>`. Returns [{start,end}] byte ranges over `text`.
 * @param {string} text
 * @returns {Array<{start:number, end:number}>}
 */
function _dependencyManagementRanges(text) {
  const ranges = [];
  const re = /<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g;
  for (const m of text.matchAll(re)) {
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

/**
 * Set a single `<properties>` child element's value in place. Only rewrites an
 * EXISTING property — never inserts (an ancestor that doesn't declare the
 * property doesn't own it, so there is nothing to fork there). Rewrites the
 * property wherever it is declared in the file, but scoped to the FIRST
 * `<properties>` block (Maven's project-level properties); a `<profiles>`-local
 * property is intentionally not touched.
 * @param {string} pomPath
 * @param {string} name Property local-name, e.g. "app.runtime" or "db.version".
 * @param {string} value New value.
 * @param {Array<object>} log
 * @returns {boolean} true when a change was written.
 */
export function setProperty(pomPath, name, value, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found', property: name });
    return false;
  }
  let text = _read(pomPath);
  const propsMatch = text.match(/<properties>([\s\S]*?)<\/properties>/);
  if (!propsMatch) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no <properties> block', property: name });
    return false;
  }
  const propRe = new RegExp(`(<${_escapeRegExp(name)}>)([^<]*)(</${_escapeRegExp(name)}>)`);
  const bodyMatch = propsMatch[1].match(propRe);
  if (!bodyMatch) {
    log.push({ file: pomPath, status: 'not-found', reason: `property ${name} not declared`, property: name });
    return false;
  }
  const oldValue = bodyMatch[2].trim();
  if (oldValue === value) {
    log.push({ file: pomPath, status: 'no-op', property: name, from: oldValue, to: value });
    return false;
  }
  const propsStart = propsMatch.index + '<properties>'.length;
  const oldBody = propsMatch[1];
  const newBody = oldBody.replace(propRe, (m, open, _b, close) => `${open}${value}${close}`);
  text = text.slice(0, propsStart) + newBody + text.slice(propsStart + oldBody.length);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', property: name, from: oldValue, to: value });
  return true;
}

/**
 * Bump a connector's `<version>` at EVERY site it is declared in one POM —
 * across both `<dependencies>` and `<dependencyManagement>` — for the matching
 * groupId+artifactId. Mirrors the read side, which resolves a version from
 * either region:
 *   - inline `<version>x.y.z</version>` → rewritten in place;
 *   - `<version>${prop}</version>` → the referenced `<properties>` entry is
 *     bumped instead (so a property shared by several connectors is a single
 *     edit; each connector site is a no-op that records which property it rode);
 *   - a version-less managed dependency → the site carrying the `<version>`
 *     (the dependencyManagement entry) is the one edited.
 * Composite/nested `${a}.${b}` versions in a live dependency are left to the
 * property bumps of their parts — this writer only follows a WHOLE-string
 * `${prop}` ref, matching how an ancestor typically owns a single version prop.
 * @param {string} pomPath
 * @param {{groupId:string, artifactId:string, version:string}} gav Target GAV.
 * @param {Array<object>} log
 * @returns {boolean} true when at least one site (inline or property) changed.
 */
export function bumpDependencyVersionSites(pomPath, gav, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return false;
  }
  let text = _read(pomPath);
  const { groupId, artifactId, version: newVersion } = gav;
  const dmRanges = _dependencyManagementRanges(text);
  const inDm = (pos) => dmRanges.some((r) => pos >= r.start && pos < r.end);

  const blocks = _findDependencyBlocks(text).filter(
    (b) => _pluckChild(b.inner, 'groupId') === groupId && _pluckChild(b.inner, 'artifactId') === artifactId,
  );
  if (blocks.length === 0) {
    log.push({ file: pomPath, status: 'not-found', reason: `dependency ${groupId}:${artifactId} not declared here` });
    return false;
  }

  // Two passes so property edits and inline edits don't shift each other's
  // offsets: first collect what to do, then apply inline edits back-to-front and
  // property edits by name. A ${prop} site defers to setProperty.
  const propNames = new Set();          // whole-${prop} sites → property gets newVersion
  const compositeProps = new Map();     // composite ${a}.${b} sites → propName -> its own value
  const inlineEdits = []; // {start, end, innerNew}
  const results = [];
  for (const b of blocks) {
    const region = inDm(b.start) ? 'dependencyManagement' : 'dependencies';
    const vMatch = b.inner.match(/<version>([^<]*)<\/version>/);
    if (!vMatch) {
      results.push({ status: 'skip', region, reason: 'no <version> — inherits from a managed/parent site' });
      continue;
    }
    const vText = vMatch[1].trim();
    const whole = vText.match(/^\$\{([^}]+)\}$/);
    if (whole) {
      propNames.add(whole[1]);
      results.push({ status: 'via-property', region, property: whole[1] });
      continue;
    }
    if (/\$\{[^}]+\}/.test(vText)) {
      // Composite/nested (e.g. ${major}.${minor}.${patch}, 1.7.${patch}). Map the
      // target back onto the component properties deterministically; each property
      // is then bumped to ITS OWN value below. If the target can't be mapped
      // cleanly (literal mismatch / segment-count / conflicting property), warn —
      // never write a wrong value. The verify pass re-resolves via resolveValue.
      const decomposed = decomposeComposite(vText, newVersion);
      if (decomposed) {
        for (const [name, val] of Object.entries(decomposed)) {
          const prev = compositeProps.get(name);
          if (prev !== undefined && prev !== val) {
            // Same property forced to two different values across sites — unsafe.
            log.push({ file: pomPath, status: 'warn', dependency: `${groupId}:${artifactId}`, reason: `composite version ${vText} maps property \${${name}} to conflicting values (${prev} vs ${val}) — left unchanged, bump by hand` });
            compositeProps.delete(name);
          } else {
            compositeProps.set(name, val);
          }
        }
        results.push({ status: 'via-composite', region, from: vText, to: newVersion, properties: decomposed });
      } else {
        log.push({ file: pomPath, status: 'warn', dependency: `${groupId}:${artifactId}`, reason: `composite version ${vText} could not be mapped to target ${newVersion} (irregular shape) — left unchanged, bump its component properties by hand` });
        results.push({ status: 'skip', region, from: vText, reason: `composite ${vText} not mappable to ${newVersion} — operator attention` });
      }
      continue;
    }
    if (vText === newVersion) {
      results.push({ status: 'no-op', region, from: vText, to: newVersion });
      continue;
    }
    const innerNew = b.inner.replace(/<version>[^<]*<\/version>/, () => `<version>${newVersion}</version>`);
    inlineEdits.push({ start: b.start, end: b.end, innerNew });
    results.push({ status: 'ok', region, from: vText, to: newVersion });
  }

  let changed = false;
  for (const e of [...inlineEdits].sort((a, c) => c.start - a.start)) {
    text = text.slice(0, e.start) + `<dependency>${e.innerNew}</dependency>` + text.slice(e.end);
    changed = true;
  }
  if (changed) _write(pomPath, text);

  // Whole-${prop} sites: bump each referenced property once to the full target
  // (setProperty reads fresh from disk, so it sees the inline edits above).
  for (const prop of propNames) {
    if (setProperty(pomPath, prop, newVersion, log)) changed = true;
  }
  // Composite sites: bump each component property to ITS OWN decomposed value.
  for (const [name, val] of compositeProps) {
    if (setProperty(pomPath, name, val, log)) changed = true;
  }

  log.push({ file: pomPath, status: changed ? 'ok' : 'no-op', dependency: `${groupId}:${artifactId}`, to: newVersion, sites: results });
  return changed;
}

/**
 * Bump a POM's OWN top-level `<project><version>` — the fork. The hazard is that
 * a POM contains many `<version>` elements (inside `<parent>`, every
 * `<dependency>`, every `<plugin>`); only the project-level one may move. This
 * targets the `<version>` that is a DIRECT child of `<project>`: the first
 * `<version>` that appears after the `</parent>` close (or after `<modelVersion>`
 * when there is no `<parent>`) and before the first `<dependencies>`/`<build>`/
 * `<dependencyManagement>`/`<properties>` section.
 * @param {string} pomPath
 * @param {string} newVersion
 * @param {Array<object>} log
 * @returns {{changed:boolean, from:string|null}}
 */
export function bumpOwnVersion(pomPath, newVersion, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return { changed: false, from: null };
  }
  let text = _read(pomPath);

  // Anchor the search window: after </parent> if present, else after
  // <modelVersion>. End it at the first section that can carry nested <version>s.
  // Search a comment-masked copy (same indices) so commented-out markup never anchors or matches.
  const live = _maskComments(text);
  const parent = _findParentBlock(text);
  const afterParent = parent ? parent.end : 0;
  const modelVer = live.match(/<modelVersion>[^<]*<\/modelVersion>/);
  const afterModel = modelVer ? modelVer.index + modelVer[0].length : 0;
  const windowStart = Math.max(afterParent, afterModel);

  const sectionRe = /<(dependencies|dependencyManagement|build|properties|profiles|modules)\b/;
  const rest = live.slice(windowStart);
  const secMatch = rest.match(sectionRe);
  const windowEnd = secMatch ? windowStart + secMatch.index : text.length;

  const window = live.slice(windowStart, windowEnd);
  const verRe = /<version>([^<]*)<\/version>/;
  const vm = window.match(verRe);
  if (!vm) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no project-level <version> element to fork' });
    return { changed: false, from: null };
  }
  const oldVersion = vm[1].trim();
  if (oldVersion === newVersion) {
    log.push({ file: pomPath, status: 'no-op', ownVersion: { from: oldVersion, to: newVersion } });
    return { changed: false, from: oldVersion };
  }
  const abs = windowStart + vm.index;
  text = text.slice(0, abs) + `<version>${newVersion}</version>` + text.slice(abs + vm[0].length);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', ownVersion: { from: oldVersion, to: newVersion } });
  return { changed: true, from: oldVersion };
}

/**
 * Repoint a POM's `<parent><version>` to `newVersion` — the downstream half of a
 * fork (after the parent's own <version> was bumped, its children must follow).
 * Edits ONLY the `<version>` inside the `<parent>` block, leaving the project's
 * own version and all dependency/plugin versions untouched. Optionally verifies
 * the block's coordinates match the expected parent GAV before editing.
 * @param {string} pomPath
 * @param {string} newVersion
 * @param {Array<object>} log
 * @param {{groupId?:string, artifactId?:string}} [expect] Optional identity check.
 * @returns {{changed:boolean, from:string|null}}
 */
export function repointParentVersion(pomPath, newVersion, log, expect = {}) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return { changed: false, from: null };
  }
  let text = _read(pomPath);
  const block = _findParentBlock(text);
  if (!block) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no <parent> block' });
    return { changed: false, from: null };
  }
  const inner = block.inner;
  if (expect.artifactId && _pluckChild(inner, 'artifactId') !== expect.artifactId) {
    log.push({ file: pomPath, status: 'skip', reason: `<parent> artifactId ${_pluckChild(inner, 'artifactId')} != expected ${expect.artifactId}` });
    return { changed: false, from: null };
  }
  if (expect.groupId && _pluckChild(inner, 'groupId') !== expect.groupId) {
    log.push({ file: pomPath, status: 'skip', reason: `<parent> groupId ${_pluckChild(inner, 'groupId')} != expected ${expect.groupId}` });
    return { changed: false, from: null };
  }
  const vMatch = inner.match(/<version>([^<]*)<\/version>/);
  if (!vMatch) {
    log.push({ file: pomPath, status: 'not-found', reason: '<parent> has no <version>' });
    return { changed: false, from: null };
  }
  const oldVersion = vMatch[1].trim();
  if (oldVersion === newVersion) {
    log.push({ file: pomPath, status: 'no-op', parentVersion: { from: oldVersion, to: newVersion } });
    return { changed: false, from: oldVersion };
  }
  const innerNew = inner.replace(/<version>[^<]*<\/version>/, () => `<version>${newVersion}</version>`);
  text = text.slice(0, block.start) + `<parent>${innerNew}</parent>` + text.slice(block.end);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', parentVersion: { from: oldVersion, to: newVersion } });
  return { changed: true, from: oldVersion };
}

/**
 * Declare an explicit project-level `<version>` in a POM that has none (it
 * inherits its version from `<parent>`), placed on the line after the project's
 * own `<artifactId>` with that line's indentation. Used when a POM is copied for a
 * parent-POM fork: the copy must carry its own `-fork` version, not the inherited
 * one. A no-op (status `skip`) when the POM already declares a project `<version>`
 * — use `bumpOwnVersion` for that case.
 * @param {string} pomPath
 * @param {string} newVersion
 * @param {Array<object>} log
 * @returns {boolean} true when a `<version>` was inserted.
 */
export function insertOwnVersion(pomPath, newVersion, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return false;
  }
  let text = _read(pomPath);
  // Search a comment-masked copy (same indices) so commented-out markup never anchors or matches.
  const live = _maskComments(text);
  const parent = _findParentBlock(text);
  const from = parent ? parent.end : 0;
  const sectionRe = /<(dependencies|dependencyManagement|build|properties|profiles|modules)\b/;
  const secMatch = live.slice(from).match(sectionRe);
  const windowEnd = secMatch ? from + secMatch.index : text.length;
  if (/<version>[^<]*<\/version>/.test(live.slice(from, windowEnd))) {
    log.push({ file: pomPath, status: 'skip', reason: 'POM already declares a project-level <version>' });
    return false;
  }
  const art = live.slice(from, windowEnd).match(/([ \t]*)<artifactId>[^<]*<\/artifactId>/);
  if (!art) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no project-level <artifactId> to anchor the <version>' });
    return false;
  }
  const at = from + art.index + art[0].length;
  text = text.slice(0, at) + `\n${art[1]}<version>${newVersion}</version>` + text.slice(at);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', ownVersion: { from: null, to: newVersion } });
  return true;
}

/**
 * Set (or insert, after the `<parent>`'s `<version>`) the `<relativePath>` inside a
 * POM's `<parent>` block — a copied POM lives in a different directory, so the path
 * to the POM above it must be recomputed. Leaves every other `<parent>` field alone.
 * @param {string} pomPath
 * @param {string} relativePath
 * @param {Array<object>} log
 * @returns {{changed:boolean, from:string|null}} `from` is null when it could not be written.
 */
export function setParentRelativePath(pomPath, relativePath, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return { changed: false, from: null };
  }
  let text = _read(pomPath);
  const block = _findParentBlock(text);
  if (!block) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no <parent> block' });
    return { changed: false, from: null };
  }
  const inner = block.inner;
  const rp = inner.match(/<relativePath\s*>([^<]*)<\/relativePath>|<relativePath\s*\/>/);
  let innerNew;
  let from = '';
  const escaped = _xmlEscape(relativePath);
  if (rp) {
    from = (rp[1] ?? '').trim();
    if (rp[1] !== undefined && from === escaped) {
      log.push({ file: pomPath, status: 'no-op', parentRelativePath: { from, to: relativePath } });
      return { changed: false, from };
    }
    // Function replacer: `$&`, `$1`, … in the path must not be interpreted.
    innerNew = inner.replace(rp[0], () => `<relativePath>${escaped}</relativePath>`);
  } else {
    const ver = inner.match(/([ \t]*)<version>[^<]*<\/version>/);
    if (!ver) {
      log.push({ file: pomPath, status: 'not-found', reason: '<parent> has no <version> to anchor the <relativePath>' });
      return { changed: false, from: null };
    }
    const at = ver.index + ver[0].length;
    innerNew = inner.slice(0, at) + `\n${ver[1]}<relativePath>${escaped}</relativePath>` + inner.slice(at);
  }
  text = text.slice(0, block.start) + `<parent>${innerNew}</parent>` + text.slice(block.end);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', parentRelativePath: { from, to: relativePath } });
  return { changed: true, from };
}

/**
 * Remove every `<modules>…</modules>` block (project level and inside profiles) —
 * a forked parent copy is not an aggregator; its modules would point at
 * directories that do not exist next to the copy. Commented-out blocks are left
 * alone. Takes the preceding blank-space with the block so no empty line is left.
 * @param {string} pomPath
 * @param {Array<object>} log
 * @returns {boolean} true when at least one block was removed.
 */
export function removeModules(pomPath, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found' });
    return false;
  }
  let text = _read(pomPath);
  const comments = _commentRanges(text);
  const hits = [...text.matchAll(/[ \t]*<modules>[\s\S]*?<\/modules>[ \t]*\r?\n?/g)].filter((m) => !_inComment(m.index, comments));
  if (hits.length === 0) {
    log.push({ file: pomPath, status: 'no-op', reason: 'no <modules> block' });
    return false;
  }
  for (const m of hits.reverse()) text = text.slice(0, m.index) + text.slice(m.index + m[0].length);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', removed: 'modules', blocks: hits.length });
  return true;
}

/**
 * Put the `<parent>…</parent>` block of `backupPomPath` back into `pomPath` —
 * the rollback of a parent repoint. Only the `<parent>` block is replaced, so every
 * other edit made to `pomPath` since the backup (runtime, connector pins) stays.
 * @param {string} pomPath
 * @param {string} backupPomPath
 * @param {Array<object>} log
 * @returns {boolean} true when the live block was rewritten.
 */
export function restoreParentBlock(pomPath, backupPomPath, log) {
  if (!existsSync(pomPath) || !existsSync(backupPomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml or its backup not found' });
    return false;
  }
  let text = _read(pomPath);
  const live = _findParentBlock(text);
  const saved = _findParentBlock(_read(backupPomPath));
  if (!live || !saved) {
    log.push({ file: pomPath, status: 'not-found', reason: 'no <parent> block in the POM or its backup' });
    return false;
  }
  if (live.raw === saved.raw) {
    log.push({ file: pomPath, status: 'no-op', reason: '<parent> already matches the backup' });
    return false;
  }
  text = text.slice(0, live.start) + saved.raw + text.slice(live.end);
  _write(pomPath, text);
  log.push({ file: pomPath, status: 'ok', restored: '<parent>' });
  return true;
}

// ---------- Deployment-target muleVersion (mule-maven-plugin) ----------
//
// The runtime a deployment ASKS FOR lives in mule-maven-plugin's deployment
// blocks (`<cloudHubDeployment><muleVersion>` etc.), separate from <app.runtime>.
// Its format is target-specific and partly unknowable offline (an RTF/CH2 image
// tag carries a per-patch build number), so the skill never derives a new value:
// it DETECTS and CLASSIFIES each tag against the upgrade target, the operator
// SUPPLIES the value at the Step 12 gate, and Step 14 WRITES exactly that value.

/** Deployment elements inside mule-maven-plugin `<configuration>` that carry a `<muleVersion>`. */
export const DEPLOY_ELEMENTS = [
  'cloudHubDeployment',
  'cloudhub2Deployment',
  'runtimeFabricDeployment',
  'armDeployment',
  'standaloneDeployment',
];

// CH2 / RTF image tag: M.m.p:BUILD[e][-javaNN]  (e.g. 4.9.24:18-java17, 4.13.2:19e-java17)
const RE_IMAGE = /^(\d+)\.(\d+)\.(\d+):(\d+)(e?)(?:-java(\d+))?$/;
// Exact patch: M.m.p
const RE_EXACT = /^(\d+)\.(\d+)\.(\d+)$/;
// CloudHub 1.0 semantic: M.m[-e]-javaNN (floats to the latest patch of the line)
const RE_SEMANTIC = /^(\d+)\.(\d+)(-e)?-java(\d+)$/;
// Pre-4.5 date-stamped patch: M.m.p-YYYYMMDD
const RE_DATED = /^(\d+)\.(\d+)\.(\d+)-(\d{8})$/;

/** `<profile>` ranges with their `<id>`, from the comment-masked text. */
function _profileRanges(masked) {
  const out = [];
  for (const m of masked.matchAll(/<profile>([\s\S]*?)<\/profile>/g)) {
    out.push({ start: m.index, end: m.index + m[0].length, id: _pluckChild(m[1], 'id') || null });
  }
  return out;
}

/**
 * Live project/profile `<properties>` blocks (never a plugin's own, never a
 * comment), each tagged with the profile it sits in (`inProfile`, `profile` id).
 */
function _propertyBlocks(text) {
  const masked = _maskComments(text);
  const pluginProps = _pluginPropertiesRanges(text);
  const profiles = _profileRanges(masked);
  const out = [];
  for (const pm of masked.matchAll(/<properties>([\s\S]*?)<\/properties>/g)) {
    if (_inComment(pm.index, pluginProps)) continue;
    const prof = profiles.find((p) => pm.index >= p.start && pm.index < p.end);
    out.push({ index: pm.index, body: pm[1], inProfile: !!prof, profile: prof?.id ?? null });
  }
  return out;
}

/**
 * Maven precedence for a tag in `profile` (null = top level): a top-level
 * property first, then one declared in the tag's own profile. A property that
 * only another profile declares is never visible to it.
 * @returns {{block:object, match:RegExpMatchArray, value:string}|null}
 */
function _lookupProperty(blocks, name, profile) {
  const re = new RegExp(`<${_escapeRegExp(name)}>([^<]*)</${_escapeRegExp(name)}>`);
  const scopes = [(b) => !b.inProfile, (b) => b.inProfile && profile != null && b.profile === profile];
  for (const inScope of scopes) {
    for (const block of blocks) {
      if (!inScope(block)) continue;
      const match = block.body.match(re);
      if (match) return { block, match, value: match[1].trim() };
    }
  }
  return null;
}

/**
 * Every definition of `<name>` — top level and every profile. Which one Maven uses
 * depends on the active profile, which can't be known offline, so a bump covers all.
 * @returns {Array<{block:object, index:number, value:string}>} `index` = offset of the value.
 */
function _allDefinitions(blocks, name) {
  const re = new RegExp(`<${_escapeRegExp(name)}>([^<]*)</${_escapeRegExp(name)}>`, 'g');
  const out = [];
  for (const block of blocks) {
    for (const m of block.body.matchAll(re)) {
      out.push({ block, index: block.index + '<properties>'.length + m.index + name.length + 2, raw: m[1], value: m[1].trim() });
    }
  }
  return out;
}

/**
 * Follow whole-value `${x}` references (`<muleVersion>${mv}</muleVersion>` with
 * `<mv>${app.runtime}</mv>`). Returns the literal at the end of the chain, the
 * property that holds it (the one a write must target — never an intermediate
 * link, which would sever the chain), whether it ends at `${app.runtime}`, and the
 * first undefined link when the chain breaks.
 */
function _resolveChain(blocks, name, profile) {
  const chain = [];
  let cur = name;
  for (let i = 0; i < 10; i++) {
    if (chain.includes(cur)) return { resolved: null, chain, writeProperty: null, followsAppRuntime: false, missing: cur };
    chain.push(cur);
    const hit = _lookupProperty(blocks, cur, profile);
    if (!hit) return { resolved: null, chain, writeProperty: null, followsAppRuntime: false, missing: cur };
    const ref = hit.value.match(/^\$\{([^}]+)\}$/);
    if (!ref) return { resolved: hit.value, chain, writeProperty: cur, followsAppRuntime: false, missing: null };
    if (ref[1] === 'app.runtime') return { resolved: hit.value, chain: [...chain, 'app.runtime'], writeProperty: cur, followsAppRuntime: true, missing: null };
    cur = ref[1];
  }
  return { resolved: null, chain, writeProperty: null, followsAppRuntime: false, missing: cur };
}

/** 1-based line number of `index` in `text`. */
function _lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * Find every live deployment `<muleVersion>` inside a mule-maven-plugin block.
 * Commented-out plugins and deployment blocks are skipped. Each entry gets a
 * stable `id` (`<element>[@<profile>]#<n>`, n counts that element+profile in
 * document order) so a decision recorded in Step 12 can be re-located in Step 14
 * after other edits have shifted offsets.
 * @param {string} text Full pom.xml text.
 * @returns {Array<{id:string, element:string, profile:string|null, line:number,
 *   muleVersion:string, property:string|null, resolved:string|null,
 *   chain:string[], writeProperty:string|null, alternatives:string[], followsAppRuntime:boolean,
 *   missing:string|null, javaVersion:string|null,
 *   valueStart:number, valueEnd:number}>}
 */
export function findDeploymentTargets(text) {
  const masked = _maskComments(text);
  const propBlocks = _propertyBlocks(text);
  const profiles = _profileRanges(masked);
  const counts = new Map();
  const out = [];
  for (const pm of masked.matchAll(/<plugin>([\s\S]*?)<\/plugin>/g)) {
    if (_pluckChild(pm[1], 'artifactId') !== 'mule-maven-plugin') continue;
    const innerBase = pm.index + '<plugin>'.length;
    const profile = profiles.find((p) => pm.index >= p.start && pm.index < p.end)?.id ?? null;
    const blocks = [];
    for (const el of DEPLOY_ELEMENTS) {
      const re = new RegExp(`<${el}>([\\s\\S]*?)</${el}>`, 'g');
      for (const dm of pm[1].matchAll(re)) blocks.push({ el, dm });
    }
    blocks.sort((a, b) => a.dm.index - b.dm.index);
    for (const { el, dm } of blocks) {
      const inner = dm[1];
      const mv = inner.match(/<muleVersion>([^<]*)<\/muleVersion>/);
      if (!mv) continue; // optional for some targets — nothing to align
      const key = `${el}${profile ? '@' + profile : ''}`;
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      const dmInnerStart = innerBase + dm.index + el.length + 2;
      const valueStart = dmInnerStart + mv.index + '<muleVersion>'.length;
      const raw = mv[1];
      const trimmed = raw.trim();
      const ref = trimmed.match(/^\$\{([^}]+)\}$/);
      const property = ref ? ref[1] : null;
      const chainInfo = property && property !== 'app.runtime'
        ? _resolveChain(propBlocks, property, profile)
        : { resolved: property ? (_lookupProperty(propBlocks, property, profile)?.value ?? null) : trimmed, chain: property ? [property] : [], writeProperty: property, followsAppRuntime: false, missing: null };
      const resolved = chainInfo.resolved;
      // Other definitions of the property that holds the literal (another profile, or the
      // top level) that differ from the one this tag resolves to — they get written too and
      // count against the tag's status.
      const alternatives = chainInfo.writeProperty && chainInfo.writeProperty !== 'app.runtime' && !chainInfo.followsAppRuntime
        ? [...new Set(_allDefinitions(propBlocks, chainInfo.writeProperty).map((x) => x.value))].filter((v) => v !== resolved)
        : [];
      out.push({
        id: `${key}#${n}`,
        element: el,
        profile,
        line: _lineOf(text, valueStart),
        muleVersion: trimmed,
        property,
        resolved,
        chain: chainInfo.chain,
        writeProperty: chainInfo.writeProperty,
        alternatives,
        followsAppRuntime: chainInfo.followsAppRuntime,
        missing: chainInfo.missing,
        javaVersion: _pluckChild(inner, 'javaVersion') || null,
        valueStart,
        valueEnd: valueStart + raw.length,
      });
    }
  }
  return out;
}

/**
 * Parse a deployment muleVersion value into its parts. Strict, anchored formats
 * only — anything else is `format: 'unrecognized'` (never guessed at).
 * @param {string} v
 * @returns {{format:string, version:string|null, line:string|null, build:string|null,
 *   channel:'edge'|'lts'|null, java:string|null}}
 */
export function parseDeploymentVersion(v) {
  const s = (v ?? '').trim();
  let m;
  if ((m = s.match(RE_IMAGE))) {
    return { format: 'image', version: `${m[1]}.${m[2]}.${m[3]}`, line: `${m[1]}.${m[2]}`, build: m[4], channel: m[5] ? 'edge' : 'lts', java: m[6] || null };
  }
  if ((m = s.match(RE_SEMANTIC))) {
    return { format: 'semantic', version: null, line: `${m[1]}.${m[2]}`, build: null, channel: m[3] ? 'edge' : 'lts', java: m[4] };
  }
  if ((m = s.match(RE_DATED))) {
    return { format: 'dated', version: `${m[1]}.${m[2]}.${m[3]}`, line: `${m[1]}.${m[2]}`, build: null, channel: null, java: null };
  }
  if ((m = s.match(RE_EXACT))) {
    return { format: 'exact', version: s, line: `${m[1]}.${m[2]}`, build: null, channel: null, java: null };
  }
  return { format: 'unrecognized', version: null, line: null, build: null, channel: null, java: null };
}

const _isImageTarget = (el) => el === 'cloudhub2Deployment' || el === 'runtimeFabricDeployment';

/** Numeric dotted compare: <0, 0, >0 (missing parts count as 0). A pre-release suffix
 *  (`4.9.25-rc1`) is ignored for ordering — only the numeric core is compared. */
function _cmpDotted(a, b) {
  const num = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
  const x = num(a);
  const y = num(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Classify one detected deployment target against the upgrade target.
 *   aligned    — already asks for the target runtime (incl. `${app.runtime}`, a chain
 *                that ends there, and a CH1 semantic tag on the target line + Java,
 *                which floats to it)
 *   stale      — a recognized format that asks for a different (older) runtime, a
 *                different Java, or a format the element doesn't take
 *   newer      — asks for a runtime/line NEWER than the target and nothing else is
 *                wrong: reported, never prompted for (setting it would downgrade)
 *   unresolved — `${prop}` not defined in this POM (parent POM / CI / -D): report only
 *   unknown    — a format we don't recognize (SNAPSHOT, a bare "4", …): never edited
 * For stale/unknown entries a `suggestion` is given: `value` when it is fully
 * derivable, otherwise only a `template` + `hint` (an image build number can't be
 * known offline). The operator always supplies the final value.
 * `<releaseChannel>` is not evaluated; only the tag, `<javaVersion>` and the element are.
 * @param {object} d Entry from findDeploymentTargets.
 * @param {string} targetMule e.g. "4.9.22"
 * @param {string} targetJava e.g. "17"
 */
export function classifyDeploymentTarget(d, targetMule, targetJava) {
  if (d.alternatives?.length) {
    // The property is defined more than once (top level / several profiles); the active
    // profile isn't knowable offline, so the tag is as bad as its worst definition.
    const rank = { stale: 4, unknown: 3, unresolved: 2, newer: 1, aligned: 0 };
    const own = classifyDeploymentTarget({ ...d, alternatives: [] }, targetMule, targetJava);
    let worst = own;
    for (const v of d.alternatives) {
      const c = classifyDeploymentTarget({ ...d, resolved: v, alternatives: [] }, targetMule, targetJava);
      if (rank[c.status] > rank[worst.status]) worst = { ...c, resolved: d.resolved, reason: `${c.reason} (another definition of \${${d.writeProperty}} is '${v}')` };
    }
    return worst;
  }
  const base = { id: d.id, element: d.element, profile: d.profile, line: d.line, current: d.muleVersion, property: d.property, resolved: d.resolved };
  const tm = String(targetMule).match(/^(\d+)\.(\d+)\./);
  const targetLine = tm ? `${tm[1]}.${tm[2]}` : null;
  if (d.property === 'app.runtime' || d.followsAppRuntime) {
    return { ...base, status: 'aligned', format: 'property', reason: 'follows ${app.runtime}, which Step 14 bumps to the target' };
  }
  if (d.property && d.resolved == null) {
    const via = d.missing && d.missing !== d.property ? `\${${d.missing}} (reached via \${${d.property}})` : `\${${d.property}}`;
    return { ...base, status: 'unresolved', format: 'property', reason: `${via} is not defined in this pom.xml (it may come from a parent POM, or be CI / -D supplied) — cannot check or edit here; make sure it resolves to a ${targetMule}-compatible value` };
  }
  let value = d.resolved ?? '';
  // `${app.runtime}:BUILD-javaNN` — the version part follows app.runtime (bumped in Step 14);
  // check the rest as if it already carried the target version. The build number stays unverifiable.
  let followsVersion = false;
  const composite = value.match(/^\$\{app\.runtime\}(:.*)$/);
  if (composite) { value = targetMule + composite[1]; followsVersion = true; }
  const p = parseDeploymentVersion(value);
  // Java the deployment will run on: separate <javaVersion> wins, then the tag suffix.
  const imageDefaultJava = _isImageTarget(d.element) && !d.javaVersion && !p.java ? '8' : null;
  const java = d.javaVersion || p.java || imageDefaultJava;
  const problems = []; // wrong — needs the operator
  const newer = [];    // asks for something newer than the target — informational only
  let suggestion = null;
  const hintRm = `copy the exact value from Runtime Manager's runtime-version dropdown for that target, or from the runtime release notes`;
  const versionProblem = () => {
    const c = _cmpDotted(p.version, targetMule);
    if (c === 0 && p.version !== targetMule) problems.push(`asks for ${p.version}, target is ${targetMule}`);
    else if (c > 0) newer.push(`asks for ${p.version}, newer than the target ${targetMule}`);
    else if (c < 0) problems.push(`asks for ${p.version}, target is ${targetMule}`);
  };

  switch (p.format) {
    case 'image': {
      versionProblem();
      if (java && java !== String(targetJava)) problems.push(`Java ${java}, target is Java ${targetJava}`);
      const e = p.channel === 'edge' ? 'e' : '';
      suggestion = {
        value: null,
        template: `${targetMule}:<build>${e}-java${targetJava}`,
        hint: `the <build> number is per-patch and can't be derived — ${hintRm}` + (e ? `; the current tag is Edge ('e') — check Edge is still offered for ${targetLine}, otherwise use the LTS tag (no 'e')` : ''),
      };
      break;
    }
    case 'semantic': {
      const onCh1 = d.element === 'cloudHubDeployment';
      if (!onCh1) problems.push(`'${value}' is a CloudHub 1.0 semantic tag; ${d.element} expects M.m.p[:BUILD…]`);
      const lc = _cmpDotted(p.line, targetLine);
      if (lc > 0) newer.push(`tracks ${p.line}, newer than the target line ${targetLine}`);
      else if (lc < 0) problems.push(`tracks ${p.line}, target line is ${targetLine}`);
      if (java !== String(targetJava)) problems.push(`Java ${java}, target is Java ${targetJava}`);
      const e = p.channel === 'edge' ? '-e' : '';
      if (onCh1) suggestion = { value: `${targetLine}${e}-java${targetJava}`, template: null, hint: `CloudHub 1.0 semantic tag — floats to the latest ${targetLine} patch` + (e ? `; '-e' is Edge — check it is still offered for ${targetLine}` : '') };
      else if (_isImageTarget(d.element)) suggestion = { value: null, template: `${targetMule}:<build>-java${targetJava}`, hint: `${d.element} takes an image tag — the <build> number is per-patch and can't be derived — ${hintRm}` };
      else suggestion = { value: targetMule, template: null, hint: `${d.element} takes an exact patch` };
      break;
    }
    case 'exact':
    case 'dated': {
      versionProblem();
      if (imageDefaultJava && String(targetJava) !== '8') problems.push(`a bare version on ${d.element} defaults to Java 8 unless <javaVersion> is set`);
      else if (d.javaVersion && d.javaVersion !== String(targetJava)) problems.push(`<javaVersion>${d.javaVersion}, target is Java ${targetJava}`);
      suggestion = _isImageTarget(d.element)
        ? { value: null, template: `${targetMule}:<build>-java${targetJava}`, hint: `prefer the full image tag (a bare version defaults to Java 8) — ${hintRm}` }
        : { value: targetMule, template: null, hint: `exact patch` };
      break;
    }
    default:
      return { ...base, status: 'unknown', format: 'unrecognized', reason: `'${d.resolved ?? value}' is not a muleVersion format this skill recognizes — review by hand`, suggestion: { value: null, template: null, hint: hintRm } };
  }
  if (!problems.length && newer.length) return { ...base, status: 'newer', format: p.format, reason: `${newer.join('; ')} — left as-is (not a downgrade target)` };
  if (!problems.length) {
    const note = followsVersion ? ` (version follows \${app.runtime}; the build number can't be verified)` : '';
    return { ...base, status: 'aligned', format: p.format, reason: `matches ${targetMule} / Java ${targetJava}${note}` };
  }
  return { ...base, status: 'stale', format: p.format, reason: [...problems, ...newer].join('; '), suggestion };
}

/**
 * Light validation of an operator-supplied value (never blocks — returns warnings
 * the agent re-confirms at the gate and Step 14 relays).
 * @returns {string[]}
 */
export function validateDeploymentValue(value, element, targetMule, targetJava) {
  const p = parseDeploymentVersion(value);
  const tm = String(targetMule).match(/^(\d+)\.(\d+)\./);
  const targetLine = tm ? `${tm[1]}.${tm[2]}` : null;
  const w = [];
  if (p.format === 'unrecognized') { w.push(`'${value}' is not a recognized muleVersion format (M.m.p, M.m.p:BUILD[e]-javaNN, M.m[-e]-javaNN)`); return w; }
  if (p.version && p.version !== targetMule) w.push(`'${value}' asks for ${p.version}, target is ${targetMule}`);
  if (!p.version && p.line !== targetLine) w.push(`'${value}' tracks ${p.line}, target line is ${targetLine}`);
  if (p.java && p.java !== String(targetJava)) w.push(`'${value}' is Java ${p.java}, target is Java ${targetJava}`);
  if (p.format === 'exact' && _isImageTarget(element)) w.push(`a bare version on ${element} defaults to Java 8 — prefer the full image tag`);
  if (p.format === 'semantic' && element !== 'cloudHubDeployment') w.push(`'${value}' is a CloudHub 1.0 semantic tag; ${element} expects M.m.p[:BUILD…]`);
  return w;
}

/**
 * Replace the body of EVERY definition of `<name>` (top level and each profile) so all
 * environments end on the same value. Returns the previous values, or null if none exist.
 */
function _setBuildPropertyInText(text, name, value) {
  const defs = _allDefinitions(_propertyBlocks(text), name);
  if (!defs.length) return null;
  let out = text;
  for (const d of [...defs].sort((x, y) => y.index - x.index)) {
    out = out.slice(0, d.index) + _xmlEscape(value) + out.slice(d.index + d.raw.length);
  }
  return { text: out, from: [...new Set(defs.map((d) => d.value))], count: defs.length };
}

/**
 * Write operator-supplied deployment muleVersions. `decisions` is the
 * `.deploymentTargets[]` array from tmp/upgrade-targets.json:
 *   {id, decision: 'set', to}   → write `to` (into the property that holds the
 *                                 literal when the tag is a `${ref}` / chain)
 *   {id, decision: 'keep'}      → leave it (recorded as an INFO line)
 *   {id, decision: 'remind'}    → leave it (WARN)
 * After writing, every remaining non-aligned target is re-classified and surfaced as
 * a WARN (INFO for an explicit keep or a `newer` tag) — never an error, never
 * blocking. A deployment with no recorded decision (e.g. a headless run) is treated
 * as 'remind'. "written as supplied" warnings are emitted only once a write is made.
 * @returns {{changed:boolean}}
 */
export function editDeploymentMuleVersions(pomPath, decisions, targetMule, targetJava, log) {
  if (!existsSync(pomPath)) {
    log.push({ file: pomPath, status: 'error', reason: 'pom.xml not found', scope: 'deployment-targets' });
    return { changed: false };
  }
  let text = _read(pomPath);
  const original = text;
  const changes = [];
  const byId = new Map((decisions || []).map((d) => [d.id, d]));
  const found = findDeploymentTargets(text);
  const writes = [];
  const propWrites = new Map(); // property → {to, id, warns}
  for (const d of found) {
    const dec = byId.get(d.id);
    if (!dec || dec.decision !== 'set') continue;
    const to = String(dec.to ?? '').trim();
    if (!to) { changes.push(`WARN: ${d.id}: decision 'set' has no value — nothing written`); continue; }
    const warns = validateDeploymentValue(to, d.element, targetMule, targetJava).map((w) => `WARN: ${d.id}: ${w} — written as supplied`);
    if (d.property) {
      if (d.property === 'app.runtime' || d.followsAppRuntime) { changes.push(`WARN: ${d.id}: follows \${app.runtime} — not overwritten (edit the deployment tag itself if it must differ)`); continue; }
      const prop = d.writeProperty;
      if (!prop) { changes.push(`WARN: ${d.id}: \${${d.missing ?? d.property}} is not defined in this pom.xml — not written`); continue; }
      const prev = propWrites.get(prop);
      if (prev && prev.to !== to) { changes.push(`WARN: ${d.id}: \${${prop}} is shared with ${prev.id}, which was given '${prev.to}' — '${to}' not written (every definition of a property gets one value; give the deployments separate properties to differ)`); continue; }
      if (prev) prev.warns.push(...warns); else propWrites.set(prop, { to, id: d.id, warns });
    } else {
      writes.push({ d, to, warns });
    }
  }
  // Literal tags: back-to-front so earlier offsets stay valid.
  for (const { d, to, warns } of writes.sort((a, b) => b.d.valueStart - a.d.valueStart)) {
    if (d.muleVersion === to) continue;
    text = text.slice(0, d.valueStart) + _xmlEscape(to) + text.slice(d.valueEnd);
    changes.push(`${d.id} muleVersion=${to} (was ${d.muleVersion})`, ...warns);
  }
  for (const [name, { to, warns }] of propWrites) {
    const r = _setBuildPropertyInText(text, name, to);
    if (!r) { changes.push(`WARN: \${${name}} not found in a project/profile <properties> — not written`); continue; }
    if (r.from.length === 1 && r.from[0] === to) continue;
    text = r.text;
    changes.push(`${name}=${to} (was ${r.from.join(' / ')}; ${r.count} definition${r.count > 1 ? 's' : ''}; deployment muleVersion via \${${name}})`, ...warns);
  }
  // Leftovers, re-read from the edited text.
  for (const d of findDeploymentTargets(text)) {
    const c = classifyDeploymentTarget(d, targetMule, targetJava);
    if (c.status === 'aligned') continue;
    const dec = byId.get(d.id);
    const where = `${d.element}${d.profile ? ` (profile ${d.profile})` : ''} muleVersion=${d.muleVersion} (pom.xml:${d.line})`;
    if (dec?.decision === 'keep') changes.push(`INFO: ${where} kept by operator — ${c.reason}`);
    else if (c.status === 'newer') changes.push(`INFO: ${where} — ${c.reason}`);
    else if (c.status === 'unresolved') changes.push(`WARN: ${where} can't be checked — ${c.reason}`);
    else changes.push(`WARN: ${where} not aligned with ${targetMule} — ${c.reason}. ${c.suggestion?.template || c.suggestion?.value ? `Expected shape: ${c.suggestion.value || c.suggestion.template}. ` : ''}Update it before the next deploy.`);
  }
  const changed = text !== original;
  if (changed) _write(pomPath, text);
  if (changes.length || found.length) {
    log.push({ file: pomPath, scope: 'deployment-targets', status: changed ? 'applied' : 'no-op', changes });
  }
  return { changed };
}
