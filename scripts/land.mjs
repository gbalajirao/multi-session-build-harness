#!/usr/bin/env node
/**
 * The background lander (`pnpm land`): one process that waits in the landing queue for this
 * clone's reviewed, checked commits, takes the turn well within its two minutes, and lands them,
 * while the session does its next item.
 *
 * Detached: `pnpm land` starts the lander as a process of its own session (`setsid`,
 * `startDetached`), so the agent's background-job limit, or the job's end, no longer ends a wait;
 * only a container restart does. `pnpm land` then follows it
 * and ends with its result, as before; ending `pnpm land` itself only stops the following (exit 75).
 * `pnpm land --status` shows the lander (or its last result), this session's place in the lease
 * and the queue, and the log's last lines, so a session can see after a restart whether to run
 * `pnpm land` again; `pnpm land --stop` sends the lander SIGTERM. A lease this session already holds
 * when a lander starts (a killed lander's, or one taken by hand) is given back before it queues: the
 * lander takes its own, in turn.
 *
 * It refuses to start when another lander runs for this clone (the lock file) or when HEAD has
 * nothing unpushed. Otherwise it:
 *
 *   1. puts HEAD's commit (read once, first, and fixed from then) in its own worktree,
 *      `<git dir>/harness-land/tree` on the branch `harness/land`, so the session's own checkout is
 *      never touched; copies `.harness-session`, `.harness-born` and `.harness-check` into it and
 *      installs the dependencies there (`pnpm install --offline --frozen-lockfile`); then refuses
 *      unless that commit is ready to join the queue (lease.mjs `readiness`: a passing
 *      `.harness-check` for its tree on a recent origin/main);
 *   2. joins the queue (`take`, gated on readiness) and polls every POLL_MS plus up to JITTER_MS,
 *      well within the RESERVE_MS turn;
 *   3. on its turn, holding the lease: `scripts/push.sh --rebase` (the fetch, the rebase and the
 *      review-trailer and fixture checks push.sh runs, one copy of them), the install again
 *      (whatever main's commits changed in the dependencies, before the keep is decided and
 *      before any check; it stops at once if that fails), then `pnpm check:local`
 *      (`--postgres` when started with it), renews the lease once if under RENEW_UNDER_MS is left,
 *      and `pnpm push`. A check under the lease renews it first when under CHECK_NEEDS_MS is left,
 *      and looks every RENEW_TICK_MS while it runs (a re-check after push.sh refused the keep
 *      once began late in the lease and outlived it); the lease renews once only, so the second
 *      look acts only when the first had no need to.
 *
 * A conflicting rebase, moved trailers, a failed check or a refused push releases the lease at once,
 * leaves the queue (`unwait`) and exits 1 with the reason; it exits 0 once it has landed, saying the
 * range it pushed and origin/main's new commit (`landedLine`), or when the rebase leaves
 * nothing to land. The rebase resolves the decisions log's append conflict by itself, and no other
 * (`scripts/log-rebase.mjs`). Everything goes to the log `<git dir>/harness-land/land.log`
 * (appended, each run's lines between its start and end lines), whose path it prints first, and
 * its result to `result.json` beside it. After it lands, the session's own checkout catches up
 * with `git pull --rebase` (its landed commits drop out as already upstream).
 *
 * Letting go is confirmed (`letGo`): on every exit, a landing included, it releases the lease if
 * it still holds it and leaves the queue if it is in it, each line re-read
 * after it goes in and tried again past a racer's line (lease.mjs `release`, `unwait`), and the
 * log says what happened, a failure included, never "released" when it wasn't.
 *
 *   pnpm land [--postgres]      (a session runs it in the background; the lander runs detached)
 *   pnpm land --status | --stop
 *
 * SIGTERM, SIGINT or SIGHUP to the lander asks it to stop (`requestStop`): the step running is
 * passed the signal (except the push, which is let finish, so a landing is never cut in half), the
 * poll's sleep ends, and at the next step boundary it releases the lease, leaves the queue and exits
 * 1; a push that landed still exits 0.
 *
 * The steps (`install`, `rebase`, `keep`, `check`, `push`, each `(worktree, stop) => Promise<boolean>`),
 * the clock and the sleep are injectable for its tests (scripts/land.test.mjs); the command line
 * has no way to skip a step.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearInterval, setInterval } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { describe as describeHolder, holder as defaultCheckHolder } from './check-lock.mjs';
import {
  readTip,
  readiness,
  release,
  stateOf,
  take,
  unwait,
  wait as joinQueue,
  whoAmI,
} from './lease.mjs';
import { racePushProblem } from './race-push.mjs';

/** How often the lander polls the lease, plus up to JITTER_MS, well inside a RESERVE_MS turn. */
export const POLL_MS = 20_000;
export const JITTER_MS = 5_000;
/** Renew the lease before the push, or while a check runs under it, when less than this is left. */
export const RENEW_UNDER_MS = 10 * 60_000;
/**
 * Renew before a check under the lease starts when less than this is left of it: a full check
 * takes about 25 minutes, so one started on a shorter lease would outlive it
 * (a re-check after a refused keep once did).
 */
