// maven-settings.mjs — refresh the Exchange <server> credential in a temp
// copy of the user's ~/.m2/settings.xml, for the skill's OWN direct `mvn`
// invocations (baseline build, Step 16/17, verify_dependency_tree.mjs).
//
// Why this exists: @salesforce/anypoint-cli-dx-mule-plugin's
// describe-connector subprocess does this same refresh internally (its own
// embedded Aether resolver merges a live CLI-session credential into a temp
// settings.xml before resolving) — that is why describe-connector needs
// DX_PLUGIN_MIN_LABEL (lib/anypoint.mjs). The skill's own `mvn` calls are a
// SEPARATE Maven invocation that the plugin has no part in, so they need the
// same refresh applied here, independently.
//
// Scope: refresh (or, if missing, add) the `anypoint-exchange-v2` and
// `anypoint-exchange-v3` <server> credentials (both share the same bearer
// token/Connected App — a pom.xml may still declare the legacy v2 repository
// id, so both are kept fresh with the same live credential) in a TEMP COPY
// of settings.xml only; the real ~/.m2/settings.xml on disk is never
// written to, in any code path below. This does NOT touch Nexus/orbit
// <server> entries — those are long-lived personal credentials that are
// already present in a provisioned ~/.m2/settings.xml and pass through
// untouched. It also does NOT add a <profile><repository> binding like the
// plugin's own lib/helpers/exchange-settings.js does — the skill's own `mvn`
// calls always run inside the target app directory, where the app's own
// pom.xml already declares whichever anypoint-exchange-v2/v3 <repository>
// id/URL it needs; only the matching credential is this function's job.
import { readFileSync, writeFileSync, mkdtempSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { anypointEnv } from './anypoint.mjs';

// mkdtempSync prefix for the temp settings.xml dir created below — also the
// signature cleanupMavenSettings() checks for before deleting anything, so
// it can never be tricked into rm -rf'ing an unrelated directory.
const TEMP_DIR_PREFIX = 'upgrade-mule-app-mvn-settings-';

// v3 is preferred when both are present in a credential-lookup context (e.g.
// borrowing a representative credential from ACB's acb_settings.xml) since
// it's the currently canonical endpoint; v2 is kept for legacy pom.xml files
// that still declare it.
const EXCHANGE_SERVER_IDS = ['anypoint-exchange-v3', 'anypoint-exchange-v2'];

// ACB (Anypoint Code Builder) has its own, separate Maven settings file —
// acb_settings.xml, written by mule-dx-platform's DefaultSettingsManager
// under <mule.homeDirectory, default ~/AnypointCodeBuilder>/.tmp/<backend-pid>/.
// ACB keeps the anypoint-exchange-v3 <server> credential in that file fresh
// on its own token-refresh timer, driven by the IDE's native "Sign in"
// session (VS Code AuthenticationSession + its own KeyStore) — a DIFFERENT
// credential store than `anypoint-cli-v4 conf`, which only knows about a
// separate CLI authentication. A customer who only ever signs in
// through ACB's own UI has nothing in `anypoint-cli-v4 conf`, so this is the
// fallback: if the CLI has no session, look for a live acb_settings.xml and
// borrow its already-fresh Exchange credential.
const ACB_TEMP_DIR_DEFAULT = join(homedir(), 'AnypointCodeBuilder', '.tmp');

// Same precedence as the plugin: a static Connected App beats the short-lived
// session bearer token, which in turn beats the ACB fallback below — even
// though a CLI token can itself be stale (expired/revoked) while ACB's own
// session is still fresh. `anypoint-cli-v4 conf token` doesn't expose an
// expiry timestamp we can check locally, so there's no reliable signal here
// to prefer ACB over a present-but-maybe-dead CLI token. In practice this
// only matters when the CLI session is stale AND ACB's is not: the dead-CLI-
// token case still surfaces correctly via looksLikeAuthFailure() -> "ask to
// re-login" at the point mvn actually tries to use it.
function readConfValue(key) {
  const r = spawnSync('anypoint-cli-v4', ['conf', key], { env: anypointEnv(), encoding: 'utf8', timeout: 10_000 });
  if (r.status !== 0) return '';
  return (r.stdout || '').trim();
}

// `anypoint-cli-v4 conf token` has been observed printing either a bare token
// string or a JSON-ish `{token: '...'}` wrapper (same two shapes the plugin's
// own Conf.get('token') unwraps) — handle both without assuming either.
function unwrapToken(raw) {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.token === 'string') return parsed.token;
  } catch {
    // Not JSON — fall through to treating it as the raw token string.
  }
  return raw;
}

