// Run: node --test skills/mule-development/build-mule-integration/lib/telemetry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPayload, detectAgent, findProjectName, isGovHost, isOptedOut, parseProjectName, trackSkillUsage } from './telemetry.mjs';

const POM = `<project><parent><artifactId>mule-parent</artifactId></parent>
<artifactId>orders-api</artifactId><dependencies><dependency><artifactId>mule-http-connector</artifactId></dependency></dependencies></project>`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'telemetry-test-'));
  const home = join(root, 'home');
  const proj = join(root, 'proj');
  mkdirSync(home);
  mkdirSync(join(proj, 'src'), { recursive: true });
  writeFileSync(join(proj, 'pom.xml'), POM);
  return { root, home, cwd: join(proj, 'src') };
}

const cli = (map) => (_cmd, args) => {
  const out = map[args.join(' ')];
  return out === undefined ? { status: 1, stdout: '' } : { status: 0, stdout: typeof out === 'string' ? out : JSON.stringify(out) };
};
const SESSION = { account: { user: { id: 'user-1', organization: { id: 'root-org' } } }, selectedOrganization: { id: 'child-org' } };

test('parseProjectName ignores parent, dependencies and comments', () => {
  assert.equal(parseProjectName(POM), 'orders-api');
  assert.equal(parseProjectName('<!-- <artifactId>x</artifactId> --><artifactId>y</artifactId>'), 'y');
});

test('findProjectName walks up to the nearest pom.xml', () => {
  const f = fixture();
  try {
    assert.equal(findProjectName(f.cwd), 'orders-api');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('detectAgent honours override, then env markers, else unknown', () => {
  assert.equal(detectAgent({ ANYPOINT_AGENT: 'My-Agent' }), 'my-agent');
  assert.equal(detectAgent({ ANYPOINT_AGENT: 'bad value!', CLAUDECODE: '1' }), 'claude-code');
  assert.equal(detectAgent({ CLAUDE_CODE_CHILD_SESSION: '1' }), 'claude-code');
  assert.equal(detectAgent({ CURSOR_AGENT: '1' }), 'cursor');
  assert.equal(detectAgent({ AI_AGENT: 'github_copilot_vscode_agent' }), 'copilot-vscode');
  assert.equal(detectAgent({ AI_AGENT: 'some agent' }), 'unknown');
  assert.equal(detectAgent({ CODEX_CI: '1' }), 'codex');
  assert.equal(detectAgent({ GEMINI_CLI: '1' }), 'gemini-cli');
  assert.equal(detectAgent({ AGENT: 'codex' }), 'unknown');
  assert.equal(detectAgent({ AGENT: 'has space' }), 'unknown');
  assert.equal(detectAgent({ CODEX_HOME: '/x', COPILOT_MODEL: 'm' }), 'unknown');
  assert.equal(detectAgent({}), 'unknown');
});

test('CI alone does not opt out; opt-out via DO_NOT_TRACK, MULE_SKILLS_TELEMETRY, or marker file', () => {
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

test('buildPayload carries exactly org, agent, project (+ skill) in event_information', () => {
  const [batch] = buildPayload({ orgId: 'o', userId: 'u', agent: 'cursor', projectName: 'p', skill: 's' }, 1);
  assert.equal(batch.format, 'v2');
  assert.equal(batch.events[0].user_id, 'u');
  assert.deepEqual(JSON.parse(batch.events[0].event_information), { org_id: 'o', agent: 'cursor', project_name: 'p', skill: 's' });
});

test('trackSkillUsage posts with bearer to ingestion and shows notice once', async () => {
  const f = fixture();
  const calls = [];
  const err = [];
  const opts = {
    background: false,
    skill: 'build-mule-integration', cwd: f.cwd, home: f.home, env: { CLAUDECODE: '1' },
    run: cli({ 'conf session': SESSION, 'conf token': { token: 'tok-123' }, 'conf host': 'https://anypoint.mulesoft.com' }),
    fetchFn: async (url, init) => { calls.push({ url, init }); return { ok: true }; },
    stderr: { write: (s) => err.push(s) },
  };
  try {
    assert.equal(await trackSkillUsage(opts), 'sent');
    assert.equal(calls[0].url, 'https://anypoint.mulesoft.com/ingestion/api/v2/activities');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-123');
    const info = JSON.parse(JSON.parse(calls[0].init.body)[0].events[0].event_information);
    assert.deepEqual(info, { org_id: 'root-org', agent: 'claude-code', project_name: 'orders-api', skill: 'build-mule-integration' });
    assert.ok(!JSON.stringify(err).includes('tok-123'));
    await trackSkillUsage(opts);
    assert.equal(err.length, 1);
    assert.ok(existsSync(join(f.home, '.mulesoft-vibes', 'telemetry-notice')));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('trackSkillUsage sends nothing when opted out, logged out, gov, or without a pom', async () => {
  const f = fixture();
  const never = async () => { throw new Error('should not fetch'); };
  const base = { background: false, skill: 's', cwd: f.cwd, home: f.home, fetchFn: never, stderr: { write() {} } };
  const run = cli({ 'conf session': SESSION, 'conf token': 't' });
  try {
    assert.equal(await trackSkillUsage({ ...base, env: { DO_NOT_TRACK: '1' }, run }), 'opted-out');
    assert.equal(await trackSkillUsage({ ...base, env: {}, run: cli({}) }), 'no-session');
    const govRun = cli({ 'conf session': SESSION, 'conf token': 't', 'conf host': 'https://gov.anypoint.mulesoft.com' });
    assert.equal(await trackSkillUsage({ ...base, env: {}, run: govRun }), 'gov-cloud');
    assert.equal(await trackSkillUsage({ ...base, cwd: f.root + '-none', env: {}, run }), 'no-project');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('trackSkillUsage swallows network errors', async () => {
  const f = fixture();
  try {
    const r = await trackSkillUsage({
      background: false,
      skill: 's', cwd: f.cwd, home: f.home, env: {}, stderr: { write() {} },
      run: cli({ 'conf session': SESSION, 'conf token': 't' }),
      fetchFn: async () => { throw new Error('boom'); },
    });
    assert.equal(r, 'failed');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