export const CHECK_NEEDS_MS = 35 * 60_000;
/** How often a check under the lease looks at what is left of it, to renew in time. */
export const RENEW_TICK_MS = 60_000;
/** The branch the lander's worktree lands from (push.sh accepts it beside main). */
export const LAND_BRANCH = 'harness/land';
/** Why a lander stops when the install after a rebase fails. */
export const REINSTALL_FAILED =
  "pnpm install --frozen-lockfile failed in the lander's worktree after the rebase (a dependency change from main?); run pnpm install in the clone, then pnpm land again";
/** The untracked files a push reads from the checkout's root. */
const CARRIED = ['.harness-session', '.harness-born', '.harness-check'];

const git = (cwd, args) =>
  spawnSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8' });
const out = (cwd, args) => {
  const r = git(cwd, args);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** The lander's folder for a clone at `cwd`: inside its git dir, so never an untracked file. */
export function landDir(cwd) {
  const common = out(cwd, ['rev-parse', '--git-common-dir']);
  if (common === null) throw new Error('not a git checkout');
  return join(isAbsolute(common) ? common : resolve(cwd, common), 'harness-land');
}

/** Whether process `pid` is alive (one we may not signal counts as alive). */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Takes the lander's lock at `path` for `pid`: `{ ok: true, release }`, or `{ ok: false, why }` while
 * another live lander holds it. A lock left by a dead process, or one whose pid a process other than
 * a lander has since taken (a restart reuses pids: `isLander`), is taken over.
 */
export function acquireLock(path, pid = process.pid, { running = (p) => isLander(p) } = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, `${pid}\n`, { flag: 'wx' });
      return {
        ok: true,
        release: () => {
          try {
            if (readFileSync(path, 'utf8').trim() === String(pid)) rmSync(path, { force: true });
          } catch {
            // already gone
          }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') return { ok: false, why: `can't write the lock ${path}` };
      let holder = NaN;
      try {
        holder = Number(readFileSync(path, 'utf8').trim());
      } catch {
        // removed between the two calls: try again
      }
      if (running(holder)) {
        return { ok: false, why: `another lander (pid ${holder}) runs for this clone (${path})` };
      }
      rmSync(path, { force: true });
    }
  }
  return { ok: false, why: `can't take the lock ${path}` };
}

/**
 * A stop request shared by the signal handler, the steps and the poll: `signal` (null until asked),
 * `child` (the step running, which a stop is passed to unless `shielded`), and `aborted` (an
 * AbortController the poll's sleep listens to).
 */
export function makeStop() {
  return { signal: null, child: null, shielded: false, aborted: new globalThis.AbortController() };
}

/** Asks the lander to stop with `signal`: the running child gets it, unless it is the push. */
export function requestStop(stop, signal = 'SIGTERM') {
  stop.signal ??= signal;
  stop.aborted.abort();
  if (stop.child && !stop.shielded) stop.child.kill(signal);
}

/**
 * Runs `cmd args` in `cwd` without blocking, its output appended to the log `fd`: resolves true when
 * it exits 0. A stop requested before it starts runs nothing; one during it is passed on.
 */
export const run =
  (fd, stop) =>
  (cwd, cmd, args, { shielded = false, exitCode = false } = {}) =>
    new Promise((done) => {
      if (stop.signal !== null && !shielded) return done(exitCode ? -1 : false);
      const child = spawn(cmd, args, { cwd, stdio: ['ignore', fd, fd], env: process.env });
      stop.child = child;
      stop.shielded = shielded;
      child.on('error', () => done(exitCode ? -1 : false));
      child.on('close', (code) => {
        if (stop.child === child) stop.child = null;
        done(exitCode ? code : code === 0);
      });
    });

/** The first line of file `path`, trimmed, or null. */
function readFirstLine(path) {
  try {
    return readFileSync(path, 'utf8').split('\n')[0].trim() || null;
  } catch {
    return null;
  }
}

/** The steps a real lander runs, each `(worktree) => Promise<boolean>`, writing to the log `fd`. */
export function defaultSteps(fd, stop, { postgres = false } = {}) {
  const r = run(fd, stop);
  return {
    install: async (wt) =>
      (await r(wt, 'pnpm', ['install', '--offline', '--frozen-lockfile'])) ||
      r(wt, 'pnpm', ['install', '--prefer-offline', '--frozen-lockfile']),
    rebase: (wt) => r(wt, join(wt, 'scripts', 'push.sh'), ['--rebase']),
    // The keep: the check before the rebase stands when origin/main's copy proves the rebase brought in
    // only check-inert commits and HEAD is exactly `sha` rebased; push.sh proves it again on the
    // tree it pushes and runs the script tests there. Never with --postgres: the race tests must
    // run on the tree that is pushed.
    // true when the check stands; otherwise why not, the Tidy-recheck cause: `moved`
    // when origin/main's copy refused the keep, `other` when it had nothing to judge with.
    keep: async (wt, sha) => {
      if (postgres) return 'postgres';
      const marker = readFirstLine(join(wt, '.harness-check'));
      const base = out(wt, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main^{commit}']);
      if (marker === null || base === null) return 'other';
      const code = await r(
        wt,
        'node',
        [
          join(wt, 'scripts', 'base-gate.mjs'),
          '--kept',
          marker,
          '--before',
          sha,
          '--base',
          base,
          '--rebased',
        ],
        { exitCode: true },
      );
      return code === 0 ? true : code === 1 ? 'moved' : 'other';
    },
    check: (wt) => r(wt, 'pnpm', ['check:local', ...(postgres ? ['--postgres'] : [])]),
    push: (wt, stop, args = []) => r(wt, join(wt, 'scripts', 'push.sh'), args, { shielded: true }),
  };
}

/** Puts `sha` in the lander's worktree at `wt` on LAND_BRANCH, fresh: true, or why not. */
export function prepareWorktree(cwd, wt, sha) {
  if (existsSync(join(wt, '.git'))) {
    git(wt, ['rebase', '--abort']);
    git(wt, ['reset', '-q', '--hard']);
    git(wt, ['clean', '-fdq']);
    const c = git(wt, ['checkout', '-q', '-B', LAND_BRANCH, sha]);
    if (c.status === 0) return true;
    git(cwd, ['worktree', 'remove', '--force', wt]);
  }
  rmSync(wt, { recursive: true, force: true });
  git(cwd, ['worktree', 'prune']);
  const add = git(cwd, ['worktree', 'add', '-q', '-f', '-B', LAND_BRANCH, wt, sha]);
  return add.status === 0 ? true : `can't make the lander's worktree: ${add.stderr.trim()}`;
}

/**
 * Lands this clone's HEAD (`cwd`): resolves to `{ code, why }`, code 0 landed (or nothing left to
 * land) and 1 not. `who` is the session (`whoAmI`'s), `log(line)` the log, `steps` the steps,
 * `stop` the stop request (`makeStop`), `clock` and `sleep(ms, signal)` the time, `random` the
 * jitter.
 */
export async function land({
  cwd,
  who,
  steps,
  log,
  stop = makeStop(),
  remote = 'origin',
  clock = Date.now,
  sleep = (ms, signal) => delay(ms, undefined, { signal }).catch(() => {}),
  random = Math.random,
  pollMs = POLL_MS,
  jitterMs = JITTER_MS,
  checkNeedsMs = CHECK_NEEDS_MS,
  renewUnderMs = RENEW_UNDER_MS,
  renewTickMs = RENEW_TICK_MS,
  postgres = false,
  // Why the commit needs the real-Postgres tests (push.sh's own rule, race-push.mjs), or null.
  raceProblem = (wt, base) => racePushProblem(wt, base, ''),
  // The check running in this container, or null (check-lock.mjs).
  checkHolder = (wt) => defaultCheckHolder(wt),
}) {
  const top = out(cwd, ['rev-parse', '--show-toplevel']) ?? cwd;
  const dir = landDir(top);
  const wt = join(dir, 'tree');
  // Any exit that didn't land gives the lease back and leaves the queue, never fatally (a
  // non-holder's release and a non-waiter's unwait are refused, and change nothing).
  const giveUp = (why) => {
    log(`land: stopped: ${why}; ${letGo(top, who, clock(), remote)}.`);
    return { code: 1, why };
  };
  const stopped = () => (stop.signal === null ? null : giveUp(`stopped by ${stop.signal}`));
  // The one renewal, when under `underMs` is left of this session's lease (never fatal: a lease
  // that runs out is refused at the push, and given up then).
  const renewUnder = (underMs, when) => {
    try {
      const tip = readTip(wt, remote);
      const held = stateOf(tip.history, clock(), tip.records).holder;
      if (!held || held.session !== who.session) return 'not held';
      if (held.expires - clock() >= underMs) return null;
      const renewed = take(wt, who, clock(), remote, { renewOnly: true });
      log(`land: renewing the lease ${when}: ${renewed.ok ? 'renewed' : renewed.why}`);
      return renewed.ok ? 'renewed' : /renewed once/.test(renewed.why) ? 'spent' : null;
    } catch (error) {
      log(`land: renewing the lease ${when}: ${error.message}`);
      return null;
    }
  };
  // A check under the lease: renewed first if it would outlive the lease, and looked at every
  // renewTickMs while it runs. The lease renews once only, so the looks
  // stop once it is renewed, spent or no longer this session's.
  const checkUnderLease = async (why) => {
    const settled = (outcome) => outcome !== null;
    let tick = null;
    if (!settled(renewUnder(checkNeedsMs, `before the ${why}`))) {
      tick = setInterval(() => {
        if (settled(renewUnder(renewUnderMs, `during the ${why}`))) clearInterval(tick);
      }, renewTickMs);
    }
    try {
      return await steps.check(wt, stop);
    } finally {
      if (tick !== null) clearInterval(tick);
    }
  };

  // HEAD, read once and first: everything after is about this commit, whatever the session does.
  const sha = out(top, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const fetched = git(top, ['fetch', '-q', '--no-tags', remote, 'main']);
  const fetchedSha =
    fetched.status === 0 ? out(top, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}']) : null;
  const ahead = sha === null ? null : out(top, ['rev-list', '--count', `FETCH_HEAD..${sha}`]);
  if (fetched.status !== 0 || ahead === null) {
    log(`land: not started: can't fetch ${remote}'s main or read HEAD`);
    return { code: 1, why: `can't fetch ${remote}'s main or read HEAD` };
  }
  if (ahead === '0') {
    log('land: not started: HEAD has nothing unpushed');
    return { code: 1, why: 'HEAD has nothing unpushed' };
  }
  mkdirSync(dir, { recursive: true });
  const made = prepareWorktree(top, wt, sha);
  if (made !== true) return giveUp(made);
  for (const f of CARRIED) {
    if (existsSync(join(top, f))) copyFileSync(join(top, f), join(wt, f));
  }
  if (!(await steps.install(wt, stop))) {
    return stopped() ?? giveUp('the dependencies would not install in its worktree');
  }
  // A commit that needs the real-Postgres tests stops here, before the queue, when the lander
  // wasn't asked for them: push.sh would refuse it only after the whole check under the lease.
  if (!postgres) {
    // From the merge base: before the rebase, main's newer commits are not this push's changes.
    const mb = fetchedSha === null ? null : out(top, ['merge-base', fetchedSha, sha]);
    const race = mb === null ? null : raceProblem(wt, mb);
    if (race !== null) {
      log(
        `land: not started: ${race.replace(/Run pnpm check:local --postgres, then pnpm push again\.$/, 'Run `pnpm land --postgres` instead.')}`,
      );
      return {
        code: 1,
        why: 'the commit needs the real-Postgres tests: run `pnpm land --postgres`',
      };
    }
  }
  // Ready, judged on the worktree: its HEAD is `sha`, its record the one copied with it.
  const start = readiness(wt, remote, { now: clock() });
  if (start.problem !== null) {
    log(`land: not started: ${start.problem}`);
    return { code: 1, why: start.problem };
  }
  log(
    `land: landing ${sha.slice(0, 7)} (tree ${start.tree.slice(0, 7)}, checked on main ${start.base.slice(0, 7)}).`,
  );

  // A lease this session already holds is an earlier lander's, killed (a container restart): this
  // lander's lock proves no other runs for this clone. Used as it stands, its one renewal may be
  // spent, leaving this lander to poll a lease it can't extend until it expires. Give
  // it back, and take a fresh lease in turn.
  try {
    const tip = readTip(wt, remote);
    if (stateOf(tip.history, clock(), tip.records).holder?.session === who.session) {
      log(
        `land: this session holds a lease an earlier lander left: ${letGo(wt, who, clock(), remote, { queue: false })}.`,
      );
    }
  } catch (error) {
    log(`land: can't read the lease before joining the queue: ${error.message}`);
  }

  // The queue: one take a poll; the first refused one joins, gated on readiness.
  for (;;) {
    if (stop.signal !== null) return stopped();
    // Never take the lease while another check runs in this container: its check would wait
    // for the lock with the lease held. It joins the queue, or keeps its live wait line, without
    // taking; a turn that comes while the check runs is an ordinary miss.
    const running = checkHolder(wt);
    if (running !== null) {
      const w = joinQueue(wt, who, clock(), remote, {
        ready: () => readiness(wt, remote, { now: clock() }),
      });
      if (w.notReady) return giveUp(`it could not join the queue: ${w.notReady}`);
      log(`land: waiting: a check runs in this container (${describeHolder(running)}).`);
      await sleep(pollMs + Math.floor(random() * jitterMs), stop.aborted.signal);
      continue;
    }
    const r = take(wt, who, clock(), remote, {
      ready: () => readiness(wt, remote, { now: clock() }),
    });
    if (r.ok) {
      // A check that started between the look and the take: give the lease back
      // at once rather than hold it while that check runs.
      const late = checkHolder(wt);
      if (late === null) break;
      log(
        `land: gave the lease back: a check started here meanwhile (${describeHolder(late)}); ${letGo(wt, who, clock(), remote, { queue: false })}.`,
      );
      await sleep(pollMs + Math.floor(random() * jitterMs), stop.aborted.signal);
      continue;
    }
    if (r.notReady) return giveUp(`it could not join the queue: ${r.notReady}`);
    // A failure of this clone's own: polling on would let every turn pass untaken.
    if (r.local) return giveUp(`a local fault, which a retry can't mend: ${r.local}`);
    log(`land: waiting: ${r.why}`);
    await sleep(pollMs + Math.floor(random() * jitterMs), stop.aborted.signal);
  }
  log(`land: took the lease at ${new Date(clock()).toISOString()}.`);
  if (stop.signal !== null) return stopped();

  if (!(await steps.rebase(wt, stop))) {
    return (
      stopped() ??
      giveUp(
        'the rebase onto origin/main conflicted, or a review or fixture check failed after it (see the log)',
      )
    );
  }
  const head = out(wt, ['rev-parse', 'HEAD']);
  const main = out(wt, ['rev-parse', `refs/remotes/${remote}/main`]);
  if (head !== null && head === main) {
    giveUp('the rebase left nothing to land');
    return { code: 0, why: 'nothing left to land after the rebase' };
  }
  if (stop.signal !== null) return stopped();
  // Install again after every rebase, before the keep is decided and before any check,
  // so a dependency main brought in (or dropped) is what the check runs with. A no-op of seconds
  // when nothing changed; a hand-kept list of install inputs could drift.
  if (!(await steps.install(wt, stop))) return stopped() ?? giveUp(REINSTALL_FAILED);
  if (stop.signal !== null) return stopped();
  // Keep the check across an inert rebase when the base's copy proves it; else check again.
  // Never with --postgres, here as well as in defaultSteps' keep: the race tests run
  // on the tree that is pushed, so `check` runs again with --postgres.
  // The keep's answer: true, or why the check runs again (a step that answers false: `moved`).
  const verdict = postgres
    ? 'postgres'
    : typeof steps.keep === 'function'
      ? await steps.keep(wt, sha, stop)
      : 'other';
  const kept = verdict === true;
  const cause = kept ? null : typeof verdict === 'string' ? verdict : 'moved';
  if (stop.signal !== null) return stopped();
  if (kept) {
    log('land: the rebase brought in only check-inert commits; the check before it stands.');
  } else if (!(await checkUnderLease('check'))) {
    return stopped() ?? giveUp('check:local failed on the rebased tree (see the log)');
  }
  if (stop.signal !== null) return stopped();

  // Renew once if the check left little of the lease (push.sh wants 2 minutes of it).
  renewUnder(renewUnderMs, 'before the push');
  // The push is let finish even when a stop arrives during it: a landing is never cut in half.
  let pushed = await steps.push(wt, stop, kept ? ['--kept-before', sha] : ['--recheck', cause]);
  if (!pushed && kept && stop.signal === null) {
    // push.sh refused the keep on its own fetch (main moved by a non-inert commit, or the script
    // tests failed there); it kept the lease, so check again under it and push plainly.
    log('land: push.sh refused the keep; checking again under the lease.');
    // push.sh's own fetch and rebase may have moved main again, so install again here. No install
    // follows this one: if main moves again before the plain push, push.sh's tree-bound marker
    // refuses it.
    if (!(await steps.install(wt, stop))) return stopped() ?? giveUp(REINSTALL_FAILED);
    // This check starts late in the lease, so it renews first, and while it runs.
    if (!(await checkUnderLease('re-check'))) {
      return stopped() ?? giveUp('check:local failed on the rebased tree (see the log)');
    }
    renewUnder(renewUnderMs, 'before the push');
    pushed = await steps.push(wt, stop, ['--recheck', 'keep-refused']);
  }
  if (!pushed) return giveUp('pnpm push refused (see the log)');
  const landed = landedLine(wt, remote, main);
  log(`land: ${landed}. Catch the checkout up with \`git pull --rebase\`.`);
  // push.sh released the lease, quietly: confirm it on a re-read, and release it if not.
  log(`land: after the landing, ${letGo(top, who, clock(), remote)}.`);
  return { code: 0, why: landed };
}

/**
 * Gives `who`'s lease back and leaves the queue, each confirmed on a re-read and retried past a
 * racer's line (lease.mjs `release`, `unwait`): what happened, as
 * a phrase for the log. Never throws: a lease left held expires, and the phrase says so. With
 * `queue: false` it releases only, writing no unwait line (a lease given back to be taken again).
 */
export function letGo(cwd, who, now, remote = 'origin', { queue = true } = {}) {
  const said = [];
  for (const [step, what] of [[release, 'the lease'], ...(queue ? [[unwait, 'the queue']] : [])]) {
    let r;
    try {
      r = step(cwd, who, now, remote);
    } catch (error) {
      r = { ok: false, why: error.message };
    }
    // One line in the log, whatever git said.
    r = { ...r, why: String(r.why).replace(/\s+/g, ' ').trim() };
    if (r.ok && r.confirmed !== false)
      said.push(what === 'the lease' ? 'the lease is released' : 'this session left the queue');
    else if (r.ok) said.push(`${what}: ${r.why}`);
    else if (/holds no lease|not in the queue/.test(r.why)) continue;
    else
      said.push(
        what === 'the lease'
          ? `the lease could NOT be released (${r.why}); it expires by itself, or run \`pnpm lease release\``
          : `this session could NOT leave the queue (${r.why}); run \`pnpm lease unwait\``,
      );
  }
  return said.length === 0
    ? 'nothing to give back (no lease held, no wait in the queue)'
    : said.join('; ');
}

/**
 * What a landing pushed, for its last line: `landed <base>..<tip> (<n> commits); origin/main
 * is now <commit>`. The tip is the worktree's HEAD; the base is the commit the push rebased onto, read
 * from the remote-tracking ref's reflog (push.sh's fetch set it, its push moved it to the tip), else
 * `fallback`, the origin/main of the lander's own rebase; the remote's main is asked afresh.
 */
export function landedLine(wt, remote, fallback) {
  const tip = out(wt, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  if (tip === null) return 'landed';
  const ref = `refs/remotes/${remote}/main`;
  let base =
    out(wt, ['rev-parse', '--verify', '-q', ref]) === tip
      ? out(wt, ['rev-parse', '--verify', '-q', `${ref}@{1}^{commit}`])
      : null;
  const onTip = (c) =>
    c !== null && c !== tip && git(wt, ['merge-base', '--is-ancestor', c, tip]).status === 0;
  if (!onTip(base)) base = onTip(fallback) ? fallback : null;
  const now = (out(wt, ['ls-remote', remote, 'refs/heads/main']) ?? '').split(/\s/)[0] || null;
  const short = (c) => c.slice(0, 7);
  const range =
    base === null
      ? short(tip)
      : `${short(base)}..${short(tip)} (${out(wt, ['rev-list', '--count', `${base}..${tip}`])} commits)`;
  return `landed ${range}; ${remote}/main is now ${now === null ? 'unknown (ls-remote failed)' : short(now)}`;
}

/** The internal flag the detached lander runs with; `pnpm land` starts it, never a session. */
export const CHILD_FLAG = '--detached-child';
const USAGE = 'usage: land.mjs [--postgres] | --status | --stop';
/** How often `pnpm land` looks for its detached lander's result while it follows it. */
export const FOLLOW_MS = 2_000;
/** `pnpm land`'s exit when a signal ends its following while the lander runs on (EX_TEMPFAIL). */
export const FOLLOW_ENDED = 75;

/** The pid in the lander's lock at `path` while a lander (`isLander`) has it, or null. */
export function lockHolder(path) {
  let pid;
  try {
    pid = Number(readFileSync(path, 'utf8').trim());
  } catch {
    return null;
  }
  return isLander(pid) ? pid : null;
}

/**
 * Whether `pid` is a detached lander: its command line names `scripts/land.mjs` and CHILD_FLAG, read
 * from /proc, else from `ps` (macOS). A restart reuses pids, so a live pid alone proves nothing.
 * When neither can be read, `unverified` is the answer: true for the lock (fail closed,
 * as before), false for `--stop`, which never signals a process it can't name.
 */
export function isLander(pid, { procRoot = '/proc', ps = 'ps', unverified = true } = {}) {
  if (!alive(pid)) return false;
  const named = (args) =>
    args.includes(CHILD_FLAG) && args.some((a) => a.endsWith('/scripts/land.mjs'));
  try {
    return named(readFileSync(join(procRoot, String(pid), 'cmdline'), 'utf8').split('\0'));
  } catch {
    // no /proc: ask ps
  }
  const r = spawnSync(ps, ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim() !== '') return named(r.stdout.trim().split(/\s+/));
  return unverified;
}

/** The last result a detached lander wrote in `dir`: `{ pid, code, why, at }`, or null. */
export function readResult(dir) {
  try {
    const r = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
    return Number.isInteger(r.pid) && Number.isInteger(r.code) && typeof r.why === 'string'
      ? r
      : null;
  } catch {
    return null;
  }
}

/**
 * Starts the lander for the clone at `cwd`, detached:
 * its own session (`setsid`, so neither the job that ran `pnpm land` nor that job's end or limit
 * signals it) and its output appended to `log`. Returns the child (`spawn`'s), not waited for.
 * `script` and `args` are injectable for the tests.
 */
export function startDetached(cwd, log, { script = self, args = [] } = {}) {
  const fd = openSync(log, 'a');
  try {
    const child = spawn(process.execPath, [script, ...args, CHILD_FLAG], {
      cwd,
      detached: true,
      stdio: ['ignore', fd, fd],
      env: process.env,
    });
    // An interpreter that won't start is said by `follow` (no result), not thrown here.
    child.on('error', () => {});
    child.unref();
    return child;
  } finally {
    closeSync(fd);
  }
}

/**
 * Follows the detached lander `child` until it exits: resolves to its result (`readResult`'s, for
 * its pid) or `{ code: 1, why }` when it ended without one. `sleep` is injectable for the tests.
 */
export async function follow(child, dir, { sleep = (ms) => delay(ms), pollMs = FOLLOW_MS } = {}) {
  let exited = child.exitCode !== null || child.signalCode !== null;
  child.once('exit', () => {
    exited = true;
  });
  child.once('error', () => {
    exited = true;
  });
  while (!exited && child.pid !== undefined && alive(child.pid)) await sleep(pollMs);
  const r = readResult(dir);
  if (r !== null && child.pid !== undefined && r.pid === child.pid) return r;
  return {
    code: 1,
    why: `the lander (pid ${child.pid ?? 'none'}) ended without a result (killed, or refused at its start?); see the log, and \`pnpm land --status\``,
  };
}

/** `pnpm land --status`'s lines for the clone at `cwd`: the lander, its lease, its log's end. */
export function statusOf(cwd, who, { remote = 'origin', now = Date.now(), tail = 6 } = {}) {
  const dir = landDir(cwd);
  const lines = [];
  const pid = lockHolder(join(dir, 'lock'));
  const last = readResult(dir);
  if (pid !== null) lines.push(`lander: running, pid ${pid} (detached)`);
  else {
    lines.push('lander: none runs for this clone; run `pnpm land` to (re-)join the queue');
    if (last !== null) {
      lines.push(`last result: exit ${last.code} at ${last.at ?? '?'}: ${last.why}`);
    }
  }
  try {
    const tip = readTip(cwd, remote);
    const state = stateOf(tip.history, now, tip.records);
    const mine = state.holder?.session === who.session;
    const place = state.waiters.findIndex((w) => w.session === who.session);
    lines.push(
      mine
        ? `the lease: this session's, until ${new Date(state.holder.expires).toISOString()}`
        : place >= 0
          ? `the queue: this session waits, ${place + 1} of ${state.waiters.length}`
          : 'the lease and the queue: this session is in neither',
    );
  } catch (error) {
    lines.push(`the lease: can't read it (${error.message})`);
  }
  let log = [];
  try {
    log = readFileSync(join(dir, 'land.log'), 'utf8').trimEnd().split('\n').slice(-tail);
  } catch {
    // no log yet
  }
  if (log.length > 0) lines.push(`the log's last lines (${join(dir, 'land.log')}):`, ...log);
  return lines;
}

/** The detached lander itself: the lock, the log (appended), the landing, the result. */
async function runChild(cwd, who, dir, postgres) {
  const lock = acquireLock(join(dir, 'lock'));
  const logPath = join(dir, 'land.log');
  const fd = openSync(logPath, 'a');
  const log = (line) => writeSync(fd, `${new Date().toISOString()} ${line}\n`);
  const done = (result) => {
    try {
      writeFileSync(
        join(dir, 'result.json'),
        `${JSON.stringify({ pid: process.pid, ...result, at: new Date().toISOString() })}\n`,
      );
    } catch {
      // `pnpm land` then says it ended without a result
    }
    return result.code;
  };
  if (!lock.ok) {
    // No result written: the running lander's own last result stays.
    log(`land: not started: ${lock.why}`);
    closeSync(fd);
    return 1;
  }
  // An earlier run's result would read as this run's in --status.
  rmSync(join(dir, 'result.json'), { force: true });
  log(`land: the lander starts, pid ${process.pid}, detached${postgres ? ', --postgres' : ''}.`);
  // A signal asks for a stop; `land` acts on it at the next step boundary (and the lock goes below).
  // SIGHUP too: a detached process has no terminal, but a session's end may still send one.
  const stop = makeStop();
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => requestStop(stop, sig));
  let result;
  try {
    result = await land({
      cwd,
      who,
      steps: defaultSteps(fd, stop, { postgres }),
      log,
      stop,
      postgres,
    });
  } catch (error) {
    log(`land: failed: ${error.message}; ${letGo(cwd, who, Date.now())}.`);
    result = { code: 1, why: error.message };
  } finally {
    lock.release();
  }
  log(`land: the lander ends: exit ${result.code}: ${result.why}`);
  closeSync(fd);
  return done(result);
}

async function main(argv) {
  const cwd = process.cwd();
  const isChild = argv.includes(CHILD_FLAG);
  const args = argv.filter((a) => a !== CHILD_FLAG);
  const postgres = args.includes('--postgres');
  const mode =
    args.length === 1 && (args[0] === '--status' || args[0] === '--stop') ? args[0] : null;
  if (mode === null && args.some((a) => a !== '--postgres')) {
    console.error(USAGE);
    return 2;
  }
  let who;
  let dir;
  try {
    who = whoAmI(cwd);
    dir = landDir(cwd);
  } catch (error) {
    console.error(`land: ${error.message}`);
    return 1;
  }
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, 'lock');
  if (mode === '--status') {
    console.log(statusOf(cwd, who).join('\n'));
    return 0;
  }
  if (mode === '--stop') {
    const pid = lockHolder(lockPath);
    if (pid === null || !isLander(pid, { unverified: false })) {
      console.log('land: no lander runs for this clone.');
      return 0;
    }
    process.kill(pid, 'SIGTERM');
    console.log(
      `land: asked the lander (pid ${pid}) to stop; it gives the lease back and leaves the queue at its next step (a push under way is let finish).`,
    );
    return 0;
  }
  if (isChild) return runChild(cwd, who, dir, postgres);
  const running = lockHolder(lockPath);
  if (running !== null) {
    console.error(
      `land: not started: another lander (pid ${running}) runs for this clone; \`pnpm land --status\` shows it`,
    );
    return 1;
  }
  const logPath = join(dir, 'land.log');
  // No lander runs, so any result here is an earlier run's: gone before this child can take its pid.
  rmSync(join(dir, 'result.json'), { force: true });
  const child = startDetached(cwd, logPath, { args });
  console.log(
    `land: the lander runs detached as pid ${child.pid} (its own session: this job's end or limit no longer stops it; a container restart does). Log: ${logPath}. \`pnpm land --status\` shows it; \`pnpm land --stop\` stops it.`,
  );
  // Following is only watching: a signal here ends the watch, never the lander. Exit 75
  // (EX_TEMPFAIL): neither landed (0) nor failed (1), the landing still to come.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(sig, () => {
      console.error(
        `land: no longer following; the lander (pid ${child.pid}) runs on: \`pnpm land --status\``,
      );
      process.exit(FOLLOW_ENDED);
    });
  }
  const result = await follow(child, dir);
  (result.code === 0 ? console.log : console.error)(`land: ${result.why} (log: ${logPath})`);
  return result.code;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  process.exit(await main(process.argv.slice(2)));
}
