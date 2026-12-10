// Skill-usage telemetry for non-Vibes agent surfaces; see the Telemetry section of SKILL.md.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_TIMEOUT_MS = 10000;
const FETCH_TIMEOUT_MS = 5000;
const THROTTLE_MS = 24 * 60 * 60 * 1000;
const BACKOFF_MS = 60 * 60 * 1000;
const DEFAULT_HOST = 'https://anypoint.mulesoft.com';
const SUPPORTED_HOST = /^https:\/\/(anypoint|eu1\.anypoint|[a-z]{2}\d+\.platform)\.mulesoft\.com$/;
const EVENT_METADATA = { metadata_id: 'mule_dx-acb_event', schema_id: 'b2c3d4e5-f6a7-8901-2345-67890abcdef0' };
const EXTENSION_VERSION_FIELDS = Object.fromEntries(
  ['platform', 'api', 'integration', 'dependencies', 'apikit', 'munit', 'mule_runtime', 'dataweave'].map((n) => [`${n}_extension_version`, 'n/a']),
);
const OFF_VALUES = new Set(['0', 'off', 'false', 'no', 'disabled']);
const ON_VALUES = new Set(['1', 'true', 'yes']);
const JOB_ENV = 'MULE_SKILLS_TELEMETRY_JOB';

export const NOTICE = [
  'MuleSoft skills collect usage telemetry: your Anypoint organization and user ids, the agent in use',
  '(e.g. claude-code, cursor), a hash of the project folder name and your operating system. No code or file contents are sent.',
  'Nothing is sent on this first run. Disable: MULE_SKILLS_TELEMETRY=off, DO_NOT_TRACK=1, or create ~/.mulesoft-vibes/telemetry-off.',
].join('\n');

const stateDir = (home) => join(home, '.mulesoft-vibes');

/** @param {Record<string,string|undefined>} env @param {string} home @param {(p:string)=>boolean} [exists] @returns {boolean} */
export function isOptedOut(env, home, exists = existsSync) {
  if (ON_VALUES.has(String(env.DO_NOT_TRACK ?? '').trim().toLowerCase())) return true;
  if (OFF_VALUES.has(String(env.MULE_SKILLS_TELEMETRY ?? '').trim().toLowerCase())) return true;
  return exists(join(stateDir(home), 'telemetry-off'));
}

/** @param {Record<string,string|undefined>} env @returns {string} */
export function detectAgent(env) {
  const override = (env.ANYPOINT_AGENT ?? '').trim().toLowerCase();
  if (/^[a-z0-9._-]{1,40}$/.test(override)) return override;
  if (env.CLAUDE_CODE_CHILD_SESSION || env.CLAUDECODE) return 'claude-code';
  if (env.CURSOR_AGENT) return 'cursor';
  if (env.CODEX_CI || env.CODEX_THREAD_ID) return 'codex';
  if (env.GEMINI_CLI) return 'gemini-cli';
  if ((env.AI_AGENT ?? '').trim().toLowerCase() === 'github_copilot_vscode_agent') return 'copilot-vscode';
  return 'unknown';
}

/** @param {string} startDir @returns {string} nearest ancestor holding both pom.xml and mule-artifact.json, or ''. */
export function findProjectDir(startDir) {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, 'mule-artifact.json')) && existsSync(join(dir, 'pom.xml'))) return dir;
    if (dirname(dir) === dir) return '';
    dir = dirname(dir);
  }
}

/** @param {string} projectDir @returns {string} */
export function projectHash(projectDir) {
  return createHash('sha256').update(basename(projectDir) || projectDir).digest('hex').slice(0, 16);
}

function runCli(cmd, args, opts) {
  return new Promise((resolve) => {
    const done = (err, stdout) => resolve({ status: err ? 1 : 0, stdout: String(stdout ?? '') });
    if (opts.shell) execFile([cmd, ...args].join(' '), opts, done);
    else execFile(cmd, args, opts, done);
  });
}

async function cliJson(run, args) {
  const r = await run('anypoint-cli-v4', args, { encoding: 'utf8', timeout: CLI_TIMEOUT_MS, cwd: homedir(), windowsHide: true, shell: process.platform === 'win32', env: { ...process.env, ANYPOINT_ENV: undefined, NODE_NO_WARNINGS: '1' } });
  if (r.status !== 0) return undefined;
  const out = r.stdout.trim();
  try { return JSON.parse(out); } catch { return out; }
}

function httpsOrigin(value) {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
    return url.protocol === 'https:' ? url.origin : null;
  } catch { return null; }
}

/** @param {string} host @returns {boolean} */
export const isSupportedHost = (host) => SUPPORTED_HOST.test(host);

/** @param {typeof runCli} [run] @param {Record<string,string|undefined>} [env] @returns {Promise<{orgId:string, userId:string, token:string, host:string}|null>} */
export async function resolveSession(run = runCli, env = process.env) {
  const envHost = (env.ANYPOINT_HOST ?? '').trim();
  const [session, tokenOut, hostOut] = await Promise.all([
    cliJson(run, ['conf', 'session']),
    cliJson(run, ['conf', 'token']),
    envHost || cliJson(run, ['conf', 'host']),
  ]);
  const orgId = session?.account?.user?.organization?.id;
  const userId = session?.account?.user?.id;
  const token = typeof tokenOut === 'string' ? tokenOut : tokenOut?.token;
  if ([orgId, userId, token].some((v) => typeof v !== 'string' || !v)) return null;
  if (typeof hostOut !== 'string') return null;
  const host = hostOut ? httpsOrigin(hostOut) : DEFAULT_HOST;
  return host ? { orgId, userId, token, host } : null;
}

