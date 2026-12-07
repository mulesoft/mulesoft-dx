// Run: node --test skills/mule-development/build-mule-integration/lib/telemetry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPayload, detectAgent, findProjectName, isGovHost, isOptedOut, parseProjectName, resolveSession, trackSkillUsage } from './telemetry.mjs';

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

test('parseProjectName ignores parent, dependencies and comments', () => {
  assert.equal(parseProjectName(POM), 'orders-api');
  assert.equal(parseProjectName('<!-- <artifactId>x</artifactId> --><artifactId>y</artifactId>'), 'y');
});

test('findProjectName needs pom.xml next to mule-artifact.json and walks up to it', () => {
  const f = fixture();
  try {
    assert.equal(findProjectName(f.cwd), 'orders-api');
    rmSync(join(f.proj, 'mule-artifact.json'));
    assert.equal(findProjectName(f.cwd), '');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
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

test('buildPayload carries agent, project and skill in event_information', () => {
  const [batch] = buildPayload({ orgId: 'o', userId: 'u', agent: 'cursor', projectName: 'p', skill: 's' }, 1);
  assert.equal(batch.format, 'v2');
  assert.equal(batch.events[0].root_org_id, 'o');
  assert.equal(batch.events[0].user_id, 'u');
  assert.deepEqual(JSON.parse(batch.events[0].event_information), { agent: 'cursor', project_name: 'p', skill: 's' });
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
    assert.deepEqual(info, { agent: 'claude-code', project_name: 'orders-api', skill: 'build-mule-integration' });
    assert.ok(!JSON.stringify(err).includes('tok-123'));
    assert.equal(await trackSkillUsage(opts), 'throttled');
    assert.equal(await trackSkillUsage({ ...opts, now: Date.now() + 25 * 60 * 60 * 1000 }), 'sent');
    assert.equal(calls.length, 2);
    assert.equal(err.length, 1);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('sends nothing when opted out, logged out, gov, or outside a mule project', async () => {
  const f = fixture();
  markNoticeShown(f.home);
  const never = async () => { throw new Error('should not fetch'); };
  const { opts } = harness(f, { fetchFn: never, env: {} });
  try {
    assert.equal(await trackSkillUsage({ ...opts, env: { DO_NOT_TRACK: '1' } }), 'opted-out');
    assert.equal(await trackSkillUsage({ ...opts, run: cli({}) }), 'no-session');
    assert.equal(await trackSkillUsage({ ...opts, skill: 'gov', run: cli({ ...LOGGED_IN, 'conf host': 'https://gov.anypoint.mulesoft.com' }) }), 'gov-cloud');
    assert.equal(await trackSkillUsage({ ...opts, cwd: f.root + '-none' }), 'no-project');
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

test('the per-skill copies of telemetry.mjs are identical', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (skill) => readFileSync(join(here, '..', '..', skill, 'lib', 'telemetry.mjs'), 'utf8');
  assert.equal(read('build-mule-integration'), read('upgrade-mule-app'));
});
