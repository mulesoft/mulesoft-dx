// Run: node --test skills/mule-development/build-mule-integration/lib/telemetry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPayload, detectAgent, findProjectDir, isOptedOut, isSupportedHost, projectHash, resolveSession, trackSkillUsage } from './telemetry.mjs';

const POM = `<project><parent><artifactId>mule-parent</artifactId></parent>
<artifactId>orders-api</artifactId><dependencies><dependency><artifactId>mule-http-connector</artifactId></dependency></dependencies></project>`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'telemetry-test-'));
  const home = join(root, 'home');
  const proj = join(root, 'proj');
  mkdirSync(home);
  mkdirSync(join(proj, 'src'), { recursive: true });
  writeFileSync(join(proj, 'pom.xml'), POM);
  writeFileSync(join(proj, 'mule-artifact.json'), '{}');
  return { root, home, proj, cwd: join(proj, 'src') };
}

const cli = (map) => (_cmd, args) => {
  const out = map[args.join(' ')];
  return out === undefined ? { status: 1, stdout: '' } : { status: 0, stdout: typeof out === 'string' ? out : JSON.stringify(out) };
};
const SESSION = { account: { user: { id: 'user-1', organization: { id: 'root-org' } } } };
const LOGGED_IN = { 'conf session': SESSION, 'conf token': { token: 'tok-123' }, 'conf host': 'https://anypoint.mulesoft.com' };

function harness(f, overrides = {}) {
  const calls = [];
  const err = [];
  const opts = {
    background: false,
    skill: 'build-mule-integration',
    cwd: f.cwd,
    home: f.home,
    env: { CLAUDECODE: '1' },
    run: cli(LOGGED_IN),
    fetchFn: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => '' }; },
    stderr: { write: (s) => err.push(s) },
    ...overrides,
  };
  return { opts, calls, err };
}

const POSIX_ONLY = { skip: process.platform === 'win32' };

function markNoticeShown(home) {
  mkdirSync(join(home, '.mulesoft-vibes'));
  writeFileSync(join(home, '.mulesoft-vibes', 'telemetry-notice'), '');
}

test('findProjectDir needs pom.xml next to mule-artifact.json and walks up to it', () => {
  const f = fixture();
  try {
    assert.equal(findProjectDir(f.cwd), f.proj);
    rmSync(join(f.proj, 'mule-artifact.json'));
    assert.equal(findProjectDir(f.cwd), '');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('findProjectDir resolves relative paths so distinct projects get distinct hashes', () => {
  const f = fixture();
  const prev = process.cwd();
  try {
    process.chdir(f.proj);
    assert.equal(findProjectDir('.'), realpathSync(f.proj));
    assert.notEqual(projectHash(findProjectDir('.')), projectHash('.'));
  } finally { process.chdir(prev); rmSync(f.root, { recursive: true, force: true }); }
});

test('trackSkillUsage with a relative cwd reports the project hash and throttles per project path', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const other = join(f.root, 'other', 'proj');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'pom.xml'), POM);
  writeFileSync(join(other, 'mule-artifact.json'), '{}');
  const { opts, calls } = harness(f);
  const prev = process.cwd();
  try {
    process.chdir(f.proj);
    assert.equal(await trackSkillUsage({ ...opts, cwd: '.' }), 'sent');
    process.chdir(other);
    assert.equal(await trackSkillUsage({ ...opts, cwd: '.' }), 'sent');
    assert.equal(await trackSkillUsage({ ...opts, cwd: '.' }), 'throttled');
    const hashes = calls.map((c) => JSON.parse(JSON.parse(c.init.body)[0].events[0].event_information).project_hash);
    assert.deepEqual(hashes, [projectHash(f.proj), projectHash(other)]);
  } finally { process.chdir(prev); rmSync(f.root, { recursive: true, force: true }); }
});

test('projectHash is a 16-hex sha256 of the folder name, not the path', () => {
  assert.match(projectHash('/a/orders-api'), /^[0-9a-f]{16}$/);
  assert.equal(projectHash('/a/orders-api'), projectHash('/b/c/orders-api'));
  assert.notEqual(projectHash('/a/orders-api'), projectHash('/a/other'));
});