// XML-escape a credential value before interpolating it into a <username>/
// <password> text node — CLI/ACB-sourced values pass through untouched
// otherwise, and could contain &, <, >, or quote characters.
function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Byte ranges of every <!-- ... --> comment in xml, so matches inside them
// can be skipped below — a commented-out <server> block (e.g. a customer
// who disabled a stale entry by hand) must not be treated as a live one.
function findCommentRanges(xml) {
  const ranges = [];
  const commentRe = /<!--[\s\S]*?-->/g;
  let m;
  while ((m = commentRe.exec(xml)) !== null) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

function isInsideAnyRange(ranges, index) {
  return ranges.some(([start, end]) => index >= start && index < end);
}

// Find the <server> block whose <id> is one of EXCHANGE_SERVER_IDS, trying
// each id in order. Returns the matched block text, or null. Blocks inside
// an XML comment are ignored — see findCommentRanges().
function findExchangeServerBlock(xml) {
  const commentRanges = findCommentRanges(xml);
  const serverRe = /<server\b[^>]*>[\s\S]*?<\/server>/g;
  const blocksById = new Map();
  let m;
  while ((m = serverRe.exec(xml)) !== null) {
    if (isInsideAnyRange(commentRanges, m.index)) continue;
    const idMatch = /<id>\s*([^<]*?)\s*<\/id>/.exec(m[0]);
    if (idMatch) blocksById.set(idMatch[1], m[0]);
  }
  for (const id of EXCHANGE_SERVER_IDS) {
    if (blocksById.has(id)) return blocksById.get(id);
  }
  return null;
}

// Read-only: extract { username, password } from whichever Exchange
// <server> block (v3 preferred, else v2) is present in an arbitrary
// settings-shaped XML file (used against ACB's acb_settings.xml, never
// against the real ~/.m2/settings.xml). Both ids share the same bearer
// token, so either one is a representative credential.
function extractExchangeServerCredential(xml) {
  const block = findExchangeServerBlock(xml);
  if (!block) return null;
  const username = /<username>([\s\S]*?)<\/username>/.exec(block)?.[1]?.trim();
  const password = /<password>([\s\S]*?)<\/password>/.exec(block)?.[1]?.trim();
  if (!username || !password) return null;
  return { username, password };
}

// Scan <acbTempDir>/<any-subdir>/acb_settings.xml and return the credential
// from whichever one was modified most recently — ACB refreshes the file on
// a timer while its backend is running, so recency is the best signal for
// "the currently active session" without knowing the backend's actual PID.
// Trade-off: a crashed backend's directory could in principle be the most
// recently *written* one and win over a live backend that hasn't rewritten
// its file yet since the crash — accepted here since this is already a
// fallback path (CLI session empty) and a stale ACB credential surfaces the
// same way any other stale one does, via looksLikeAuthFailure() at the mvn
// call site.
function readAcbSettingsCredentials(acbTempDir) {
  if (!existsSync(acbTempDir)) return null;
  let entries;
  try {
    entries = readdirSync(acbTempDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = entries
    .filter((e) => e.isDirectory())
    .map((e) => join(acbTempDir, e.name, 'acb_settings.xml'))
    .filter((p) => existsSync(p))
    .map((p) => ({ path: p, mtimeMs: statSync(p).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (candidates.length === 0) return null;

  const xml = readFileSync(candidates[0].path, 'utf8');
  return extractExchangeServerCredential(xml);
}

function readCredentials(opts) {
  const clientId = readConfValue('client_id');
  const clientSecret = readConfValue('client_secret');
  if (clientId && clientSecret) {
    return { kind: 'client', username: '~~~Client~~~', password: `${clientId}~?~${clientSecret}` };
  }
  const token = unwrapToken(readConfValue('token'));
  if (token) {
    return { kind: 'token', username: '~~~Token~~~', password: token };
  }

  const acbTempDir = opts.acbTempDir || ACB_TEMP_DIR_DEFAULT;
  const acbCreds = readAcbSettingsCredentials(acbTempDir);
  if (acbCreds) {
    return { kind: 'acb', username: acbCreds.username, password: acbCreds.password };
  }

  return null;
}

/**
 * Which kind of Anypoint session is available right now, without exposing the
 * credential itself: 'client' | 'token' (live anypoint-cli-v4 session),
 * 'password' (`conf username` + `conf password`, the setup the skill's
 * Prerequisites document — the CLI authenticates lazily on its first real
 * command, so `conf` alone never populates client_id/token), 'acb' (Anypoint
 * Code Builder's acb_settings.xml), or null when none exists. Step 1 uses it
 * to fail fast with "authenticate the Anypoint CLI" instead of letting a later
 * CLI/Maven call fail opaquely.
 *
 * 'password' is a CLI-only kind: readCredentials() (used to build the Maven
 * settings) does not return it, so it never changes what Maven receives.
 *
 * @param {{ acbTempDir?: string }} [opts]
 * @returns {'client'|'token'|'password'|'acb'|null}
 */
export function detectCredentialKind(opts = {}) {
  const found = readCredentials(opts);
  if (found && found.kind !== 'acb') return found.kind;
  // A CLI configured with username + password outranks the ACB fallback: the
  // CLI itself is set up, even though no token has been cached yet.
  if (readConfValue('username') && readConfValue('password')) return 'password';
  return found?.kind ?? null;
}

/**
 * <server><id> values declared more than once in a settings.xml (commented-out
 * blocks ignored). Maven accepts such a file with only a warning, and which
 * duplicate wins depends on merge order, so a correct credential can be
 * shadowed by a stale one with no 401 naming the cause.
 *
 * @param {string} xml contents of a settings.xml
 * @returns {string[]} ids with more than one live <server> block, in file order
 */
export function findDuplicateServerIds(xml) {
  const commentRanges = findCommentRanges(xml || '');
  const serverRe = /<server\b[^>]*>[\s\S]*?<\/server>/g;
  const counts = new Map();
  let m;
  while ((m = serverRe.exec(xml || '')) !== null) {
    if (isInsideAnyRange(commentRanges, m.index)) continue;
    const id = /<id>\s*([^<]*?)\s*<\/id>/.exec(m[0])?.[1];
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts].filter(([, n]) => n > 1).map(([id]) => id);
}

/**
 * Reads the real settings.xml (never writes it) and reports duplicate server
 * ids. Returns [] when the file is missing or unreadable.
 *
 * @param {string} [sourcePath] defaults to ~/.m2/settings.xml
 */
export function duplicateServerIdsIn(sourcePath = join(homedir(), '.m2', 'settings.xml')) {
  try {
    return findDuplicateServerIds(readFileSync(sourcePath, 'utf8'));
  } catch {
    return [];
  }
}

// Replace <username>/<password> inside every EXISTING <server> block whose
// <id> is in EXCHANGE_SERVER_IDS. Tolerant of child-element order and
// whitespace; every other <server>/<profile>/<mirror> in the file is left
// byte-for-byte untouched. A block inside an XML comment is left alone and
// does NOT count as "found" — a commented-out entry is not live. Returns
// { xml, foundIds } where foundIds is the set of EXCHANGE_SERVER_IDS that
// already had a (non-commented) block (and got refreshed).
//
// Every `.replace(regex, replacementString)` below uses a function as the
// replacement (even where it doesn't need to compute anything) rather than
// a plain string — a plain-string replacement is subject to String.replace's
// special `$&`/`$1`/`$$` pattern expansion, and creds.username/password are
// untrusted (CLI- or ACB-sourced) values that could coincidentally contain
// `$`. A function's return value is always inserted literally.
function patchExistingExchangeServers(xml, creds) {
  const commentRanges = findCommentRanges(xml);
  const serverRe = /<server\b[^>]*>[\s\S]*?<\/server>/g;
  const foundIds = new Set();
  const username = escapeXml(creds.username);
  const password = escapeXml(creds.password);
  const patched = xml.replace(serverRe, (block, offset) => {
    if (isInsideAnyRange(commentRanges, offset)) return block;
    const idMatch = /<id>\s*([^<]*?)\s*<\/id>/.exec(block);
    if (!idMatch || !EXCHANGE_SERVER_IDS.includes(idMatch[1])) return block;
    foundIds.add(idMatch[1]);
    let next = block;
    next = /<username>[\s\S]*?<\/username>/.test(next)
      ? next.replace(/<username>[\s\S]*?<\/username>/, () => `<username>${username}</username>`)
      : next.replace(/<\/server>/, () => `  <username>${username}</username>\n</server>`);
    next = /<password>[\s\S]*?<\/password>/.test(next)
      ? next.replace(/<password>[\s\S]*?<\/password>/, () => `<password>${password}</password>`)
      : next.replace(/<\/server>/, () => `  <password>${password}</password>\n</server>`);
    return next;
  });
  return { xml: patched, foundIds };
}

// For any EXCHANGE_SERVER_IDS not already present (per foundIds), append a
// brand-new <server> block with creds. A customer who's never run the DX
// plugin's own describe-connector (which would have provisioned the v3
// block) or who only ever declared the legacy v2 repository in their pom.xml
// may have neither block yet — this only ever touches the in-memory string
// that becomes the TEMP settings.xml copy, never the real file. Appends to
// an existing <servers>/<servers/> container if present, otherwise inserts a
// new <servers> container right after the <settings ...> opening tag. If
// there's no recognizable <settings ...> root at all (e.g. an empty file),
// this is a no-op and the missing ids stay missing — same as before.
function addMissingExchangeServers(xml, creds, foundIds) {
  const missingIds = EXCHANGE_SERVER_IDS.filter((id) => !foundIds.has(id));
  if (missingIds.length === 0) return { xml, addedIds: [] };

  const username = escapeXml(creds.username);
  const password = escapeXml(creds.password);
  // credential values are already XML-escaped above, so the only remaining
  // $-expansion risk is String.replace's own special pattern handling in
  // the two `.replace(regex, newBlocks)` calls below — both use a function
  // replacement to avoid it (same reasoning as patchExistingExchangeServers).
  const newBlocks = missingIds
    .map((id) => `    <server>\n      <id>${id}</id>\n      <username>${username}</username>\n      <password>${password}</password>\n    </server>\n`)
    .join('');

  if (/<servers>[\s\S]*?<\/servers>/.test(xml)) {
    return { xml: xml.replace(/<\/servers>/, () => `${newBlocks}  </servers>`), addedIds: missingIds };
  }
  if (/<servers\s*\/>/.test(xml)) {
    return { xml: xml.replace(/<servers\s*\/>/, () => `<servers>\n${newBlocks}  </servers>`), addedIds: missingIds };
  }
  if (/<settings\b[^>]*>/.test(xml)) {
    return { xml: xml.replace(/<settings\b[^>]*>/, (tag) => `${tag}\n  <servers>\n${newBlocks}  </servers>`), addedIds: missingIds };
  }
  // No <settings> root to anchor an insertion on (e.g. empty/malformed file)
  // — leave xml untouched, same as the pre-synthesis no-op behavior.
  return { xml, addedIds: [] };
}

/**
 * Writes a temp copy of the user's ~/.m2/settings.xml with the
 * anypoint-exchange-v2 and anypoint-exchange-v3 <server> credentials
 * refreshed from the live CLI session (or, when that session is empty,
 * ACB's own acb_settings.xml) — refreshing existing blocks and adding
 * whichever of the two is missing. Never mutates the real settings.xml.
 *
 * @param {{ sourcePath?: string, acbTempDir?: string }} [opts] sourcePath
 *   overrides ~/.m2/settings.xml, acbTempDir overrides
 *   ~/AnypointCodeBuilder/.tmp (for tests).
 * @returns {{ path: string|null, patched: boolean, credentialKind: 'client'|'token'|'acb'|null, warning?: string }}
 *   path is null only when sourcePath does not exist AND no CLI/ACB
 *   credential was found — there is nothing to pass to `mvn -s` in that
 *   case, so callers MUST omit `-s` rather than pass a nonexistent path
 *   (`mvn -s /nonexistent/settings.xml` hard-fails with "The specified
 *   user settings file does not exist"), e.g.
 *   `${MVN_SETTINGS:+-s} ${MVN_SETTINGS:+"$MVN_SETTINGS"}`. When sourcePath does not exist
 *   but a credential IS found (CLI or ACB), a brand-new minimal
 *   settings.xml is synthesized in the temp copy — path is non-null in
 *   that case too. Whenever a source file DOES exist, path is always
 *   non-null and safe to pass to `mvn -s <path>`, whether or not anything
 *   was patched.
 */
export function writeMavenSettings(opts = {}) {
  const sourcePath = opts.sourcePath || join(homedir(), '.m2', 'settings.xml');

  // Resolve credentials BEFORE checking whether sourcePath exists. A missing
  // ~/.m2/settings.xml is common for a first build on a machine (Maven
  // creates it lazily) and must not short-circuit past an active CLI/ACB
  // session — synthesize a minimal settings.xml from scratch in that case
  // rather than giving up with path: null while a live credential sits
  // unused.
  const creds = readCredentials(opts);

  if (!existsSync(sourcePath)) {
    if (!creds) {
      return { path: null, patched: false, credentialKind: null, warning: `${sourcePath} not found and no Anypoint CLI/ACB session credentials found; mvn will run with no custom settings.` };
    }
    const { xml: patchedXml, addedIds } = addMissingExchangeServers(
      '<settings>\n  <servers>\n  </servers>\n</settings>\n',
      creds,
      new Set()
    );
    const dir = mkdtempSync(join(tmpdir(), TEMP_DIR_PREFIX));
    const outPath = join(dir, 'settings.xml');
    writeFileSync(outPath, patchedXml, { mode: 0o600 });
    return { path: outPath, patched: addedIds.length > 0, credentialKind: creds.kind };
  }

  const xml = readFileSync(sourcePath, 'utf8');
  if (!creds) {
    return { path: sourcePath, patched: false, credentialKind: null, warning: 'No Anypoint CLI session credentials found (anypoint-cli-v4 conf client_id/client_secret/token empty, and no acb_settings.xml session found); using settings.xml as-is.' };
  }

  const { xml: refreshedXml, foundIds } = patchExistingExchangeServers(xml, creds);
  const { xml: patchedXml, addedIds } = addMissingExchangeServers(refreshedXml, creds, foundIds);
  if (foundIds.size === 0 && addedIds.length === 0) {
    return { path: sourcePath, patched: false, credentialKind: null, warning: `No <settings> root found in ${sourcePath} to add a <server><id>${EXCHANGE_SERVER_IDS.join('</id> or <id>')}</id> block to; using settings.xml as-is.` };
  }

  const dir = mkdtempSync(join(tmpdir(), TEMP_DIR_PREFIX));
  const outPath = join(dir, 'settings.xml');
  writeFileSync(outPath, patchedXml, { mode: 0o600 });
  return { path: outPath, patched: true, credentialKind: creds.kind };
}

/**
 * Deletes the temp dir writeMavenSettings() created for `path`, once mvn is
 * done reading it — the written file holds a plaintext bearer token/client
 * secret, and nothing else ever removes it. Safe to call with ANY path,
 * including null or the real ~/.m2/settings.xml (the `patched: false`
 * case): this only ever deletes a directory under os.tmpdir() whose name
 * has the exact mkdtempSync prefix writeMavenSettings() uses, so it can
 * never reach the user's real settings.xml or any other directory.
 *
 * @param {string|null|undefined} path the `path` field from a
 *   writeMavenSettings() result.
 */
export function cleanupMavenSettings(path) {
  if (!path) return;
  const dir = dirname(path);
  if (dirname(dir) !== tmpdir()) return;
  if (!basename(dir).startsWith(TEMP_DIR_PREFIX)) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup only — a failure here must never fail the caller.
  }
}

// writeMavenSettings() can only forward whatever credential the live CLI
// session currently reports — it has no way to know that credential is dead
// until Maven actually tries to use it. A 401 at that point is an EXPIRED
// SESSION, not a build defect: no code edit will fix it, and the Step 16/17
// retry classifiers must not burn a retry guessing at one. This is the
// signal callers check to route to "ask the user to re-login" instead.
//
// Deliberately contextual, not bare `\b401\b` / `\bUnauthorized\b` — those
// false-positive on ordinary Maven output that happens to contain the
// number or word (a download-speed log like "(401 kB at 2.0 MB/s)", or an
// XSD line/column reference like "flows.xml:[401,25]"), which would
// misroute a real code/XSD defect to the auth-failure path instead of the
// Step 16 code-fix classifier.
const AUTH_FAILURE_RE =
  /status code:\s*401|ReasonPhrase:\s*Unauthorized|Not authorized to access|\b401\s+Unauthorized\b/i;

/**
 * @param {string} mvnOutput combined stdout+stderr from a failed mvn run.
 * @returns {boolean} true when the failure looks like an expired/invalid
 *   Anypoint CLI session rather than a code/XSD/dependency defect.
 */
export function looksLikeAuthFailure(mvnOutput) {
  return AUTH_FAILURE_RE.test(mvnOutput || '');
}

// --- Failure classification -------------------------------------------------
//
// looksLikeAuthFailure() answers "is there a 401 anywhere?" — enough for the
// Exchange-session case, but it cannot tell WHOSE credential was rejected. Two
// very different fixes hide behind the same 401:
//   * Exchange (maven.anypoint.mulesoft.com): the Anypoint CLI session expired;
//     the skill's own settings writer can refresh it (re-login).
//   * MuleSoft's private/EE Nexus repos (repository.mulesoft.org/nexus*, e.g.
//     `private`, `releases-ee`): needs the user's own Enterprise repository
//     credentials in ~/.m2/settings.xml. The skill cannot mint those, and the
//     Exchange token is NOT accepted there. Running MUnit with an EE runtime
//     outside ACB/Studio hits this (mule-core-ee -> licm, runtime-impl BOMs).
// Sending the second to "re-login" or to the MUnit test-fix classes burns
// retries and invites an agent to improvise credentials.
//
// Only [ERROR] lines are inspected for the repo-specific kinds: Maven prints
// `[INFO] Downloading from <repo>` for every attempt, and an anonymous 401 from
// an EE repo is routinely logged and then ignored when another repo serves the
// artifact — a build that passes must not look like a credential failure.
//
// Embedded-runtime failures (e.g. munit-maven-plugin resolving the runtime BOM
// for an older Mule version) are different: Maven does not print them as
// `[ERROR]` lines. The child JVM's stack trace is copied into the log verbatim,
// with `Caused by: ...` and the top-level `pkg.SomeException: ...` line at
// column 0. Maven's own output is always `[LEVEL]`-prefixed, but a logger that
// prints a throwable (e.g. log4j after a `WARN` line) also leaves its stack
// trace at column 0 — and that can be a failed-then-recovered transfer, not the
// reason the build failed. So those stack-trace lines are trusted only when the
// log says the embedded container itself failed to boot (TERMINAL_EMBEDDED_RE),
// and only for the repo-specific kinds — NOT for the bare no-repo Exchange
// fallback below: a stack trace that merely mentions `status code: 401` with no
// repository (an app under test logging a downstream 401, say) says nothing
// about whose credential failed.
//
// Not every unprefixed or `[ERROR]` failure is about credentials. Two others are common enough
// to name, so the skill does not stop with a generic "build failed" on them: a dependency
// download that timed out (see TIMEOUT_TRANSFER_RE below), and on the baseline build (Step 3c)
// MUnit 2.x on the required Maven 3.9.x (see MUNIT_MAVEN_INCOMPAT_* below). The order is
// auth -> network-timeout -> munit-maven-incompat -> none, so a credential failure that shows
// up alongside either still wins, and a timeout wins over the MUnit crash.
const STATUS_RE = /status code:?\s*(401|403)|Return code is:?\s*(401|403)|\b(401|403)\s+(?:Unauthorized|Forbidden)\b/i;
// `Could not transfer artifact g:a:t:v from/to <id> (<url>): status code: 401 ...`
const TRANSFER_RE = /Could not transfer (?:artifact|metadata) (\S+) from\/to (\S+) \((https?:\/\/[^)\s]+)\)/i;
// `Failed to transfer file <url> with status code 401` (plugin resolution form)
const TRANSFER_URL_RE = /Failed to transfer file:?\s*(https?:\/\/\S+?)(?:\s+with)?\s+(?:return code|status code)/i;

// Maven's own error output: `[ERROR]` lines plus indented
// `Caused by`/`Failed to`/`Could not` continuation lines.
const ERROR_LINE_RE = /^\[ERROR\]|^\s+(?:Caused by|Failed to|Could not)/;
// Unprefixed (column-0) stack-trace lines, i.e. `Caused by: ...` or a top-level
// `org.x.SomeException: ...`. Maven's own output always starts with a `[LEVEL]`
// prefix, so [INFO]/[WARNING] download chatter never matches here.
const STACK_LINE_RE = /^(?:Caused by:|[\w$]+(?:\.[\w$]+)+(?:Exception|Error):)/;

// The embedded container failing to boot is what makes a stack-trace transfer
// failure the cause of the build failure rather than a handled one. Deliberately
// NOT "a munit-maven-plugin goal failed": an ordinary MUnit test failure names
// the same plugin, so that would open the gate for unrelated failures.
const TERMINAL_EMBEDDED_RE = /Cannot start embedded container|Could not find embedded container bom artifact/;

// MUnit 2.x on Maven 3.9: munit-maven-plugin:2.x:test boots its application structure with an
// embedded Aether service built against Maven 3.8; Maven 3.9 replaced Aether with Maven Resolver,
// so creating it dies with `java.lang.NullPointerException: modelCacheFactory cannot be null`
// (verified on 2.3.9 and 2.3.18, the last 2.x; 3.x is unaffected). Maven prints that exception
// as a column-0 stack-trace line after a `[WARNING] There was an error while creating an Aether
// service` line, and then fails the build with
// `[ERROR] Failed to execute goal com.mulesoft.munit.tools:munit-maven-plugin:2.3.9:test ... Fail to
// create application structure: NullPointerException`. BOTH must be present: the NPE alone can come
// from another plugin (the 3.x mule-maven-plugin builds the same Aether service) where swapping
// MUnit would not help, and the goal line alone is an ordinary MUnit 2.x test failure. The NPE text
// is not accepted on an `[INFO]`/`[DEBUG]` line (build chatter, not a failure).
const MUNIT_MAVEN_INCOMPAT_NPE_RE = /modelCacheFactory cannot be null/;
const MUNIT_MAVEN_INCOMPAT_GOAL_RE = /^\[ERROR\].*Failed to execute goal com\.mulesoft\.munit\.tools:munit-maven-plugin:(2\.[\w.-]*):/;

// Network timeouts. A stalled dependency download otherwise hangs on Maven's default request timeout
// (30 min). Maven 3.9.x (Resolver 1.9) reads `aether.connector.*`; Maven 3.10.x (Resolver 2.x) renamed
// them to `aether.transport.http.*` and reads only those, so both pairs are passed and each Maven ignores
// the pair it does not know. Every mvn call of the skill passes these four flags
// (SKILL.md spells them out in its own mvn commands; node scripts spread MAVEN_NETWORK_TIMEOUT_ARGS).
// requestTimeout is an IDLE per-read timeout (a slow download that keeps trickling data is never
// cut off); connectTimeout bounds the TCP connect. Maven does not retry either one. Neither caps the
// total build duration.
export const MAVEN_READ_TIMEOUT_MS = 120000;
export const MAVEN_CONNECT_TIMEOUT_MS = 30000;
export const MAVEN_NETWORK_TIMEOUT_ARGS = [
  `-Daether.connector.requestTimeout=${MAVEN_READ_TIMEOUT_MS}`,
  `-Daether.connector.connectTimeout=${MAVEN_CONNECT_TIMEOUT_MS}`,
  `-Daether.transport.http.requestTimeout=${MAVEN_READ_TIMEOUT_MS}`,
  `-Daether.transport.http.connectTimeout=${MAVEN_CONNECT_TIMEOUT_MS}`,
];

// Maven 3.9.x prints a timed-out transfer as
//   `Could not transfer artifact <g:a:ext:v> from/to <repoId> (<url>): Read timed out`
//   `Could not transfer artifact <g:a:ext:v> from/to <repoId> (<url>): Connect to <host>:<port> [/<ip>] failed: Connect timed out`
// (`Operation timed out` when the OS gives up on the connect first; `Connection timed out` on Linux,
// where the JDK's ConnectException reads `... failed: Connection timed out`, sometimes with a trailing
// ` (Connection timed out)`; `connect timed out` in the JDK's own spelling). The same tail ends both the jar and the pom / artifact-descriptor / plugin forms; only
// the text before `Could not transfer` varies, so it is not matched. Only `[ERROR]` lines (and the
// embedded-container stack lines, see TERMINAL_EMBEDDED_RE) are read, as for the auth kinds: a
// `[WARNING] Could not transfer ...` is a transfer Maven recovered from (another repo served the
// artifact) and must not look like the reason the build failed.
const TIMEOUT_TRANSFER_RE =
  /Could not transfer (?:artifact|metadata) (\S+) from\/to (\S+) \((https?:\/\/[^)\s]+)\): (Read timed out|Connect to .*? failed: (?:Connect|Connection|Operation) timed out)/i;

function hostAndPath(url) {
  try {
    const u = new URL(url);
    return { host: u.hostname, path: u.pathname };
  } catch {
    return { host: '', path: '' };
  }
}

function repoKind(repoId, url) {
  const { host, path } = hostAndPath(url || '');
  if (host === 'repository.mulesoft.org' && /^\/nexus/.test(path)) return 'mulesoft-ee-auth';
  if (/^(mulesoft-private|MuleRepository)$/i.test(repoId || '')) return 'mulesoft-ee-auth';
  if (host === 'maven.anypoint.mulesoft.com' || /\/exchange\/maven/.test(path)) return 'exchange-auth';
  if (/^anypoint-exchange/i.test(repoId || '')) return 'exchange-auth';
  return 'other-repo-auth';
}

/**
 * Classify a FAILED mvn run's output by whose credential was rejected, as a network timeout
 * downloading a dependency, or as the MUnit-2.x-on-Maven-3.9 toolchain incompatibility.
 *
 * @param {string} mvnOutput combined stdout+stderr from a failed mvn run.
 * @returns {{kind: 'mulesoft-ee-auth'|'exchange-auth'|'other-repo-auth'|'network-timeout'|'munit-maven-incompat'|'none',
 *   repoId: string|null, url: string|null, artifact: string|null, hint: string|null,
 *   timeoutType?: 'read'|'connect'}}
 *   `mulesoft-ee-auth` / `other-repo-auth` mean the USER must add credentials for
 *   that repo id to ~/.m2/settings.xml — not a code defect, no retry should be
 *   spent. `exchange-auth` means the Anypoint CLI session expired.
 *   `network-timeout` means a dependency download hit MAVEN_READ_TIMEOUT_MS of silence
 *   (`timeoutType: 'read'`) or could not connect within MAVEN_CONNECT_TIMEOUT_MS
 *   (`timeoutType: 'connect'`) — the network path to that repository, not an app defect and
 *   not a credential problem; the build is re-run once unchanged and, if it times out again,
 *   the user checks network/VPN/proxy access (Step 3c stops instead of re-running); no
 *   fix-attempt retry is spent. `timeoutType` is present only on this kind. Checked AFTER the
 *   auth kinds (a credential rejection in the same log wins) and BEFORE `munit-maven-incompat`.
 *   `munit-maven-incompat` means munit-maven-plugin 2.x crashed on Maven 3.9.x
 *   (`NullPointerException: modelCacheFactory cannot be null`) — a toolchain
 *   incompatibility, not an app defect and not a credential problem; the remedy is
 *   MUnit 3.x (or a packaging-only baseline). `none` means "not one of these;
 *   classify as a code/test defect".
 */
export function classifyMavenFailure(mvnOutput) {
  const text = String(mvnOutput || '');
  const lines = text.split('\n');
  const errorLines = lines.filter((l) => ERROR_LINE_RE.test(l));
  const stackLines = TERMINAL_EMBEDDED_RE.test(text) ? lines.filter((l) => STACK_LINE_RE.test(l)) : [];
  for (const line of [...errorLines, ...stackLines]) {
    if (!STATUS_RE.test(line)) continue;
    const m = TRANSFER_RE.exec(line);
    if (m) {
      const [, artifact, repoId, url] = m;
      const kind = repoKind(repoId, url);
      return { kind, repoId, url, artifact, hint: authHint(kind, repoId, url) };
    }
    const u = TRANSFER_URL_RE.exec(line);
    if (u) {
      const kind = repoKind('', u[1]);
      return { kind, repoId: null, url: u[1], artifact: null, hint: authHint(kind, null, u[1]) };
    }
  }
  // A 401 with no parsable repo: keep the legacy behaviour (Exchange session).
  // Deliberately errorLines only — see the stack-trace note above.
  if (errorLines.some((l) => AUTH_FAILURE_RE.test(l))) {
    return { kind: 'exchange-auth', repoId: null, url: null, artifact: null, hint: authHint('exchange-auth') };
  }
  // After every auth check above: a rejected credential is deterministic and only the user can fix
  // it, whereas a timeout can be transient, so when a log holds both the auth failure is what to
  // act on first (it would fail the re-run anyway). Before the MUnit check: a download that timed
  // out means the build never got far enough for the MUnit crash to be the reason it failed.
  for (const line of [...errorLines, ...stackLines]) {
    const t = TIMEOUT_TRANSFER_RE.exec(line);
    if (!t) continue;
    const [, artifact, repoId, url, what] = t;
    const timeoutType = /^Read/i.test(what) ? 'read' : 'connect';
    return { kind: 'network-timeout', timeoutType, artifact, repoId, url, hint: timeoutHint(timeoutType, artifact, repoId, url) };
  }
  // Last: after every auth and timeout check above.
  const munitGoal = lines.map((l) => MUNIT_MAVEN_INCOMPAT_GOAL_RE.exec(l)).find(Boolean);
  if (munitGoal && lines.some((l) => !/^\[(?:INFO|DEBUG)\]/.test(l) && MUNIT_MAVEN_INCOMPAT_NPE_RE.test(l))) {
    return { kind: 'munit-maven-incompat', repoId: null, url: null, artifact: null, hint: munitIncompatHint(munitGoal[1]) };
  }
  return { kind: 'none', repoId: null, url: null, artifact: null, hint: null };
}

function timeoutHint(timeoutType, artifact, repoId, url) {
  const stalled = timeoutType === 'read'
    ? `the download stalled (no data received for ${MAVEN_READ_TIMEOUT_MS / 1000} s)`
    : `Maven could not connect within ${MAVEN_CONNECT_TIMEOUT_MS / 1000} s`;
  return (
    `Maven timed out downloading ${artifact} from repository '${repoId}' (${url}): ${stalled}. ` +
    `This is a network problem reaching that repository, not a defect in the app, not an expired ` +
    `session, and no code edit fixes it. It needs working network, VPN and proxy access to ${url}.`
  );
}

function munitIncompatHint(munitVersion) {
  return (
    `munit-maven-plugin ${munitVersion} (MUnit 2.x) cannot run on Maven 3.9.x: it fails with ` +
    `"NullPointerException: modelCacheFactory cannot be null" while creating its Aether service. ` +
    `This is not a defect in the app and not an expired session, and no code edit fixes it. ` +
    `MUnit 3.x runs on Maven 3.9.x: run the baseline's tests on the latest MUnit (Step 3c swap, ` +
    `not persisted), or build the baseline packaging-only with -DskipTests.`
  );
}

function authHint(kind, repoId, url) {
  if (kind === 'exchange-auth') {
    return 'The Anypoint CLI session looks expired. Ask the user to re-authenticate the Anypoint CLI, then retry.';
  }
  const id = repoId || '<repository-id>';
  const where = url ? ` (${url})` : '';
  return (
    `Maven was rejected by repository '${id}'${where}. This repository needs the user's own ` +
    `MuleSoft Enterprise repository credentials — NOT the Anypoint/Exchange token. They go in ` +
    `~/.m2/settings.xml (not pom.xml) as a <server> whose <id> equals the repository id: ` +
    `<server><id>${id}</id><username>…</username><password>…</password></server>. ` +
    `See https://docs.mulesoft.com/mule-runtime/latest/maven-reference#configure-mulesoft-enterprise-repository . ` +
    `Do not create, guess, copy or reuse credentials for it.`
  );
}
