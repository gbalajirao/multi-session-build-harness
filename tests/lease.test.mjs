import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshInputs } from '../scripts/land-inputs.mjs';
import { LEASE_MS, RESERVE_MS, stateOf, take, takenAt } from '../scripts/lease.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'scripts/lease.mjs');
const env = {
  PATH: process.env.PATH,
  TMPDIR: tmpdir(),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'Demo',
  GIT_COMMITTER_NAME: 'Demo',
  GIT_AUTHOR_EMAIL: 'demo@example.invalid',
  GIT_COMMITTER_EMAIL: 'demo@example.invalid',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const newId = (cwd) =>
  execFileSync(process.execPath, [script, 'new-id'], { cwd, env, encoding: 'utf8' }).trim();

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-demo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(t) {
  const dir = temporary(t);
  const remote = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = join(dir, 'seed');
  git(dir, 'init', '-q', '-b', 'main', seed);
  git(seed, 'commit', '-qm', 'base', '--allow-empty');
  git(seed, 'push', '-q', remote, 'main');
  return (letter, sharedId) => {
    const cwd = join(dir, letter);
    git(dir, 'clone', '-q', remote, cwd);
    writeFileSync(join(cwd, '.harness-session'), letter);
    if (sharedId) writeFileSync(join(cwd, '.harness-id'), sharedId, { mode: 0o600 });
    const id = sharedId ?? newId(cwd);
    const base = git(cwd, 'rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'change'), letter);
    git(cwd, 'add', 'change');
    git(cwd, 'commit', '-qm', 'example');
    // Synthetic check result for queue tests only. No project checks run here.
    writeFileSync(
      join(cwd, '.harness-check'),
      git(cwd, 'rev-parse', 'HEAD^{tree}') + '\nbase: ' + base + '\n',
    );
    async function lease(command) {
      try {
        const r = await run(process.execPath, [script, command], {
          cwd,
          env,
        });
        return r.stdout.trim();
      } catch (err) {
        throw new Error(err.stderr || err.message);
      }
    }
    return { cwd, id, lease };
  };
}

test('demo: two clones queue, respect the reserved turn and release', async (t) => {
  const clone = setup(t);
  const a = clone('A'),
    b = clone('B');
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^session_[a-f0-9]{32}$/);
  assert.match(await a.lease('status'), /free/);
  await a.lease('take');
  await assert.rejects(b.lease('take'), /joined the queue/);
  await assert.rejects(b.lease('take'), /in the queue since/);
  await a.lease('release');
  await assert.rejects(a.lease('take'), /reserved for Session B/);
  t.diagnostic('A released. B has the reserved turn. A cannot jump the queue.');
  await b.lease('take');
  await b.lease('--require');
  await b.lease('release');
  await a.lease('unwait');
  assert.equal(await a.lease('status'), 'the lease: free');
  assert.doesNotMatch(git(a.cwd, 'log', 'origin/harness/lease', '--format=%s'), /private/);
  t.diagnostic('B took and released the lease. The queue is empty.');
});

test('duplicate ID across roles grants no ownership or control of another wait', async (t) => {
  const clone = setup(t);
  const d = clone('D'),
    h = clone('H', d.id);
  await d.lease('take');
  await assert.rejects(h.lease('--require'), /Session D/);
  await assert.rejects(h.lease('release'), /no lease/);
  await assert.rejects(h.lease('take'), /Session D.*joined the queue/);
  await assert.rejects(d.lease('unwait'), /not in the queue/);
  await d.lease('--require');
  await d.lease('release');
  await assert.rejects(d.lease('take'), /reserved for Session H/);
  await h.lease('take');
  await assert.rejects(d.lease('--require'), /Session H/);
  await h.lease('release');
  await d.lease('unwait');
});

test('simultaneous claims produce one owner', async (t) => {
  const clone = setup(t);
  const clients = [clone('A'), clone('B')];
  const results = await Promise.allSettled(clients.map((c) => c.lease('take')));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const winner = results.findIndex((r) => r.status === 'fulfilled');
  await clients[winner].lease('--require');
  await assert.rejects(clients[1 - winner].lease('--require'), /holds the landing lease/);
});

test('one renewal only, then expiry; wrong role cannot renew or use the timestamp', (t) => {
  // This case calls the library directly. Isolate its Git subprocesses too.
  const original = process.env;
  process.env = { ...env };
  t.after(() => {
    process.env = original;
  });
  const { cwd, id } = setup(t)('D');
  const owner = { letter: 'D', session: id };
  const other = { ...owner, letter: 'H' };
  const now = Date.now();
  assert.ok(take(cwd, owner, now).ok);
  assert.equal(takenAt(cwd, other, now), null);
  assert.equal(take(cwd, other, now, 'origin', { renewOnly: true }).ok, false);
  assert.ok(take(cwd, owner, now + 1000).ok);
  assert.match(take(cwd, owner, now + 2000).why, /renewed once/);
  assert.equal(takenAt(cwd, owner, now + LEASE_MS), now);
  assert.equal(takenAt(cwd, owner, now + LEASE_MS + 1000), null);
});

test('missed turns stay separate for two roles sharing an ID', () => {
  const now = Date.now();
  const stamp = (ms) => new Date(now + ms).toISOString();
  const history = [
    `release A session_a ${stamp(0)}`,
    `wait D session_x ${stamp(-1)}`,
    `wait B session_x ${stamp(-2)}`,
    `lease A session_a ${stamp(-3)} ${stamp(1000)}`,
  ];
  const state = stateOf(history, now + RESERVE_MS);
  assert.equal(state.reserved.letter, 'D');
  assert.deepEqual(
    state.waiters.map((w) => [w.letter, w.misses]),
    [
      ['D', 0],
      ['B', 1],
    ],
  );
});

test('sample hooks permit only validated lease commits without project helpers', async (t) => {
  const { cwd, lease } = setup(t)('B');
  cpSync(join(root, 'hooks'), join(cwd, 'hooks'), { recursive: true });
  mkdirSync(join(cwd, 'scripts'));
  cpSync(script, join(cwd, 'scripts/lease.mjs'));
  await lease('take');
  await lease('release');
  const head = git(cwd, 'rev-parse', 'HEAD');
  await assert.rejects(
    run('git', ['-c', 'core.hooksPath=hooks', 'commit', '--allow-empty', '-m', 'ordinary'], {
      env,
      cwd,
    }),
    /precommit.sh/,
  );
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), head);
});