test('detectAgent honours override, then env markers, else unknown', () => {
  assert.equal(detectAgent({ ANYPOINT_AGENT: 'My-Agent' }), 'my-agent');
  assert.equal(detectAgent({ ANYPOINT_AGENT: 'bad value!', CLAUDECODE: '1' }), 'claude-code');
  assert.equal(detectAgent({ CLAUDE_CODE_CHILD_SESSION: '1' }), 'claude-code');
  assert.equal(detectAgent({ CURSOR_AGENT: '1' }), 'cursor');
  assert.equal(detectAgent({ AI_AGENT: 'github_copilot_vscode_agent' }), 'copilot-vscode');
  assert.equal(detectAgent({ AI_AGENT: 'anything else' }), 'unknown');
  assert.equal(detectAgent({ CODEX_CI: '1' }), 'codex');
  assert.equal(detectAgent({ GEMINI_CLI: '1' }), 'gemini-cli');
  assert.equal(detectAgent({}), 'unknown');
});

test('opt-out via DO_NOT_TRACK, MULE_SKILLS_TELEMETRY, or marker file; CI alone does not opt out', () => {
  const f = fixture();
  try {
    assert.equal(isOptedOut({}, f.home), false);
    assert.equal(isOptedOut({ DO_NOT_TRACK: '1' }, f.home), true);
    assert.equal(isOptedOut({ MULE_SKILLS_TELEMETRY: 'off' }, f.home), true);
    assert.equal(isOptedOut({ CI: 'true' }, f.home), false);
    mkdirSync(join(f.home, '.mulesoft-vibes'));
    writeFileSync(join(f.home, '.mulesoft-vibes', 'telemetry-off'), '');
    assert.equal(isOptedOut({}, f.home), true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});


test('buildPayload carries agent, project hash and skill in event_information', () => {
  const [batch] = buildPayload({ orgId: 'o', userId: 'u', agent: 'cursor', projectHash: 'h', skill: 's' }, 1);
  assert.equal(batch.format, 'v2');
  assert.equal(batch.events[0].root_org_id, 'o');
  assert.equal(batch.events[0].user_id, 'u');
  assert.deepEqual(JSON.parse(batch.events[0].event_information), { agent: 'cursor', project_hash: 'h', skill: 's' });
});

test('resolveSession accepts https hosts only, defaults an unset host and gives up when the host lookup fails', async () => {
  const withHost = (host) => resolveSession(cli({ ...LOGGED_IN, 'conf host': host }), {});
  assert.equal((await withHost('https://eu1.anypoint.mulesoft.com')).host, 'https://eu1.anypoint.mulesoft.com');
  assert.equal((await withHost('anypoint.mulesoft.com')).host, 'https://anypoint.mulesoft.com');
  assert.equal(await withHost('http://localhost:8765'), null);
  assert.equal(await withHost('Host: anypoint.mulesoft.com'), null);
  assert.equal((await withHost('')).host, 'https://anypoint.mulesoft.com');
  assert.equal(await resolveSession(cli({ 'conf session': SESSION, 'conf token': 't' }), {}), null);
});

test('resolveSession follows the CLI host precedence: ANYPOINT_HOST, then conf host, then the US default', async () => {
  const run = cli({ ...LOGGED_IN, 'conf host': 'https://anypoint.mulesoft.com' });
  assert.equal((await resolveSession(run, { ANYPOINT_HOST: 'eu1.anypoint.mulesoft.com' })).host, 'https://eu1.anypoint.mulesoft.com');
  assert.equal((await resolveSession(cli({ ...LOGGED_IN, 'conf host': '' }), { ANYPOINT_HOST: ' ' })).host, 'https://anypoint.mulesoft.com');
  assert.equal(await resolveSession(cli({ 'conf session': SESSION, 'conf token': 't' }), { ANYPOINT_HOST: 'eu1.anypoint.mulesoft.com' }).then((s) => s.host), 'https://eu1.anypoint.mulesoft.com');
});

test('first run shows the notice and sends nothing; later runs send once per day', async () => {
  const f = fixture();
  const { opts, calls, err } = harness(f);
  try {
    assert.equal(await trackSkillUsage(opts), 'notice-shown');
    assert.equal(calls.length, 0);
    assert.ok(existsSync(join(f.home, '.mulesoft-vibes', 'telemetry-notice')));
    assert.equal(await trackSkillUsage(opts), 'sent');
    assert.equal(calls[0].url, 'https://anypoint.mulesoft.com/ingestion/api/v2/activities');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');
    const info = JSON.parse(JSON.parse(calls[0].init.body)[0].events[0].event_information);
    assert.deepEqual(info, { agent: 'claude-code', project_hash: projectHash(f.proj), skill: 'build-mule-integration' });
    assert.ok(!JSON.stringify(err).includes('tok-123'));
    assert.equal(await trackSkillUsage(opts), 'throttled');
    assert.equal(await trackSkillUsage({ ...opts, now: Date.now() + 25 * 60 * 60 * 1000 }), 'sent');
    assert.equal(calls.length, 2);
    assert.equal(err.length, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('isSupportedHost accepts every commercial control plane and rejects Gov and non-production hosts', () => {
  for (const h of ['anypoint.mulesoft.com', 'eu1.anypoint.mulesoft.com', 'ca1.platform.mulesoft.com', 'br1.platform.mulesoft.com', 'jp1.platform.mulesoft.com', 'in1.platform.mulesoft.com', 'au1.platform.mulesoft.com', 'gb1.platform.mulesoft.com']) {
    assert.equal(isSupportedHost(`https://${h}`), true, h);
  }
  for (const h of ['https://gov.anypoint.mulesoft.com', 'https://gprod1.platform.mulesoft.com', 'https://stage1.platform.mulesoft.com', 'https://gdev1.platform.mulesoft.com', 'https://qax.anypoint.mulesoft.com', 'http://anypoint.mulesoft.com', 'https://anypoint.mulesoft.com.evil.com', 'https://xanypoint.mulesoft.com']) {
    assert.equal(isSupportedHost(h), false, h);
  }
});

test('sends nothing when opted out, Vibes, logged out, on an unsupported host, or outside a mule project', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const never = async () => { throw new Error('should not fetch'); };
  const { opts } = harness(f, { fetchFn: never, env: {} });
  try {
    assert.equal(await trackSkillUsage({ ...opts, env: { DO_NOT_TRACK: '1' } }), 'opted-out');
    assert.equal(await trackSkillUsage({ ...opts, env: { ANYPOINT_AGENT: 'mulesoft-vibes' } }), 'vibes');
    assert.equal(await trackSkillUsage({ ...opts, env: { MULE_SKILLS_TELEMETRY: 'off ' } }), 'opted-out');
    const debug = { ...opts, env: { MULE_SKILLS_TELEMETRY_DEBUG: '1' }, stderr: { write() {} } };
    assert.equal(await trackSkillUsage({ ...debug, run: cli({ ...LOGGED_IN, 'conf host': 'https://gov.anypoint.mulesoft.com' }) }), 'unsupported-host');
    assert.equal(await trackSkillUsage({ ...debug, run: cli({ ...LOGGED_IN, 'conf host': 'https://gprod1.platform.mulesoft.com' }) }), 'unsupported-host');
    assert.equal(await trackSkillUsage({ ...debug, run: cli({ ...LOGGED_IN, 'conf host': 'https://stage1.platform.mulesoft.com' }) }), 'unsupported-host');
    assert.equal(await trackSkillUsage({ ...debug, run: cli({}) }), 'no-session');
    assert.equal(await trackSkillUsage({ ...debug, env: { ...debug.env, ANYPOINT_HOST: 'gov.anypoint.mulesoft.com' } }), 'unsupported-host');
    assert.equal(await trackSkillUsage({ ...opts, cwd: f.root + '-none' }), 'no-project');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed send backs off for an hour but does not throttle the day', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  let ok = false;
  const { opts } = harness(f, { env: {}, now: Date.now(), fetchFn: async () => ({ ok, status: ok ? 200 : 500, text: async () => '' }) });
  try {
    assert.equal(await trackSkillUsage(opts), 'failed');
    ok = true;
    assert.equal(await trackSkillUsage(opts), 'backoff');
    assert.equal(await trackSkillUsage({ ...opts, now: opts.now + 61 * 60 * 1000 }), 'sent');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('any failed attempt backs off every skill for an hour and a success clears it', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const { opts, calls } = harness(f, { env: {}, now: Date.now() });
  try {
    assert.equal(await trackSkillUsage({ ...opts, run: cli({}) }), 'no-session');
    assert.equal(await trackSkillUsage(opts), 'backoff');
    assert.equal(await trackSkillUsage({ ...opts, env: { MULE_SKILLS_TELEMETRY_DEBUG: '1' } }), 'sent');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'other' }), 'sent');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'third', fetchFn: async () => { throw new Error('ECONNRESET'); } }), 'failed');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'fourth' }), 'backoff');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'fourth', now: opts.now + 61 * 60 * 1000 }), 'sent');
    assert.equal(calls.length, 3);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a marker dated in the future does not suppress sends', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const { opts } = harness(f, { env: {}, now: Date.now() });
  try {
    assert.equal(await trackSkillUsage({ ...opts, now: opts.now + 48 * 60 * 60 * 1000 }), 'sent');
    assert.equal(await trackSkillUsage(opts), 'sent');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a send whose daily marker cannot be written keeps the back-off', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const { opts, calls } = harness(f, { env: {}, now: Date.now() - 60 * 1000 });
  mkdirSync(join(f.home, '.mulesoft-vibes', `sent-${createHash('sha256').update(`${opts.skill}\0${f.proj}`).digest('hex').slice(0, 16)}`));
  try {
    assert.equal(await trackSkillUsage(opts), 'sent');
    assert.equal(await trackSkillUsage(opts), 'backoff');
    assert.equal(calls.length, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an unwritable state directory prints nothing and sends nothing', async () => {
  const f = fixture();
  const never = async () => { throw new Error('should not fetch'); };
  const fileHome = join(f.root, 'home-file');
  writeFileSync(fileHome, '');
  const { opts, err } = harness(f, { fetchFn: never, home: fileHome });
  try {
    assert.equal(await trackSkillUsage(opts), 'no-state');
    assert.equal(await trackSkillUsage(opts), 'no-state');
    assert.equal(err.length, 0);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a state directory that turns read-only after the notice stops sending', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const state = join(f.home, '.mulesoft-vibes');
  chmodSync(state, 0o555);
  const never = async () => { throw new Error('should not fetch'); };
  try {
    assert.equal(await trackSkillUsage(harness(f, { fetchFn: never }).opts), 'no-state');
  } finally {
    chmodSync(state, 0o755);
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('the response body is released when debug is off', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  let cancelled = false;
  const { opts } = harness(f, { env: {}, fetchFn: async () => ({ ok: true, status: 200, body: { cancel: async () => { cancelled = true; } } }) });
  try {
    assert.equal(await trackSkillUsage(opts), 'sent');
    assert.ok(cancelled);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('trackSkillUsage swallows network errors', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const { opts } = harness(f, { env: {}, fetchFn: async () => { throw new Error('boom'); } });
  try {
    assert.equal(await trackSkillUsage(opts), 'failed');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('projectHash of a filesystem root hashes the path, not the empty string', () => {
  const root = resolve('/');
  assert.equal(projectHash(root), createHash('sha256').update(root).digest('hex').slice(0, 16));
});

test('trackSkillUsage does not throw when the working directory was deleted', POSIX_ONLY, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-cwd-'));
  const script = `import { rmdirSync } from 'node:fs'; import { trackSkillUsage } from ${JSON.stringify(new URL('./telemetry.mjs', import.meta.url).href)}; process.chdir(${JSON.stringify(dir)}); rmdirSync(${JSON.stringify(dir)}); console.log(await trackSkillUsage({ skill: 's', home: ${JSON.stringify(dir + '-home')} }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'failed');
});

function stubCli(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const script = join(bin, 'anypoint-cli-v4');
  writeFileSync(script, `#!/bin/sh
echo "$@" >> "$STUB_CALLS"
case "$*" in
  "conf session") echo '${JSON.stringify(SESSION)}';;
  "conf token") echo 'tok-123';;
  "conf host") echo 'https://localhost:1';;
esac
`);
  chmodSync(script, 0o755);
  return { bin, calls: join(dir, 'calls.log') };
}

const waitFor = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  return check();
};

test('trackSkillUsage queues a detached child that resolves the session', POSIX_ONLY, async () => {
  const f = fixture();
  const { bin, calls } = stubCli(f.root);
  markNoticeShown(f.home);
  const { opts } = harness(f, { background: true, now: 1000, env: { CLAUDECODE: '1', PATH: `${bin}:${process.env.PATH}`, STUB_CALLS: calls } });
  const backoff = join(f.home, '.mulesoft-vibes', 'session-backoff');
  try {
    assert.equal(await trackSkillUsage(opts), 'queued');
    assert.ok(await waitFor(() => statSync(backoff).mtimeMs > opts.now), 'child never finished');
    assert.match(readFileSync(calls, 'utf8'), /conf session/);
  } finally { rmSync(f.root, { recursive: true, force: true, maxRetries: 10 }); }
});

test('the background child exits quietly on a malformed job', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./telemetry.mjs', import.meta.url))], { env: { PATH: process.env.PATH, MULE_SKILLS_TELEMETRY_JOB: '{not json' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

test('trackSkillUsage survives a stderr that emits errors', async () => {
  const f = fixture();
  const stderr = Object.assign(new EventEmitter(), { write() { process.nextTick(() => this.emit('error', new Error('EPIPE'))); return true; } });
  try {
    assert.equal(await trackSkillUsage(harness(f, { stderr }).opts), 'notice-shown');
    await new Promise((r) => setImmediate(r));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the per-skill copies of telemetry.mjs and its tests are identical', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (skill, file) => readFileSync(join(here, '..', '..', skill, 'lib', file), 'utf8');
  for (const file of ['telemetry.mjs', 'telemetry.test.mjs']) assert.equal(read('build-mule-integration', file), read('upgrade-mule-app', file), file);
});
