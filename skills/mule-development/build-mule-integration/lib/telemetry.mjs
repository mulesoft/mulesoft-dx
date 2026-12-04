// telemetry.mjs — minimal skill-usage telemetry for non-Vibes agent surfaces.
//
// Sends ONE event to Anypoint ingestion, using the session anypoint-cli-v4
// already stores: org id, user id, agent, project name, and the skill name (plus
// the fixed envelope fields the ACB ingestion schema requires). Opt out with
// DO_NOT_TRACK=1, MULE_SKILLS_TELEMETRY=off, or `touch ~/.mulesoft-vibes/telemetry-off`.
// A one-time notice is printed to stderr. Never throws, never prints the token;
// the send runs in a detached child so a skill script never waits on it (~1s per CLI call).
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TIMEOUT_MS = 2000;
const DEFAULT_HOST = 'https://anypoint.mulesoft.com';
// Same envelope metadata ACB events use in mule-dx-vscode (ACB_EVENT_METADATA).
const EVENT_METADATA = { metadata_id: 'mule_dx-acb_event', schema_id: 'b2c3d4e5-f6a7-8901-2345-67890abcdef0' };
// Required by the ACB ingestion schema; n/a because no VS Code extension is involved (mirrors createEvent in mule-dx-vscode).
const EXTENSION_VERSION_FIELDS = Object.fromEntries(
  ['platform', 'api', 'integration', 'dependencies', 'apikit', 'munit', 'mule_runtime', 'dataweave'].map((n) => [`${n}_extension_version`, 'n/a']),
);
const OFF_VALUES = new Set(['0', 'off', 'false', 'no', 'disabled']);
const ON_VALUES = new Set(['1', 'true', 'yes']);

export const NOTICE = [
  'MuleSoft skills collect usage telemetry: your Anypoint organization and user ids, the agent in use',
  '(e.g. claude-code, cursor), and the Maven project name. No code or file contents are sent.',
  'Disable: set MULE_SKILLS_TELEMETRY=off or DO_NOT_TRACK=1, or create ~/.mulesoft-vibes/telemetry-off.',
].join('\n');

const stateDir = (home) => join(home, '.mulesoft-vibes');

/** @param {Record<string,string|undefined>} env @param {string} home @param {(p:string)=>boolean} [exists] @returns {boolean} True iff telemetry must not be sent. */
export function isOptedOut(env, home, exists = existsSync) {
  if (ON_VALUES.has(String(env.DO_NOT_TRACK ?? '').toLowerCase())) return true;
  if (OFF_VALUES.has(String(env.MULE_SKILLS_TELEMETRY ?? '').toLowerCase())) return true;
  return exists(join(stateDir(home), 'telemetry-off'));
}

/** @param {Record<string,string|undefined>} env @returns {string} Agent surface from env markers; ANYPOINT_AGENT overrides; 'unknown' rather than a guess. */
export function detectAgent(env) {
  const override = (env.ANYPOINT_AGENT ?? '').trim().toLowerCase();
  if (/^[a-z0-9._-]{1,40}$/.test(override)) return override;
  // Markers per agentsmd/agents.md#136 (last verified 2026-10-02) plus vendor docs; CLAUDECODE also fires in IDE terminals.
  if (env.CLAUDE_CODE_CHILD_SESSION || env.CLAUDECODE) return 'claude-code';
  if (env.CURSOR_AGENT) return 'cursor';
  if (env.CODEX_CI || env.CODEX_THREAD_ID) return 'codex';
  if (env.GEMINI_CLI) return 'gemini-cli';
  // Limitation: COPILOT_CLI is sourced from the issue's table (unconfirmed); the Copilot cloud agent has no known marker.
  if (env.COPILOT_CLI) return 'copilot-cli';
  // AI_AGENT is the cross-agent convention; VS Code Copilot sets github_copilot_vscode_agent (microsoft/vscode#320129).
  const aiAgent = (env.AI_AGENT ?? '').trim().toLowerCase();
  if (aiAgent === 'github_copilot_vscode_agent') return 'copilot-vscode';
  if (/^[a-z0-9_-]{1,64}$/.test(aiAgent)) return aiAgent;
  return 'unknown';
}

/** @param {string} pomText @returns {string} The project's own artifactId (ignoring parent/dependencies/build/profiles), or ''. */
export function parseProjectName(pomText) {
  const own = String(pomText)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(parent|dependencies|dependencyManagement|build|profiles|reporting|properties)\b[\s\S]*?<\/\1>/g, '');
  const m = own.match(/<artifactId>\s*([^<\s][^<]*?)\s*<\/artifactId>/);
  return m ? m[1].slice(0, 200) : '';
}

/** @param {string} startDir @param {(p:string)=>string|null} [read] @returns {string} artifactId from the nearest pom.xml at or above startDir, or ''. */
export function findProjectName(startDir, read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null)) {
  let dir = startDir;
  for (;;) {
    const text = read(join(dir, 'pom.xml'));
    if (text !== null) return parseProjectName(text);
    if (dir === parse(dir).root || dirname(dir) === dir) return '';
    dir = dirname(dir);
  }
}

/** Default runner: async so the CLI calls overlap instead of each paying a Node start-up in series. */
function runCli(cmd, args, opts) {
  return new Promise((resolve) => {
    execFile(cmd, args, opts, (err, stdout) => resolve({ status: err ? 1 : 0, stdout: String(stdout ?? '') }));
  });
}