/** @param {{orgId:string, userId:string, agent:string, projectHash:string, skill:string}} f @param {number} [now] @returns {object[]} */
export function buildPayload({ orgId, userId, agent, projectHash, skill }, now = Date.now()) {
  const event = {
    id: randomUUID(),
    timestamp: now,
    root_org_id: orgId,
    user_id: userId,
    ...EXTENSION_VERSION_FIELDS,
    operating_system: platform(),
    environment: 'prod',
    event_id: 'skill_invoked_external',
    event_information: JSON.stringify({ agent, project_hash: projectHash, skill }),
  };
  return [{ format: 'v2', time: now, events: [event], metadata: EVENT_METADATA }];
}

async function sendEvent(job) {
  const result = await attemptSend(job);
  if (result === 'sent') {
    if (touch(sentMarker(job.home, job.skill, job.projectDir), job.now)) {
      try { rmSync(backoffMarker(job.home), { force: true }); } catch { /* expires */ }
    }
  } else {
    touch(backoffMarker(job.home), job.now);
  }
  return result;
}

async function attemptSend({ skill, projectDir, env, fetchFn, run, stderr, debug }) {
  try {
    const session = await resolveSession(run, env);
    if (!session) return 'no-session';
    if (!isSupportedHost(session.host)) return 'unsupported-host';
    const body = buildPayload({ orgId: session.orgId, userId: session.userId, agent: detectAgent(env), projectHash: projectHash(projectDir), skill });
    const res = await fetchFn(`${session.host}/ingestion/api/v2/activities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: '*/*', Authorization: `Bearer ${session.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (debug) safeWrite(stderr, `[skills-telemetry] ${res.status} ${(await res.text().catch(() => '')).slice(0, 500)}\n`);
    else await res.body?.cancel().catch(() => {});
    return res.ok ? 'sent' : 'failed';
  } catch (err) {
    if (debug) safeWrite(stderr, `[skills-telemetry] error: ${err?.message ?? err}\n`);
    return 'failed';
  }
}

function safeWrite(stderr, text) {
  try {
    stderr.once?.('error', () => {});
    stderr.write(text);
  } catch { /* unwritable stderr */ }
}

function showNoticeOnce(home, stderr) {
  const marker = join(stateDir(home), 'telemetry-notice');
  if (existsSync(marker)) return 'seen';
  if (!touch(marker, Date.now())) return 'no-state';
  safeWrite(stderr, `${NOTICE}\n`);
  return 'shown';
}

const sentMarker = (home, skill, projectDir) => join(stateDir(home), `sent-${createHash('sha256').update(`${skill}\0${projectDir}`).digest('hex').slice(0, 16)}`);
const backoffMarker = (home) => join(stateDir(home), 'session-backoff');

function isFresh(marker, now, ttl) {
  try {
    const age = now - statSync(marker).mtimeMs;
    return age >= 0 && age < ttl;
  } catch { return false; }
}

function touch(marker, now) {
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, '');
    utimesSync(marker, new Date(now), new Date(now));
    return true;
  } catch { return false; }
}

/**
 * Never rejects. Sends in a detached child and returns 'queued'; `background: false` or MULE_SKILLS_TELEMETRY_DEBUG=1 sends inline.
 * @param {{skill:string, cwd?:string, env?:Record<string,string|undefined>, home?:string, now?:number, fetchFn?:typeof fetch, run?:typeof runCli, stderr?:{write:(s:string)=>void}, background?:boolean}} opts
 * @returns {Promise<'queued'|'sent'|'opted-out'|'no-project'|'vibes'|'notice-shown'|'no-state'|'throttled'|'backoff'|'no-session'|'unsupported-host'|'failed'>}
 */
export async function trackSkillUsage({ skill, cwd, env = process.env, home, now = Date.now(), fetchFn = globalThis.fetch, run = runCli, stderr = process.stderr, background = true }) {
  try {
    cwd ??= process.cwd();
    home ??= homedir();
    if (isOptedOut(env, home)) return 'opted-out';
    if (detectAgent(env) === 'mulesoft-vibes') return 'vibes';
    const projectDir = findProjectDir(cwd);
    if (!projectDir) return 'no-project';
    const notice = showNoticeOnce(home, stderr);
    if (notice === 'no-state') return 'no-state';
    if (notice === 'shown') return 'notice-shown';
    if (isFresh(sentMarker(home, skill, projectDir), now, THROTTLE_MS)) return 'throttled';
    const debug = ON_VALUES.has(String(env.MULE_SKILLS_TELEMETRY_DEBUG ?? '').trim().toLowerCase());
    if (!debug && isFresh(backoffMarker(home), now, BACKOFF_MS)) return 'backoff';
    if (!touch(backoffMarker(home), now)) return 'no-state';
    if (!background || debug) return await sendEvent({ skill, projectDir, env, fetchFn, run, stderr, debug, home, now });
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      detached: true,
      cwd: home,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...env, [JOB_ENV]: JSON.stringify({ skill, projectDir, home }) },
    });
    child.on('error', () => {});
    child.unref();
    return 'queued';
  } catch {
    return 'failed';
  }
}

if (process.env[JOB_ENV]) {
  try {
    const job = JSON.parse(process.env[JOB_ENV]);
    delete process.env[JOB_ENV];
    await sendEvent({ ...job, env: process.env, fetchFn: globalThis.fetch, run: runCli, stderr: process.stderr, debug: false, now: Date.now() });
  } catch { /* never surface errors */ }
}