test('reused worktree cannot keep stale inputs if a source marker disappears', (t) => {
  const source = temporary(t),
    wt = temporary(t);
  const files = ['.harness-session', '.harness-id', '.harness-born', '.harness-check'];
  const owner = { letter: 'B', session: 'session_example' };
  const values = ['B', owner.session, 'now', 'current'];
  files.forEach((file, i) => writeFileSync(join(source, file), values[i]));
  refreshInputs(source, wt, owner);
  files.forEach((file, i) => assert.equal(readFileSync(join(wt, file), 'utf8'), values[i]));
  assert.equal(statSync(join(wt, '.harness-id')).mode & 0o777, 0o600);
  assert.throws(
    () => refreshInputs(source, wt, { ...owner, session: 'session_old' }),
    /ID changed/,
  );
  refreshInputs(source, wt, owner);
  rmSync(join(source, '.harness-check'));
  assert.throws(() => refreshInputs(source, wt, owner), /harness-check/);
  for (const file of files) assert.equal(existsSync(join(wt, file)), false);
  assert.throws(() => refreshInputs(source, source, owner), /separate/);
});

test('no implicit provider identity and no admission without a current check', async (t) => {
  const clone = setup(t);
  const a = clone('A'),
    b = clone('B');
  const empty = temporary(t);
  git(empty, 'init', '-q');
  await assert.rejects(
    run(process.execPath, [script, 'take'], { cwd: empty, env }),
    /no session letter in \.harness-session/,
  );
  writeFileSync(join(empty, '.harness-session'), 'A');
  await assert.rejects(
    run(process.execPath, [script, 'take'], {
      cwd: empty,
      env: { ...env, CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_private' },
    }),
    /harness-id/,
  );
  await a.lease('take');
  rmSync(join(b.cwd, '.harness-check'));
  await assert.rejects(b.lease('take'), /not queued.*no passing check/);
  assert.doesNotMatch(await a.lease('status'), /waiting:/);
  await a.lease('release');
});

test('replacement of the same role does not inherit the previous lease', async (t) => {
  const { cwd, lease } = setup(t)('B');
  await lease('take');
  const other = temporary(t);
  git(other, 'clone', '-q', git(cwd, 'remote', 'get-url', 'origin'), other);
  writeFileSync(join(other, '.harness-session'), 'B');
  newId(other);
  await assert.rejects(run(process.execPath, [script, 'release'], { cwd: other, env }), /no lease/);
  await lease('--require');
  await lease('release');
});

test('lease hooks refuse nonempty trees and invalid messages on the lease branch', async (t) => {
  const { cwd } = setup(t)('A');
  const hooks = join(root, 'hooks');
  git(cwd, 'switch', '-q', '--orphan', 'harness/lease');
  const commit = () =>
    run('git', ['-c', 'core.hooksPath=' + hooks, 'commit', '--allow-empty', '-m', 'invalid'], {
      env,
      cwd,
    });
  await assert.rejects(commit(), /a lease commit is one/);
  writeFileSync(join(cwd, 'file'), 'test');
  git(cwd, 'add', 'file');
  await assert.rejects(commit(), /holds only empty trees/);
});

test('fresh processes share the exclusive clone ID without a session environment', async (t) => {
  const { cwd, lease, id } = setup(t)('D');
  const file = join(cwd, '.harness-id');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await assert.rejects(lease('new-id'), /already exists/);
  assert.equal(readFileSync(file, 'utf8').trim(), id);
  await lease('take');
  assert.ok((await lease('status')).includes(id));
  const nested = join(cwd, 'nested');
  mkdirSync(nested);
  const result = await run(process.execPath, [script, 'release'], { cwd: nested, env: { ...env } });
  assert.match(result.stdout, /released/);
  assert.equal(await lease('status'), 'the lease: free');
});

test('rotate-id refuses a holder even after a role change, then replaces an idle ID', async (t) => {
  const { cwd, id, lease } = setup(t)('B');
  const file = join(cwd, '.harness-id');
  await lease('take');
  writeFileSync(join(cwd, '.harness-session'), 'D');
  await assert.rejects(lease('rotate-id'), /release the lease/);
  assert.equal(readFileSync(file, 'utf8').trim(), id);
  writeFileSync(join(cwd, '.harness-session'), 'B');
  await lease('release');
  const next = await lease('rotate-id');
  assert.notEqual(next, id);
  assert.equal(readFileSync(file, 'utf8').trim(), next);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await lease('take');
  assert.ok((await lease('status')).includes(next));
  await lease('release');
});

test('rotate-id refuses a queued or reserved run until it leaves the queue', async (t) => {
  const clone = setup(t);
  const a = clone('A'),
    b = clone('B');
  await a.lease('take');
  await b.lease('wait');
  await assert.rejects(b.lease('rotate-id'), /unwait/);
  await a.lease('release');
  await assert.rejects(b.lease('rotate-id'), /unwait/);
  assert.equal(readFileSync(join(b.cwd, '.harness-id'), 'utf8').trim(), b.id);
  await b.lease('unwait');
  assert.notEqual(await b.lease('rotate-id'), b.id);
});

test('unreachable origin and active lander leave the stored ID unchanged', async (t) => {
  const { cwd, lease, id } = setup(t)('I');
  git(cwd, 'remote', 'remove', 'origin');
  await assert.rejects(lease('rotate-id'), /can't read origin/);
  mkdirSync(join(cwd, '.git/harness-land'));
  writeFileSync(join(cwd, '.git/harness-land/lock'), '123');
  await assert.rejects(lease('rotate-id'), /stop the lander/);
  assert.equal(readFileSync(join(cwd, '.harness-id'), 'utf8').trim(), id);
});

test('take and wait explain an existing identity lock and leave it untouched', async (t) => {
  const { cwd, lease } = setup(t)('B');
  const lock = join(cwd, '.git', 'harness-id.lock');
  writeFileSync(lock, '12345');
  for (const command of ['take', 'wait']) {
    await assert.rejects(lease(command), (error) => {
      assert.match(error.message, /harness-id\.lock/);
      assert.match(error.message, /previous command may have died/);
      assert.match(error.message, /Reusing a clone.*docs\/05-landing-lease\.md/);
      assert.doesNotMatch(error.message, /EEXIST/);
      return true;
    });
    assert.equal(readFileSync(lock, 'utf8'), '12345');
  }
  assert.equal(await lease('status'), 'the lease: free');
});