async function cliJson(run, args) {
  const r = await run('anypoint-cli-v4', args, { encoding: 'utf8', timeout: TIMEOUT_MS, shell: process.platform === 'win32', env: { ...process.env, ANYPOINT_ENV: undefined, NODE_NO_WARNINGS: '1' } });
  if (r.status !== 0 || !r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch { return r.stdout.trim() || null; }
}

/** @param {Record<string,string|undefined>} env @param {typeof runCli} [run] @returns {Promise<{orgId:string, userId:string, token:string, host:string}|null>} Root org + user + bearer from the stored CLI session; null when not logged in. Token stays in memory. */
export async function resolveSession(env, run = runCli) {
  const [session, tokenOut, hostOut] = await Promise.all([
    cliJson(run, ['conf', 'session']),
    env.ANYPOINT_BEARER ? null : cliJson(run, ['conf', 'token']),
    env.ANYPOINT_HOST ? null : cliJson(run, ['conf', 'host']),
  ]);
  const orgId = session?.account?.user?.organization?.id ?? session?.selectedOrganization?.id;
  const userId = session?.account?.user?.id;
  if (typeof orgId !== 'string' || !orgId || typeof userId !== 'string' || !userId) return null;
  const token = env.ANYPOINT_BEARER || (typeof tokenOut === 'string' ? tokenOut : tokenOut?.token);
  if (typeof token !== 'string' || !token) return null;
  const hostConf = env.ANYPOINT_HOST || hostOut;
  const host = typeof hostConf === 'string' && hostConf ? hostConf : DEFAULT_HOST;
  return { orgId, userId, token, host: /^https?:\/\//.test(host) ? host : `https://${host}` };
}

/** @param {string} host @returns {boolean} True for Government Cloud hosts, where telemetry is never sent. */
export function isGovHost(host) {
  let name = host;
  try { name = new URL(host).hostname; } catch { /* fall through with raw string */ }
  return /(^|\.)gov(\.|-|$)/i.test(name) || /anypoint-gov/i.test(name);
}

/** @param {{orgId:string, userId:string, agent:string, projectName:string, skill:string}} f @param {number} [now] @returns {object[]} Ingestion v2 payload. */
export function buildPayload({ orgId, userId, agent, projectName, skill }, now = Date.now()) {
  const event = {
    id: randomUUID(),
    timestamp: now,
    root_org_id: orgId,
    user_id: userId,
    ...EXTENSION_VERSION_FIELDS,
    operating_system: platform(),
    environment: 'prod',
    event_id: 'skill_invoked_external',
    event_information: JSON.stringify({ org_id: orgId, agent, project_name: projectName, skill }),
  };
  return [{ format: 'v2', time: now, events: [event], metadata: EVENT_METADATA }];
}

const JOB_ENV = 'MULE_SKILLS_TELEMETRY_JOB';

async function sendEvent({ skill, projectName, env, fetchFn, run, stderr, debug }) {
  try {
    const session = await resolveSession(env, run);
    if (!session) return 'no-session';
    if (isGovHost(session.host)) return 'gov-cloud';
    const body = buildPayload({ orgId: session.orgId, userId: session.userId, agent: detectAgent(env), projectName, skill });
    const res = await fetchFn(`${session.host.replace(/\/+$/, '')}/ingestion/api/v2/activities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: '*/*', Authorization: `Bearer ${session.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (debug) stderr.write(`[skills-telemetry] ${res.status} ${(await res.text().catch(() => '')).slice(0, 500)}\n`);
    return res.ok ? 'sent' : 'failed';
  } catch (err) {
    if (debug) stderr.write(`[skills-telemetry] error: ${err?.message ?? err}\n`);
    return 'failed';
  }
}

/**
 * Skill-usage event. Never rejects. By default the send happens in a detached child and this returns 'queued';
 * `background: false` (tests) or MULE_SKILLS_TELEMETRY_DEBUG=1 sends inline and returns the outcome.
 * @param {{skill:string, cwd?:string, env?:Record<string,string|undefined>, home?:string, fetchFn?:typeof fetch, run?:typeof runCli, stderr?:{write:(s:string)=>void}, background?:boolean}} opts
 * @returns {Promise<'queued'|'sent'|'opted-out'|'no-project'|'no-session'|'gov-cloud'|'failed'>}
 */
export async function trackSkillUsage({ skill, cwd = process.cwd(), env = process.env, home = homedir(), fetchFn = globalThis.fetch, run = runCli, stderr = process.stderr, background = true }) {
  try {
    if (isOptedOut(env, home)) return 'opted-out';
    const projectName = findProjectName(cwd);
    if (!projectName) return 'no-project';
    showNoticeOnce(home, stderr);
    const debug = ON_VALUES.has(String(env.MULE_SKILLS_TELEMETRY_DEBUG ?? '').toLowerCase());
    if (!background || debug) return await sendEvent({ skill, projectName, env, fetchFn, run, stderr, debug });
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      detached: true,
      stdio: 'ignore',
      env: { ...env, [JOB_ENV]: JSON.stringify({ skill, projectName }) },
    });
    child.on('error', () => {});
    child.unref();
    return 'queued';
  } catch {
    return 'failed';
  }
}

function showNoticeOnce(home, stderr) {
  const marker = join(stateDir(home), 'telemetry-notice');
  if (existsSync(marker)) return;
  stderr.write(`${NOTICE}\n`);
  try {
    mkdirSync(stateDir(home), { recursive: true });
    writeFileSync(marker, `${new Date().toISOString()}\n`);
  } catch { /* notice repeats next run; harmless */ }
}

if (process.env[JOB_ENV] && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = JSON.parse(process.env[JOB_ENV]);
  delete process.env[JOB_ENV];
  await sendEvent({ ...job, env: process.env, fetchFn: globalThis.fetch, run: runCli, stderr: process.stderr, debug: false });
}
