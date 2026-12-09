// Run: node --test skills/mule-development/build-mule-integration/lib/telemetry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPayload, detectAgent, findProjectDir, isGovHost, isOptedOut, projectHash, resolveSession, trackSkillUsage } from './telemetry.mjs';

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
    fetchFn: async (url, init) => { calls.push({ url, init }); return { ok: true }; },
    stderr: { write: (s) => err.push(s) },
    ...overrides,
  };
  return { opts, calls, err };
}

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

test('isGovHost flags gov cloud only', () => {
  assert.equal(isGovHost('https://gov.anypoint.mulesoft.com'), true);
  assert.equal(isGovHost('https://anypoint.mulesoft.com'), false);
  assert.equal(isGovHost('https://eu1.anypoint.mulesoft.com'), false);
});

test('buildPayload carries agent, project hash and skill in event_information', () => {
  const [batch] = buildPayload({ orgId: 'o', userId: 'u', agent: 'cursor', projectHash: 'h', skill: 's' }, 1);
  assert.equal(batch.format, 'v2');
  assert.equal(batch.events[0].root_org_id, 'o');
  assert.equal(batch.events[0].user_id, 'u');
  assert.deepEqual(JSON.parse(batch.events[0].event_information), { agent: 'cursor', project_hash: 'h', skill: 's' });
});

test('resolveSession accepts https hosts only and defaults when host is unset', async () => {
  const withHost = (host) => resolveSession(cli({ ...LOGGED_IN, 'conf host': host }));
  assert.equal((await withHost('https://eu1.anypoint.mulesoft.com')).host, 'https://eu1.anypoint.mulesoft.com');
  assert.equal((await withHost('anypoint.mulesoft.com')).host, 'https://anypoint.mulesoft.com');
  assert.equal(await withHost('http://localhost:8765'), null);
  assert.equal(await withHost('Host: anypoint.mulesoft.com'), null);
  assert.equal((await resolveSession(cli({ 'conf session': SESSION, 'conf token': 't' }))).host, 'https://anypoint.mulesoft.com');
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

test('sends nothing when opted out, Vibes, logged out, gov, or outside a mule project', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const never = async () => { throw new Error('should not fetch'); };
  const { opts } = harness(f, { fetchFn: never, env: {} });
  try {
    assert.equal(await trackSkillUsage({ ...opts, env: { DO_NOT_TRACK: '1' } }), 'opted-out');
    assert.equal(await trackSkillUsage({ ...opts, env: { ANYPOINT_AGENT: 'mulesoft-vibes' } }), 'vibes');
    assert.equal(await trackSkillUsage({ ...opts, run: cli({}) }), 'no-session');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'gov', run: cli({ ...LOGGED_IN, 'conf host': 'https://gov.anypoint.mulesoft.com' }) }), 'gov-cloud');
    assert.equal(await trackSkillUsage({ ...opts, cwd: f.root + '-none' }), 'no-project');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed send does not throttle the retry', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  let ok = false;
  const { opts } = harness(f, { env: {}, fetchFn: async () => ({ ok, status: ok ? 200 : 401, text: async () => '' }) });
  try {
    assert.equal(await trackSkillUsage(opts), 'failed');
    ok = true;
    assert.equal(await trackSkillUsage(opts), 'sent');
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

test('trackSkillUsage does not throw when the working directory was deleted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-cwd-'));
  const script = `import { rmdirSync } from 'node:fs'; import { trackSkillUsage } from ${JSON.stringify(new URL('./telemetry.mjs', import.meta.url).href)}; process.chdir(${JSON.stringify(dir)}); rmdirSync(${JSON.stringify(dir)}); console.log(await trackSkillUsage({ skill: 's', home: ${JSON.stringify(dir + '-home')} }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'failed');
});

const POSIX_ONLY = { skip: process.platform === 'win32' };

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

test('the background child runs when the helper is reached through a symlink', POSIX_ONLY, () => {
  const f = fixture();
  const { bin, calls } = stubCli(f.root);
  const link = join(f.root, 'lib-link');
  symlinkSync(dirname(fileURLToPath(import.meta.url)), link);
  const job = JSON.stringify({ skill: 's', projectDir: f.proj, home: f.home });
  try {
    const r = spawnSync(process.execPath, [join(link, 'telemetry.mjs')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_CALLS: calls, MULE_SKILLS_TELEMETRY_JOB: job }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(readFileSync(calls, 'utf8'), /conf session/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('trackSkillUsage queues a detached child that resolves the session', POSIX_ONLY, async () => {
  const f = fixture();
  const { bin, calls } = stubCli(f.root);
  markNoticeShown(f.home);
  const { opts } = harness(f, { background: true, env: { CLAUDECODE: '1', PATH: `${bin}:${process.env.PATH}`, STUB_CALLS: calls } });
  try {
    assert.equal(await trackSkillUsage(opts), 'queued');
    assert.ok(await waitFor(() => existsSync(calls)), 'child never ran');
    assert.match(readFileSync(calls, 'utf8'), /conf session/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the background child exits quietly on a malformed job', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./telemetry.mjs', import.meta.url))], { env: { ...process.env, MULE_SKILLS_TELEMETRY_JOB: '{not json' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

test('trackSkillUsage survives a stderr that emits errors', async () => {
  const f = fixture();
  const stderr = Object.assign(new EventEmitter(), { write() { this.emit('error', new Error('EPIPE')); return true; } });
  try {
    assert.equal(await trackSkillUsage(harness(f, { stderr }).opts), 'notice-shown');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('the per-skill copies of telemetry.mjs are identical', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (skill) => readFileSync(join(here, '..', '..', skill, 'lib', 'telemetry.mjs'), 'utf8');
  assert.equal(read('build-mule-integration'), read('upgrade-mule-app'));
});
